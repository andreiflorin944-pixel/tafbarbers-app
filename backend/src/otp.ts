import type { Context } from 'hono';
import { normalizePhone, randomCode, sha256, timingSafeEqual } from './auth';
import { getBusiness } from './db';
import { HttpError, type AppEnv, type Env } from './env';
import { getAutomations } from './growth';
import { otpEmail, resetEmail } from './messages';
import { sendBrandEmail } from './emailLayout';
import { sendSms } from './notify';
import { renderTemplate } from './templates';
import { ipHash } from './qr';
import { iso } from './time';

// Codurile de 6 cifre (intrare în cont, parolă uitată, schimbarea parolei): un singur cod activ pe număr de telefon,
// cu aceleași limite oriunde se cere.

export const OTP_TTL = 10 * 60_000;
/** Câte coduri greșite se acceptă pe un număr într-o oră (și la coduri noi: încercările nu se iau de la capăt la retrimitere). */
export const OTP_MAX_TRIES = 8;
/** Câte coduri se pot cere pe zi pentru același număr sau aceeași adresă. */
const OTP_PER_DAY = 10;
/** Câte coduri se pot cere de pe aceeași adresă IP într-o oră și într-o zi (o rețea de salon sau de bloc are mai mulți clienți). */
const OTP_PER_IP_HOUR = 10;
const OTP_PER_IP_DAY = 30;
// RO, MD, FR, BE, CH, LU, IT, ES, DE, AT, UK, IE, NL.
const OTP_PREFIXES = ['+40', '+373', '+33', '+32', '+41', '+352', '+39', '+34', '+49', '+43', '+44', '+353', '+31'];

/**
 * Trimite un cod nou pe e-mail sau SMS, după toate limitele (prefixe SMS, totaluri zilnice, pe număr / adresă, 45 de secunde
 * între coduri, prea multe greșeli în ultima oră). `purpose: 'reset'` schimbă doar textul e-mailului (parolă nouă).
 * `smsEvenIfOff`: SMS-ul pleacă și cu „Cod prin SMS” oprit (parola uitată a unui cont fără e-mail: altfel n-ar avea nicio cale).
 * `both`: codul pleacă pe ambele canale ale contului (e-mail și SMS).
 * `fallback`: dacă trimiterea eșuează, același cod pleacă pe celălalt canal (e-mail ↔ SMS).
 */
