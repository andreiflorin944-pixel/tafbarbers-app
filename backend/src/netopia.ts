import { newId } from './auth';
import { getSetting, setSetting } from './db';
import { HttpError, type Env } from './env';
import { applyPayment, MIN_BANI, recordPayment, type Kind, type Session } from './payments';
import { iso } from './time';

// Plata online prin NETOPIA Payments (API v2, https://doc.netopia-payments.com): procesator din România, cu licență BNR.
// Clientul plătește pe pagina NETOPIA (card, Apple Pay, Google Pay); NETOPIA ne anunță prin IPN la /v1/payments/netopia,
// iar la întoarcere verificăm și noi starea plății (/operation/status), ca plata să nu depindă doar de IPN.
// Pornită când există NETOPIA_API_KEY și NETOPIA_POS_SIGNATURE; atunci plățile noi merg prin NETOPIA, nu prin Stripe.
// Plățile Stripe vechi (returnări, abonamente recurente deja pornite) merg în continuare prin Stripe, cât timp cheile Stripe rămân puse.

/** Cheia publică NETOPIA pentru semnătura IPN (RS512), aceeași în Producție și Sandbox (din documentația oficială, secțiunea 3.4). */
const NETOPIA_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAy6pUDAFLVul4y499gz1P
gGSvTSc82U3/ih3e5FDUs/F0Jvfzc4cew8TrBDrw7Y+AYZS37D2i+Xi5nYpzQpu7
ryS4W+qvgAA1SEjiU1Sk2a4+A1HeH+vfZo0gDrIYTh2NSAQnDSDxk5T475ukSSwX
L9tYwO6CpdAv3BtpMT5YhyS3ipgPEnGIQKXjh8GMgLSmRFbgoCTRWlCvu7XOg94N
fS8l4it2qrEldU8VEdfPDfFLlxl3lUoLEmCncCjmF1wRVtk4cNu+WtWQ4mBgxpt0
tX2aJkqp4PV3o5kI4bqHq/MS7HVJ7yxtj/p8kawlVYipGsQj3ypgltQ3bnYV/LRq
8QIDAQAB
-----END PUBLIC KEY-----`;

/** Statusurile NETOPIA (documentația, 8.1): 3 = autorizat (plătit), 5 = capturat, 8 = returnat. */
export const NTP_PAID = [3, 5];
const NTP_FAILED = [4, 11, 12, 13, 23];

export const netopiaOn = (env: Env) => !!(env.NETOPIA_API_KEY && env.NETOPIA_POS_SIGNATURE);
const sandbox = (env: Env) => /^(1|true|da|yes)$/i.test(env.NETOPIA_SANDBOX ?? '');
export const netopiaMode = (env: Env) => (!netopiaOn(env) ? null : sandbox(env) ? 'test' : 'live');
const apiBase = (env: Env) =>
  (env.NETOPIA_MOCK_BASE || (sandbox(env) ? 'https://secure-sandbox.netopia-payments.com' : 'https://secure.mobilpay.ro/pay')).replace(/\/+$/, '');

type NtpJson = {
  payment?: { paymentURL?: string; ntpID?: string | number; status?: number; amount?: number; currency?: string; code?: string; message?: string; instrument?: unknown };
  order?: { orderID?: string };
  error?: { code?: string | number; message?: string };
  code?: string | number;
  message?: string;
} & Record<string, unknown>;

async function ntpCall(env: Env, path: string, body: unknown) {
  const r = await fetch(`${apiBase(env)}${path}`, {
    method: 'POST',
    headers: { Authorization: env.NETOPIA_API_KEY ?? '', 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await r.json().catch(() => null)) as NtpJson | null;
  return { ok: r.ok, status: r.status, json };
}

/** Suma în lei, cum o vrea NETOPIA (ex. 49.9), din bani. */
const lei = (bani: number) => Math.round(bani) / 100;
/** Data cu fusul orar al salonului, ex. 2026-12-29T10:00:00+02:00. */
function localDateTime(tz: string, d = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const off = Math.round((asUtc - Math.floor(d.getTime() / 1000) * 1000) / 60000);
  const sign = off >= 0 ? '+' : '-';
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
  const mm = String(Math.abs(off) % 60).padStart(2, '0');
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${sign}${hh}:${mm}`;
}

