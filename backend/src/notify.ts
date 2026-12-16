import { getBusiness } from './db';
import type { Env } from './env';

type Log = {
  channel: 'sms' | 'email' | 'push';
  kind: string;
  recipient: string;
  bookingId?: string | null;
  campaignId?: string | null;
};

async function log(env: Env, l: Log, ok: boolean, error?: string) {
  await env.DB.prepare(
    'INSERT INTO message_log (channel, kind, recipient, booking_id, campaign_id, status, error) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(l.channel, l.kind, l.recipient, l.bookingId ?? null, l.campaignId ?? null, ok ? 'sent' : 'failed', error ?? null)
    .run();
}

/** SMS-ul pleacă fără diacritice (altfel încap doar 70 de caractere) și cel mult 3 bucăți (459 de caractere). */
export const SMS_MAX = 459;
export function smsPlain(s: string) {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[șş]/g, 's')
    .replace(/[țţ]/g, 't')
    .replace(/[ȘŞ]/g, 'S')
    .replace(/[ȚŢ]/g, 'T')
    .replace(/[–—]/g, '-')
    .replace(/[„”“]/g, '"')
    .replace(/[’‘]/g, "'")
    .slice(0, SMS_MAX);
}

/**
 * SMS prin SMSAdvert (smsadvert.ro). Fără cheie configurată, mesajul doar se jurnalizează
 * (mod test), ca restul fluxului să poată fi încercat.
 */
export async function sendSms(env: Env, l: Omit<Log, 'channel'>, raw: string): Promise<boolean> {
  const entry = { ...l, channel: 'sms' as const };
  if (MARKETING_SMS_KINDS.has(l.kind) && env.BULKGATE_APP_ID && env.BULKGATE_APP_TOKEN) return sendBulkGate(env, entry, raw);
  const text = smsPlain(raw);
  if (!env.SMSADVERT_TOKEN) {
    console.log(`[sms:test] ${l.recipient}: ${text}`);
    await log(env, entry, true, 'test-mode');
    return true;
  }
  try {
    const res = await fetch('https://www.smsadvert.ro/api/sms/', {
      method: 'POST',
      headers: { Authorization: env.SMSADVERT_TOKEN, 'Content-Type': 'application/json' },
      // SMSADVERT_SENDER=phone: pleacă de pe telefonul conectat în contul SMSAdvert (același număr ca alte aplicații); altfel de pe numărul scurt.
      body: JSON.stringify({ phone: l.recipient, shortTextMessage: text, sendAsShort: env.SMSADVERT_SENDER !== 'phone' }),
    });
    // Răspuns OK: {"successMessage": "...", "msgId": "..."}; altfel apare un mesaj de eroare.
    const raw = await res.text();
    let json: { successMessage?: string; errorMessage?: string } = {};
    try {
      json = JSON.parse(raw);
    } catch {
      // răspuns ne-JSON: îl păstrăm în jurnal
    }
    const ok = res.ok && !!json.successMessage;
    await log(env, entry, ok, ok ? undefined : `HTTP ${res.status}: ${(json.errorMessage ?? raw).slice(0, 300)}`);
    return ok;
  } catch (e) {
    await log(env, entry, false, String(e));
    return false;
  }
}

/** SMS-uri de reclamă: pleacă prin BulkGate când e configurat (vezi env.ts). */
export const MARKETING_SMS_KINDS = new Set(['campaign', 'birthday', 'winback', 'last_minute']);

/** 0752 705 776 / +40752705776 → 40752705776 (pentru linkul wa.me). */
export function waDigits(phone: string): string {
  let d = (phone || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = '40' + d.slice(1);
  return d.length >= 10 ? d : '';
}

/**
 * Textul de reclamă de pe numărul comun: începe cu numele salonului (altfel clientul nu știe
 * cine scrie) și se termină cu linkul de WhatsApp al salonului, ca omul să poată răspunde.
 */
export function marketingSmsText(raw: string, name: string, phone: string): string {
  const brand = (smsPlain(name || '').trim() || 'TAF Barbers').slice(0, 40);
  let body = smsPlain(raw).trim();
  if (!body.toLowerCase().startsWith(brand.toLowerCase())) body = `${brand}: ${body}`;
  const wa = waDigits(phone);
  const tail = wa && !body.includes('wa.me/') ? ` WhatsApp: wa.me/${wa}` : '';
  if (body.length + tail.length > SMS_MAX) body = body.slice(0, SMS_MAX - tail.length - 3).trimEnd() + '...';
  return body + tail;
}

async function sendBulkGate(env: Env, entry: Log, raw: string): Promise<boolean> {
  const biz = await getBusiness(env);
  const text = marketingSmsText(raw, biz.name, biz.phone);
  try {
    const res = await fetch('https://portal.bulkgate.com/api/1.0/simple/promotional', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        application_id: env.BULKGATE_APP_ID,
        application_token: env.BULKGATE_APP_TOKEN,
        number: entry.recipient,
        text,
        sender_id: 'gSystem',
        country: 'RO',
      }),
    });
    // Răspuns OK: {"data": {...}}; eroare: {"type", "code", "error", "detail"}.
    const body = await res.text();
    let json: { data?: unknown; error?: string; detail?: string } = {};
    try {
      json = JSON.parse(body);
    } catch {
      // răspuns ne-JSON: îl păstrăm în jurnal
    }
    const ok = res.ok && !!json.data && !json.error;
    await log(env, entry, ok, ok ? 'bulkgate' : `BulkGate HTTP ${res.status}: ${(json.error ? `${json.error} ${json.detail ?? ''}` : body).slice(0, 300)}`);
    return ok;
  } catch (e) {
    await log(env, entry, false, `BulkGate: ${String(e)}`);
    return false;
  }
}