export async function issueCode(
  c: Context<AppEnv>,
  o: { phone: string; email: string | null; channel: 'email' | 'sms'; lang: string; purpose?: 'login' | 'reset'; fallback?: boolean; both?: boolean; smsEvenIfOff?: boolean },
): Promise<{ code: string; channel: 'email' | 'sms'; channels: ('email' | 'sms')[]; sent: boolean }> {
  const { phone, email, channel, lang } = o;
  // Protecție contra abuzului: SMS doar spre prefixe europene uzuale și limite zilnice totale pe canal.
  if (channel === 'sms' && !o.smsEvenIfOff && !(await getAutomations(c.env)).otpSms) throw new HttpError(400, 'sms_code_off');
  if (channel === 'sms' && !OTP_PREFIXES.some((p) => phone.startsWith(p))) throw new HttpError(400, 'country_not_supported');
  if (channel === 'email' && !email) throw new HttpError(400, 'invalid_email');
  // De pe același IP: cel mult 10 coduri pe oră și 30 pe zi, ca un singur dispozitiv să nu poată consuma plafonul zilnic al tuturor
  // (și nici SMS-urile trimise de pe telefonul salonului). Contorul stă în assistant_usage, care se golește după 7 zile.
  const ip = await ipHash(c.env, c);
  if (ip) {
    const now = iso(new Date());
    const day = now.slice(0, 10);
    const bump = async (k: string) =>
      (
        await c.env.DB.prepare(`INSERT INTO assistant_usage (day, key, n) VALUES (?, ?, 1) ON CONFLICT (day, key) DO UPDATE SET n = n + 1 RETURNING n`)
          .bind(day, k)
          .first<{ n: number }>()
      )?.n ?? 0;
    if ((await bump(`otp-ip:${ip}:${now.slice(11, 13)}`)) > OTP_PER_IP_HOUR || (await bump(`otp-ip:${ip}`)) > OTP_PER_IP_DAY) throw new HttpError(429, 'too_many_requests');
  }
  const today = await c.env.DB.prepare(`SELECT count(*) AS n FROM message_log WHERE kind = 'otp' AND channel = ? AND created_at > ?`)
    .bind(channel, iso(new Date(Date.now() - 86_400_000)))
    .first<{ n: number }>();
  if ((today?.n ?? 0) >= (channel === 'sms' ? 500 : 2000)) throw new HttpError(429, 'too_many_requests');
  // Și pe fiecare număr / adresă: cel mult OTP_PER_DAY coduri pe zi.
  const mine = await c.env.DB.prepare(`SELECT count(*) AS n FROM message_log WHERE kind = 'otp' AND recipient IN (?, ?) AND created_at > ?`)
    .bind(phone, email ?? phone, iso(new Date(Date.now() - 86_400_000)))
    .first<{ n: number }>();
  if ((mine?.n ?? 0) >= OTP_PER_DAY) throw new HttpError(429, 'too_many_codes_today');
  const prev = await c.env.DB.prepare('SELECT expires_at, attempts FROM otp_codes WHERE phone = ?')
    .bind(phone)
    .first<{ expires_at: string; attempts: number }>();
  // Cel mult un cod la 45 de secunde pe număr.
  const waitMs = prev ? Date.parse(prev.expires_at) - OTP_TTL + 45_000 - Date.now() : 0;
  if (waitMs > 0) throw new HttpError(429, 'code_wait', undefined, { seconds: Math.ceil(waitMs / 1000) });
  // Prea multe coduri greșite în ultima oră: nici un cod nou până nu trece ora.
  const recent = iso(new Date(Date.now() - 3_600_000 + OTP_TTL));
  if (prev && prev.expires_at > recent && prev.attempts >= OTP_MAX_TRIES) {
    throw new HttpError(429, 'too_many_attempts', undefined, { minutes: Math.max(1, Math.ceil((Date.parse(prev.expires_at) - Date.parse(recent)) / 60_000)) });
  }

  // Contul demo pentru verificarea Apple / Google: un număr anume primește mereu același cod, fără SMS.
  const [reviewPhone, reviewCode] = (c.env.REVIEW_LOGIN ?? '').split(':');
  let review = false;
  try {
    review = !!reviewPhone && /^\d{6}$/.test(reviewCode ?? '') && normalizePhone(reviewPhone) === phone;
  } catch {
    // REVIEW_LOGIN greșit: contul demo rămâne oprit
  }
  const code = review ? reviewCode! : randomCode();
  // Încercările greșite din ultima oră rămân socotite și la codul nou (altfel retrimiterea ar da mereu încercări noi).
  await c.env.DB.prepare(
    `INSERT INTO otp_codes (phone, code_hash, expires_at, attempts, email, channel) VALUES (?, ?, ?, 0, ?, ?)
     ON CONFLICT(phone) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at,
       attempts = CASE WHEN otp_codes.expires_at > ? THEN otp_codes.attempts ELSE 0 END, email = excluded.email, channel = excluded.channel`,
  )
    .bind(phone, await sha256(`${phone}:${code}`), iso(new Date(Date.now() + OTP_TTL)), email, channel, recent)
    .run();
  if (review) return { code, channel, channels: [channel], sent: true }; // fără mesaj: echipa care verifică aplicația știe codul
  const biz = await getBusiness(c.env);
  const t = await renderTemplate(c.env, 'otp', lang, { businessname: biz.name, code });
  const send = async (ch: 'email' | 'sms') => {
    if (ch === 'email') {
      const m = o.purpose === 'reset' ? resetEmail(lang, biz.name, code) : otpEmail(lang, biz.name, code, { subject: t.emailSubject, intro: t.emailBody });
      return sendBrandEmail(c.env, { kind: 'otp', recipient: email! }, m.subject, m.content);
    }
    return sendSms(c.env, { kind: 'otp', recipient: phone }, t.sms);
  };
  const ok: ('email' | 'sms')[] = [];
  if (await send(channel)) ok.push(channel);
  // `both`: același cod și pe celălalt canal al contului (orice-ar fi cu primul); `fallback`: doar dacă primul n-a plecat.
  if (o.both || (!ok.length && o.fallback)) {
    const other = channel === 'email' ? 'sms' : 'email';
    const canOther = other === 'email' ? !!email : (o.smsEvenIfOff || (await getAutomations(c.env)).otpSms) && OTP_PREFIXES.some((p) => phone.startsWith(p));
    if (canOther && (await send(other))) ok.push(other);
  }
  // Canalul ținut la cod: e-mail dacă a plecat și pe e-mail (codul din SMS nu „dovedește” atunci telefonul, ca la contul făcut cu e-mail).
  const used = ok.includes('email') ? 'email' : ok[0] ?? channel;
  if (used !== channel) await c.env.DB.prepare('UPDATE otp_codes SET channel = ? WHERE phone = ?').bind(used, phone).run();
  return { code, channel: ok[0] ?? channel, channels: ok, sent: ok.length > 0 };
}