/**
 * Deschide plata la NETOPIA și întoarce adresa paginii de plată. Același contract ca la Stripe (createCheckout):
 * după plată clientul se întoarce la `successUrl`, iar dacă renunță, la `cancelUrl`.
 */
export async function createNetopiaCheckout(
  env: Env,
  p: { kind: Kind; ref: string; amountBani: number; title: string; base: string; clientId: string; email?: string | null; lang: string; meta?: Record<string, string>; successUrl: string; cancelUrl: string },
) {
  if (!Number.isInteger(p.amountBani) || p.amountBani < MIN_BANI) throw new HttpError(409, 'amount_too_small');
  const who = await env.DB.prepare('SELECT name, phone, email FROM clients WHERE id = ?')
    .bind(p.clientId)
    .first<{ name: string | null; phone: string | null; email: string | null }>();
  const parts = (who?.name ?? '').trim().split(/\s+/).filter(Boolean);
  const phone = who?.phone && !who.phone.startsWith('deleted:') ? who.phone : '';
  const orderId = newId('np');
  await env.DB.prepare(
    `INSERT INTO netopia_orders (order_id, kind, ref, client_id, meta, amount_bani, success_url, cancel_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(orderId, p.kind, p.ref, p.clientId || null, JSON.stringify(p.meta ?? {}), p.amountBani, p.successUrl, p.cancelUrl)
    .run();
  const back = `${p.base}/plata/netopia?o=${encodeURIComponent(orderId)}`;
  const billing = {
    email: p.email || who?.email || '',
    phone,
    firstName: parts[0] ?? 'Client',
    lastName: parts.slice(1).join(' ') || (parts[0] ?? 'Client'),
    city: 'Iasi',
    country: 642,
    countryName: 'Romania',
    state: 'Iasi',
    postalCode: '',
    details: '',
  };
  const body = {
    config: { emailTemplate: '', notifyUrl: `${p.base}/v1/payments/netopia`, redirectUrl: back, cancelUrl: `${back}&renunt=1`, language: p.lang === 'ro' ? 'ro' : 'en' },
    payment: { options: { installments: 0, bonus: 0 }, instrument: { type: 'card' }, data: {} },
    order: {
      ntpID: '',
      posSignature: env.NETOPIA_POS_SIGNATURE,
      dateTime: localDateTime(env.TIMEZONE || 'Europe/Bucharest'),
      description: p.title.slice(0, 250),
      orderID: orderId,
      amount: lei(p.amountBani),
      currency: 'RON',
      billing,
      shipping: billing,
      products: [{ name: p.title.slice(0, 250), code: p.kind, category: p.kind, price: lei(p.amountBani), vat: 0 }],
      installments: { selected: 0, available: [0] },
      data: { kind: p.kind, ref: p.ref },
    },
  };
  let r: Awaited<ReturnType<typeof ntpCall>>;
  try {
    r = await ntpCall(env, '/payment/card/start', body);
  } catch (e) {
    console.error('netopia start', e);
    throw new HttpError(500, 'payment_failed');
  }
  const url = r.json?.payment?.paymentURL;
  if (!r.ok || !url) {
    console.error('netopia start', r.status, r.json?.error?.code, r.json?.error?.message ?? r.json?.message);
    throw new HttpError(500, 'payment_failed');
  }
  const ntp = r.json?.payment?.ntpID;
  if (ntp != null && ntp !== '') {
    await env.DB.prepare('UPDATE netopia_orders SET ntp_id = ?, status = ?, updated_at = ? WHERE order_id = ?')
      .bind(String(ntp), Number(r.json?.payment?.status) || 1, iso(new Date()), orderId)
      .run();
  }
  return url;
}

// --- IPN: verificarea semnăturii (JWT RS512, documentația 3.4) ---

const b64urlBytes = (s: string) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));

async function publicKey(env: Env) {
  const pem = (env.NETOPIA_PUBLIC_KEY || NETOPIA_PUBLIC_KEY).replace(/\\n/g, '\n');
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey('spki', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-512' }, false, ['verify']);
}

/**
 * Verifică notificarea NETOPIA: tokenul JWT (din header-ul Verification-token sau Authorization) e semnat RS512 de NETOPIA,
 * e pentru punctul nostru de vânzare (aud), iar `sub` = SHA-512 al corpului exact primit. Întoarce motivul dacă nu e bună.
 */
export async function verifyNetopiaIpn(env: Env, body: string, header: string | undefined): Promise<string | null> {
  const token = (header ?? '').replace(/^(Bearer|Token)\s+/i, '').trim();
  const parts = token.split('.');
  if (parts.length !== 3) return 'no_token';
  let head: { alg?: string };
  let claims: { iss?: string; aud?: string | string[]; sub?: string; exp?: number };
  try {
    head = JSON.parse(new TextDecoder().decode(b64urlBytes(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(b64urlBytes(parts[1])));
  } catch {
    return 'bad_token';
  }
  if (head.alg !== 'RS512') return 'bad_alg';
  const good = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', await publicKey(env), b64urlBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!good) return 'bad_signature';
  if (claims.iss !== 'NETOPIA Payments') return 'bad_issuer';
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(env.NETOPIA_POS_SIGNATURE)) return 'bad_pos';
  const hash = b64(await crypto.subtle.digest('SHA-512', new TextEncoder().encode(body)));
  if (claims.sub !== hash) return 'bad_body';
  // `exp` poate veni în secunde sau milisecunde; o notificare veche de peste o zi nu se mai primește (plata se verifică oricum la întoarcere).
  if (typeof claims.exp === 'number') {
    const expMs = claims.exp > 1e12 ? claims.exp : claims.exp * 1000;
    if (expMs + 86400000 < Date.now()) return 'expired';
  }
  return null;
}

type OrderRow = {
  order_id: string;
  kind: Kind;
  ref: string;
  client_id: string | null;
  meta: string;
  amount_bani: number;
  success_url: string;
  cancel_url: string;
  ntp_id: string | null;
  status: number | null;
  result: string | null;
};

const getOrder = (env: Env, orderId: string) => env.DB.prepare('SELECT * FROM netopia_orders WHERE order_id = ?').bind(orderId).first<OrderRow>();

/** Plata e confirmată (IPN sau verificarea de la întoarcere): o trecem în registru și o aplicăm, o singură dată. */
async function settle(env: Env, o: OrderRow, ntpId: string, amountBani: number) {
  const ref = `ntp_${ntpId}`;
  let meta: Record<string, string> = {};
  try {
    meta = JSON.parse(o.meta || '{}');
  } catch {
    /* fără meta */
  }
  const s: Session = { id: ref, payment_status: 'paid', currency: 'ron', amount_total: amountBani, metadata: { ...meta, kind: o.kind, ref: o.ref, client: o.client_id ?? '' } };
  const result = await recordPayment(env, { kind: o.kind, ref: o.ref, clientId: o.client_id, sessionId: ref, pi: ref, amount: amountBani }, () =>
    applyPayment(env, o.kind, o.ref, s, ref, amountBani),
  );
  await env.DB.prepare('UPDATE netopia_orders SET result = coalesce(?, result), updated_at = ? WHERE order_id = ?')
    .bind(result === 'duplicate' ? null : result, iso(new Date()), o.order_id)
    .run();
  return result;
}

/** Ce facem cu o notificare NETOPIA (deja verificată). Răspunsul pentru NETOPIA e mereu { errorCode: 0 } când am înțeles-o. */
export async function handleNetopiaIpn(env: Env, ev: NtpJson): Promise<string> {
  const orderId = String(ev.order?.orderID ?? '');
  const ntpId = ev.payment?.ntpID != null ? String(ev.payment.ntpID) : '';
  const status = Number(ev.payment?.status);
  const o = orderId ? await getOrder(env, orderId) : null;
  // Plăți din același cont NETOPIA care nu sunt ale aplicației (ex. alt site): le ignorăm.
  if (!o) return 'unknown';
  await env.DB.prepare('UPDATE netopia_orders SET ntp_id = coalesce(?, ntp_id), status = ?, updated_at = ? WHERE order_id = ?')
    .bind(ntpId || null, Number.isFinite(status) ? status : null, iso(new Date()), orderId)
    .run();
  if (!NTP_PAID.includes(status) || !ntpId) return NTP_FAILED.includes(status) ? 'failed' : status === 8 ? 'refunded' : 'pending';
  if (String(ev.payment?.currency ?? 'RON').toUpperCase() !== 'RON') return 'not_paid';
  const amount = Math.round(Number(ev.payment?.amount) * 100);
  return settle(env, o, ntpId, Number.isFinite(amount) && amount > 0 ? amount : o.amount_bani);
}

/** Starea plății, întrebată direct la NETOPIA (pentru întoarcerea clientului, dacă IPN-ul n-a ajuns încă). */
async function queryStatus(env: Env, o: OrderRow) {
  if (!o.ntp_id) return null;
  try {
    const r = await ntpCall(env, '/operation/status', { posID: env.NETOPIA_POS_SIGNATURE, ntpID: o.ntp_id, orderID: o.order_id });
    if (!r.ok || !r.json) return null;
    return { status: Number(r.json.payment?.status), amount: Math.round(Number(r.json.payment?.amount) * 100) };
  } catch (e) {
    console.error('netopia status', o.order_id, e);
    return null;
  }
}

/**
 * Clientul s-a întors de pe pagina NETOPIA (/plata/netopia?o=…): verificăm plata și îl trimitem la pagina de succes sau „anulată”,
 * aceleași ca la Stripe (aplicația sau site-ul). Dacă IPN-ul n-a ajuns încă, plata se aplică acum (o singură dată).
 */
export async function netopiaReturnUrl(env: Env, orderId: string, gaveUp: boolean): Promise<string | null> {
  const o = await getOrder(env, orderId.slice(0, 40));
  if (!o) return null;
  if (o.result) return o.success_url;
  if (gaveUp && !o.ntp_id) return o.cancel_url;
  const st = await queryStatus(env, o);
  if (st && NTP_PAID.includes(st.status) && o.ntp_id) {
    await env.DB.prepare('UPDATE netopia_orders SET status = ?, updated_at = ? WHERE order_id = ?').bind(st.status, iso(new Date()), o.order_id).run();
    await settle(env, o, o.ntp_id, st.amount > 0 ? st.amount : o.amount_bani);
    return o.success_url;
  }
  return o.cancel_url;
}

/**
 * Returnează pe card (total sau parțial) o plată NETOPIA (`ntp_<ntpID>`). Întoarce id-ul returnării pentru registru, sau null dacă NETOPIA a refuzat.
 */
export async function netopiaRefund(env: Env, ref: string, amountBani: number): Promise<string | null> {
  if (!netopiaOn(env) || !ref.startsWith('ntp_') || !(amountBani > 0)) return null;
  const ntpID = ref.slice(4);
  let r: Awaited<ReturnType<typeof ntpCall>>;
  try {
    r = await ntpCall(env, '/operation/credit', { ntpID, amount: lei(amountBani) });
  } catch (e) {
    console.error('netopia credit', ntpID, e);
    return null;
  }
  const code = r.json?.error?.code ?? r.json?.code;
  const bad = code != null && !['0', '00', ''].includes(String(code));
  if (!r.ok || bad) {
    console.error('netopia credit', ntpID, r.status, code, r.json?.error?.message ?? r.json?.message);
    return null;
  }
  return `ntp_credit_${ntpID}_${amountBani}`;
}

/** Ultima notificare primită (pentru Setări → Plăți online). */
export async function noteNetopia(env: Env, key: 'netopia_ipn' | 'netopia_ipn_bad', v: Record<string, string>) {
  try {
    await setSetting(env, key, { ...v, at: iso(new Date()) });
  } catch (e) {
    console.error('note netopia', e);
  }
}

export async function netopiaStatus(env: Env, base: string) {
  const [last, bad] = await Promise.all([
    getSetting<{ at?: string; result?: string }>(env, 'netopia_ipn', {}),
    getSetting<{ at?: string; reason?: string }>(env, 'netopia_ipn_bad', {}),
  ]);
  return {
    on: netopiaOn(env),
    mode: netopiaMode(env),
    missing: { NETOPIA_API_KEY: !env.NETOPIA_API_KEY, NETOPIA_POS_SIGNATURE: !env.NETOPIA_POS_SIGNATURE },
    ipnUrl: `${base}/v1/payments/netopia`,
    lastIpnAt: last.at ?? null,
    lastIpnResult: last.result ?? null,
    lastBadIpnAt: bad.at ?? null,
    lastBadIpnReason: bad.reason ?? null,
  };
}