/** E-mail prin Resend (resend.com). Fără cheie: mod test, doar jurnalizare. */
export async function sendEmail(
  env: Env,
  l: Omit<Log, 'channel'>,
  subject: string,
  html: string,
  opts?: { unsubscribeUrl?: string; attachments?: Array<{ filename: string; path: string }> },
): Promise<boolean> {
  const entry = { ...l, channel: 'email' as const };
  if (!env.EMAIL_API_KEY) {
    console.log(`[email:test] ${l.recipient}: ${subject}`);
    await log(env, entry, true, 'test-mode');
    return true;
  }
  try {
    // Răspunsurile clienților ajung la adresa de contact a salonului (Setări → Datele firmei), ca la Barberly.
    const biz = (await getBusiness(env).catch(() => null)) as { legalEmail?: string } | null;
    const replyTo = env.EMAIL_REPLY_TO || biz?.legalEmail || undefined;
    // Resend primește doar câteva e-mailuri pe secundă: când trimiterile de anunț merg în paralel cu un cod de cont,
    // răspunde 429. Atunci mai încercăm de 2 ori, la o secundă, ca e-mailul să nu se piardă.
    const post = () => fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.EMAIL_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: env.EMAIL_FROM ?? 'TAFBarbers <programari@tafbarbers.ro>',
        to: [l.recipient],
        subject,
        html,
        // Și varianta text: e-mailurile doar cu HTML ajung mai des în Spam (mai ales la Yahoo).
        text: htmlToText(html),
        ...(replyTo ? { reply_to: replyTo } : {}),
        // Dezabonare dintr-un clic din Gmail / Yahoo (RFC 8058), doar la oferte.
        ...(opts?.unsubscribeUrl
          ? { headers: { 'List-Unsubscribe': `<${opts.unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }
          : {}),
        // Fișiere atașate (ex. cadoul în PDF): Resend le ia singur de la link.
        ...(opts?.attachments?.length ? { attachments: opts.attachments } : {}),
      }),
    });
    let res = await post();
    for (let i = 0; i < 2 && res.status === 429; i++) {
      await new Promise((r) => setTimeout(r, 1100));
      res = await post();
    }
    await log(env, entry, res.ok, res.ok ? undefined : `HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    return res.ok;
  } catch (e) {
    await log(env, entry, false, String(e));
    return false;
  }
}

/** Textul simplu al unui e-mail din HTML-ul lui: rândurile din paragrafe și <br>, fără etichete. */
export function htmlToText(html: string): string {
  return html
    .replace(/<head[\s\S]*?<\/head>/i, '')
    .replace(/<div data-preheader[\s\S]*?<\/div>/i, '')
    .replace(/<img [^>]*>/gi, '')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h\d|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => (Number(n) === 847 ? '' : String.fromCharCode(Number(n))))
    .replace(/&zwnj;/g, '')
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((l) => l.trim())
    .filter((l, i, a) => l || (i > 0 && a[i - 1]))
    .join('\n')
    .trim();
}

/** Push prin serviciul Expo; acceptă până la 100 de token-uri pe cerere. */
export async function sendPush(
  env: Env,
  l: Omit<Log, 'channel' | 'recipient'>,
  tokens: string[],
  title: string,
  body: string,
  data: Record<string, unknown> = {},
): Promise<number> {
  let sent = 0;
  for (let i = 0; i < tokens.length; i += 100) {
    const batch = tokens.slice(i, i + 100);
    try {
      const res = await fetch('https://exp.host/--/api/v2/push/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(batch.map((to) => ({ to, title, body, data, sound: 'default' }))),
      });
      const json = (await res.json().catch(() => null)) as { data?: Array<{ status: string; details?: { error?: string } }> } | null;
      for (const [k, r] of (json?.data ?? []).entries()) {
        const ok = r.status === 'ok';
        if (ok) sent++;
        await log(env, { ...l, channel: 'push', recipient: batch[k] }, ok, ok ? undefined : r.details?.error);
        // Token-uri dezinstalate: le scoatem ca să nu mai încercăm.
        if (r.details?.error === 'DeviceNotRegistered') {
          await env.DB.batch([
            env.DB.prepare('DELETE FROM push_tokens WHERE token = ?').bind(batch[k]),
            env.DB.prepare('DELETE FROM staff_push_tokens WHERE token = ?').bind(batch[k]),
          ]);
        }
      }
    } catch (e) {
      for (const t of batch) await log(env, { ...l, channel: 'push', recipient: t }, false, String(e));
    }
  }
  return sent;
}