export type CodeRow = { code_hash: string; email: string | null; channel: string | null; attempts?: number };

/**
 * Verifică un cod fără să-l consume (un cod greșit se numără). Încercarea se numără înainte de verificare, în aceeași
 * instrucțiune cu limita: cereri trimise odată nu trec peste ea. Codul se consumă apoi cu `useCode`.
 */
export async function checkCode(env: Env, phone: string, code: unknown): Promise<CodeRow> {
  // Codul are mereu 6 cifre: altceva scris (litere, prea scurt) nu se numără ca încercare greșită.
  const typed = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(typed)) throw new HttpError(400, 'code_format');
  const row = await env.DB.prepare(
    `UPDATE otp_codes SET attempts = attempts + 1 WHERE phone = ? AND attempts < ? AND expires_at > ? RETURNING code_hash, email, channel, attempts`,
  )
    .bind(phone, OTP_MAX_TRIES, iso(new Date()))
    .first<CodeRow>();
  if (!row) {
    const cur = await env.DB.prepare('SELECT expires_at FROM otp_codes WHERE phone = ?').bind(phone).first<{ expires_at: string }>();
    // Niciun cod: n-a fost cerut sau a fost deja folosit. Cod cu timpul trecut: a expirat (10 minute).
    if (!cur) throw new HttpError(400, 'code_not_found');
    throw Date.parse(cur.expires_at) > Date.now() ? new HttpError(429, 'too_many_attempts', undefined, { minutes: 60 }) : new HttpError(400, 'code_expired');
  }
  const ok = timingSafeEqual(await sha256(`${phone}:${typed}`), row.code_hash);
  if (!ok) {
    const attemptsLeft = OTP_MAX_TRIES - (row.attempts ?? 0);
    if (attemptsLeft <= 0) throw new HttpError(429, 'too_many_attempts', undefined, { minutes: 60 });
    throw new HttpError(400, 'wrong_code', undefined, { attemptsLeft });
  }
  return row;
}

/** Codul se folosește o singură dată (două cereri odată cu același cod: doar una trece). */
export async function useCode(env: Env, phone: string, row: CodeRow) {
  const used = await env.DB.prepare('DELETE FROM otp_codes WHERE phone = ? AND code_hash = ?').bind(phone, row.code_hash).run();
  if (!used.meta.changes) throw new HttpError(400, 'code_expired');
}
