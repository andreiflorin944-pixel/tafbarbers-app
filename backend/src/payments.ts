import { newId, timingSafeEqual } from './auth';
import { getSetting, setSetting } from './db';
import { HttpError, onlinePaymentsOn, paymentProvider, type Env } from './env';
import { createNetopiaCheckout, netopiaOn, netopiaRefund, netopiaStatus } from './netopia';
import { activateGiftCard } from './growth';
import { alertPayment } from './paymentAlert';
import { activateSubscription } from './subscriptions';
import { iso } from './time';

// Plata online cu cardul prin Stripe Checkout: clientul plătește pe pagina Stripe (card, Apple Pay, Google Pay), iar Stripe ne anunță prin webhook.
// Fără STRIPE_SECRET_KEY și STRIPE_WEBHOOK_SECRET plata online e oprită și totul se plătește la salon.
// Fiecare plată primită intră în registrul `online_payments`: păstrată, returnată pe card sau „de returnat” (când Stripe n-a putut singur).

export { onlinePaymentsOn };

export type Kind = 'gift' | 'order' | 'booking' | 'sub';
const KINDS: Kind[] = ['gift', 'order', 'booking', 'sub'];
/** Plata terminată pe pagina Stripe (o singură dată sau prima plată a unui abonament recurent). */
export const CHECKOUT_EVENTS = ['checkout.session.completed', 'checkout.session.async_payment_succeeded'];
/** Evenimentele Stripe pe care le ascultăm (se bifează la crearea webhook-ului în Stripe): plățile, plus ciclul abonamentelor recurente. */
export const STRIPE_EVENTS = [...CHECKOUT_EVENTS, 'invoice.paid', 'invoice.payment_failed', 'customer.subscription.updated', 'customer.subscription.deleted'];
/** Stripe nu primește plăți mai mici de 2 lei. */
export const MIN_BANI = 200;

/** Adresa publică a serverului: PUBLIC_URL dacă e pusă, altfel adresa la care a venit cererea (ex. …workers.dev). */
export const publicBase = (env: Env, reqUrl: string) => (env.PUBLIC_URL || new URL(reqUrl).origin).replace(/\/+$/, '');
const stripeApi = (env: Env) => (env.STRIPE_MOCK_BASE || 'https://api.stripe.com').replace(/\/+$/, '');
const LANGS = ['ro', 'en', 'fr', 'ar'];

type StripeJson = { id?: string; url?: string; error?: { message?: string; code?: string; param?: string } } & Record<string, unknown>;

/** Un apel către Stripe (POST cu formular, GET sau DELETE). Cheia de idempotență face ca un apel repetat să nu se aplice de două ori. */
export async function stripeCall(env: Env, method: 'POST' | 'GET' | 'DELETE', path: string, form?: URLSearchParams, idempotencyKey?: string) {
  const headers: Record<string, string> = { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` };
  if (form) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  if (idempotencyKey && method !== 'GET') headers['Idempotency-Key'] = idempotencyKey;
  const r = await fetch(`${stripeApi(env)}${path}`, { method, headers, body: form });
  const json = (await r.json().catch(() => null)) as StripeJson | null;
  return { ok: r.ok, status: r.status, json };
}

const stripePost = (env: Env, path: string, form: URLSearchParams, idempotencyKey: string) => stripeCall(env, 'POST', path, form, idempotencyKey);

/** Deschide o sesiune de plată și întoarce adresa paginii Stripe. `base` = adresa publică a serverului (pentru întoarcere). */
export async function createCheckout(
  env: Env,
  p: { kind: Kind; ref: string; amountBani: number; title: string; base: string; clientId: string; email?: string | null; lang?: string | null; meta?: Record<string, string>; successUrl?: string; cancelUrl?: string },
) {
  if (!onlinePaymentsOn(env)) throw new HttpError(409, 'payments_off');
  if (!Number.isInteger(p.amountBani) || p.amountBani < MIN_BANI) throw new HttpError(409, 'amount_too_small');
  const lang = LANGS.includes(p.lang ?? '') ? p.lang! : 'ro';
  const back = (rez: string) => `${p.base}/plata/${rez}?tip=${p.kind}&lang=${lang}`;
  // Procesatorul din România (NETOPIA), când are cheile puse: aceleași pagini de întoarcere.
  if (paymentProvider(env) === 'netopia') {
    return createNetopiaCheckout(env, { ...p, lang, successUrl: p.successUrl ?? back('gata'), cancelUrl: p.cancelUrl ?? back('anulata') });
  }
  const meta: Record<string, string> = { kind: p.kind, ref: p.ref, client: p.clientId, ...p.meta };
  const form = new URLSearchParams({
    mode: 'payment',
    // Stripe nu are pagina de plată în arabă: clientul o vede în engleză.
    locale: lang === 'ar' ? 'en' : lang,
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': 'ron',
    'line_items[0][price_data][unit_amount]': String(p.amountBani),
    'line_items[0][price_data][product_data][name]': p.title.slice(0, 250),
    client_reference_id: p.ref,
    // Cardul cadou cumpărat de pe site se întoarce la voucher (fără aplicație); restul, la pagina care deschide aplicația.
    success_url: p.successUrl ?? back('gata'),
    cancel_url: p.cancelUrl ?? back('anulata'),
    // Stripe cere cel puțin 30 de minute până la expirare (socotite la el): lăsăm 35, ca întârzierea rețelei să nu strice cererea.
    // Un card neplătit rămâne „de plătit” și se poate încerca din nou.
    expires_at: String(Math.floor(Date.now() / 1000) + 35 * 60),
  });
  for (const [k, v] of Object.entries(meta)) {
    form.set(`metadata[${k}]`, v);
    form.set(`payment_intent_data[metadata][${k}]`, v);
  }
  if (p.email) form.set('customer_email', p.email);
  // Două apăsări în același minut deschid aceeași sesiune; suma intră în cheie, ca o sumă nouă să nu fie refuzată de Stripe.
  const r = await stripePost(env, '/v1/checkout/sessions', form, `${p.kind}-${p.ref}-${p.amountBani}-${Math.floor(Date.now() / 60000)}`);
  if (!r.ok || !r.json?.url) {
    console.error('stripe checkout', r.status, r.json?.error?.message);
    throw new HttpError(500, 'payment_failed');
  }
  return r.json.url;
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

/** Verifică semnătura Stripe-Signature (t=..., v1=...) pe corpul exact primit. Acceptă o abatere de 5 minute. */
export async function verifyStripeSignature(secret: string, body: string, header: string | undefined, now = Date.now()) {
  if (!header) return false;
  const parts = header.split(',').map((x) => x.trim().split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v ?? '');
  if (!t || !sigs.length || Math.abs(now / 1000 - Number(t)) > 300) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`)));
  return sigs.some((s) => timingSafeEqual(s, want));
}

export type Session = {
  id: string;
  mode?: string;
  subscription?: string | null;
  invoice?: string | null;
  customer?: string | null;
  payment_intent?: string | null;
  payment_status?: string;
  amount_total?: number;
  currency?: string;
  metadata?: { kind?: string; ref?: string; client?: string; plan?: string; recurring?: string };
};
/** Ce s-a întâmplat cu plata: aplicată (păstrăm banii) sau refuzată (se returnează), cu motivul pentru panou. */
export type Outcome = { ok: true; result: string; clientId?: string | null } | { ok: false; reason: string; result?: string; clientId?: string | null };

/** Ultimul webhook primit (pentru Setări → Plăți online). */
export async function noteWebhook(env: Env, key: 'stripe_webhook' | 'stripe_webhook_bad', v: Record<string, string>) {
  try {
    await setSetting(env, key, { ...v, at: iso(new Date()) });
  } catch (e) {
    console.error('note webhook', e);
  }
}

/** Ce facem când Stripe confirmă plata. Același eveniment poate veni de mai multe ori, deci totul e idempotent. */
export async function handleStripeEvent(env: Env, ev: { type?: string; data?: { object?: Session } }) {
  const s = ev.data?.object;
  // Abonamentele recurente (mode=subscription) le tratează recurring.ts.
  if (!s || !CHECKOUT_EVENTS.includes(ev.type ?? '') || s.mode === 'subscription') return 'ignored';
  if (s.payment_status !== 'paid' || s.currency !== 'ron') return 'not_paid';
  const kind = s.metadata?.kind as Kind;
  const ref = s.metadata?.ref ?? '';
  // Plăți făcute altfel în același cont Stripe (ex. linkuri de plată): nu sunt ale aplicației.
  if (!KINDS.includes(kind) || !ref || !s.id) return 'unknown';
  const pi = typeof s.payment_intent === 'string' && s.payment_intent ? s.payment_intent : null;
  const amount = Math.round(Number(s.amount_total) || 0);
  return recordPayment(env, { kind, ref, clientId: s.metadata?.client || null, sessionId: s.id, pi, amount }, () => applyPayment(env, kind, ref, s, pi, amount));
}

/**
 * Trece o plată în registru o singură dată și o aplică (`apply`). Rândul din registru „ocupă” plata și pentru trimiterile în paralel;
 * o plată refuzată se returnează singură (sau apare „de returnat”). `sessionId` = sesiunea Stripe (cs_…) sau factura (in_…) la plățile recurente.
 */
export async function recordPayment(
  env: Env,
  p: { kind: Kind; ref: string; clientId: string | null; sessionId: string; pi: string | null; amount: number; invoiceId?: string | null; renewal?: boolean },
  apply: () => Promise<Outcome>,
) {
  const inv = p.invoiceId ?? null;
  const seen = await env.DB.prepare(
    'SELECT 1 FROM online_payments WHERE session_id = ?1 OR (?2 IS NOT NULL AND payment_intent = ?2) OR (?3 IS NOT NULL AND invoice_id = ?3)',
  )
    .bind(p.sessionId, p.pi, inv)
    .first();
  if (seen) return 'duplicate';
  const id = newId('op');
  const claim = await env.DB.prepare(
    `INSERT OR IGNORE INTO online_payments (id, kind, ref, client_id, session_id, payment_intent, amount_bani, status, invoice_id, renewal) VALUES (?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?)`,
  )
    .bind(id, p.kind, p.ref, p.clientId, p.sessionId, p.pi, p.amount, inv, p.renewal ? 1 : 0)
    .run();
  if (!claim.meta.changes) return 'duplicate';

  let out: Outcome;
  try {
    out = await apply();
  } catch (e) {
    // Eroare neașteptată: scoatem rândul, ca Stripe să poată trimite din nou evenimentul (îl retrimite singur la răspuns 500).
    await env.DB.prepare('DELETE FROM online_payments WHERE id = ?').bind(id).run();
    throw e;
  }
  if (out.clientId) await env.DB.prepare('UPDATE online_payments SET client_id = ? WHERE id = ?').bind(out.clientId, id).run();
  if (!out.ok) {
    // Plată care nu se mai putea folosi (anulat, plătit de două ori, sumă greșită): banii NU se returnează singuri.
    // Cu cont de client rămân sold în cont; fără cont (ex. card cadou cumpărat de pe site), plata apare „de returnat” și decide proprietarul.
    console.error('stripe: payment refused, kept', p.kind, p.ref, out.reason);
    const who = out.clientId ?? p.clientId;
    if (who) {
      await env.DB.prepare('UPDATE online_payments SET credit_bani = amount_bani, note = ? WHERE id = ?')
        .bind(`${out.reason}: banii au rămas sold în contul clientului`.slice(0, 300), id)
        .run();
    } else {
      await env.DB.prepare(`UPDATE online_payments SET status = 'to_refund', note = ? WHERE id = ?`).bind(out.reason.slice(0, 300), id).run();
    }
    await alertPayment(env, { kind: p.kind, ref: p.ref, clientId: who, amount: p.amount, credit: !!who, flagged: !who });
    return out.result ?? (who ? 'credited' : 'needs_refund');
  }
  {
    // Anunțul pentru proprietar (push, e-mail, SMS): o singură dată, doar pentru plata nouă păstrată.
    await alertPayment(env, { kind: p.kind, ref: p.ref, clientId: out.clientId ?? p.clientId, amount: p.amount, renewal: p.renewal });
    return out.result;
  }
}

export async function applyPayment(env: Env, kind: Kind, ref: string, s: Session, pi: string | null, amount: number): Promise<Outcome> {
  if (kind === 'gift') {
    const g = await env.DB.prepare('SELECT buyer_client_id, coalesce(price_bani, amount_bani) AS amount_bani, status, payment_ref FROM gift_cards WHERE id = ?')
      .bind(ref)
      .first<{ buyer_client_id: string | null; amount_bani: number; status: string; payment_ref: string | null }>();
    if (!g) return { ok: false, reason: 'Cardul cadou nu mai există' };
    const clientId = g.buyer_client_id;
    // Aplicată deja de această plată (eveniment reluat după o eroare).
    if (g.payment_ref === s.id && g.status !== 'pending') return { ok: true, result: 'gift_paid', clientId };
    if (g.status !== 'pending') return { ok: false, reason: g.status === 'cancelled' ? 'Cardul cadou fusese anulat' : 'Cardul cadou era deja plătit', clientId };
    if (amount !== g.amount_bani) return { ok: false, reason: 'Suma plătită nu se potrivește', result: 'amount_mismatch', clientId };
    try {
      await activateGiftCard(env, ref, null, { method: 'online', ref: s.id });
    } catch (e) {
      if (e instanceof HttpError && e.code === 'not_pending') return { ok: false, reason: 'Cardul cadou era deja plătit', clientId };
      throw e;
    }
    return { ok: true, result: 'gift_paid', clientId };
  }

  if (kind === 'order') {
    const o = await env.DB.prepare('SELECT client_id, total_bani, status, paid_at, payment_ref FROM orders WHERE id = ?')
      .bind(ref)
      .first<{ client_id: string; total_bani: number; status: string; paid_at: string | null; payment_ref: string | null }>();
    if (!o) return { ok: false, reason: 'Comanda nu mai există' };
    const clientId = o.client_id;
    if (o.paid_at && o.payment_ref === s.id) return { ok: true, result: 'order_paid', clientId };
    if (o.paid_at) return { ok: false, reason: 'Comanda era deja plătită (plată dublă)', clientId };
    if (amount !== o.total_bani) return { ok: false, reason: 'Suma plătită nu se potrivește', result: 'amount_mismatch', clientId };
    if (o.status !== 'new' && o.status !== 'ready') return { ok: false, reason: 'Comanda fusese anulată', clientId };
    const now = iso(new Date());
    const r = await env.DB.prepare(
      `UPDATE orders SET paid_at = ?, pay_method = 'online', payment_ref = ?, updated_at = ? WHERE id = ? AND paid_at IS NULL AND status IN ('new','ready')`,
    )
      .bind(now, s.id, now, ref)
      .run();
    if (!r.meta.changes) return { ok: false, reason: 'Comanda era deja plătită sau anulată', clientId };
    return { ok: true, result: 'order_paid', clientId };
  }

  if (kind === 'booking') {
    const b = await env.DB.prepare(
      'SELECT client_id, price_bani, status, pay_method, online_paid_bani, online_payment_ref, pay_request_bani FROM bookings WHERE id = ?',
    )
      .bind(ref)
      .first<{ client_id: string; price_bani: number; status: string; pay_method: string | null; online_paid_bani: number | null; online_payment_ref: string | null; pay_request_bani: number | null }>();
    if (!b) return { ok: false, reason: 'Programarea nu mai există' };
    const clientId = b.client_id;
    const myRef = pi ?? s.id;
    if (b.online_paid_bani && b.online_payment_ref === myRef) return { ok: true, result: 'booking_paid', clientId };
    if (b.online_paid_bani) return { ok: false, reason: 'Programarea era deja plătită online (plată dublă)', clientId };
    // Prețul întreg (plată înainte de vizită) sau suma cerută de echipă.
    if (amount !== b.price_bani && amount !== b.pay_request_bani) return { ok: false, reason: 'Suma plătită nu se potrivește', result: 'amount_mismatch', clientId };
    if (b.status === 'cancelled') return { ok: false, reason: 'Programarea fusese anulată', clientId };
    if (b.status === 'completed' && b.pay_method !== 'app') return { ok: false, reason: 'Programarea era deja încasată la salon', clientId };
    if (b.status !== 'confirmed' && b.status !== 'completed') return { ok: false, reason: 'Programarea nu mai putea fi plătită', clientId };
    // Încheiată cu „cere plata în aplicație”: acum e plătită online (registrul o trece la online, nu la numerar sau card).
    const r = await env.DB.prepare(
      `UPDATE bookings SET online_paid_bani = ?, online_payment_ref = ?, pay_method = CASE WHEN status = 'completed' AND pay_method = 'app' THEN 'online' ELSE pay_method END
       WHERE id = ? AND online_paid_bani IS NULL AND status IN ('confirmed','completed')`,
    )
      .bind(amount, myRef, ref)
      .run();
    if (!r.meta.changes) return { ok: false, reason: 'Programarea era deja plătită sau anulată', clientId };
    return { ok: true, result: 'booking_paid', clientId };
  }

  // Abonament cumpărat din aplicație: `ref` e id-ul abonamentului care se creează acum (o singură dată).
  const clientId = s.metadata?.client || null;
  const exists = await env.DB.prepare('SELECT 1 FROM subscriptions WHERE id = ?').bind(ref).first();
  if (exists) return { ok: true, result: 'sub_paid', clientId };
  const plan = await env.DB.prepare('SELECT price_bani FROM plans WHERE id = ?').bind(s.metadata?.plan ?? '').first<{ price_bani: number }>();
  if (!plan || !clientId) return { ok: false, reason: 'Abonamentul nu mai există', clientId };
  if (amount !== plan.price_bani) return { ok: false, reason: 'Suma plătită nu se potrivește (prețul abonamentului s-a schimbat)', result: 'amount_mismatch', clientId };
  try {
    await activateSubscription(env, clientId, s.metadata!.plan!, null, 'Plătit online', false, { id: ref, payMethod: 'online', anyPlan: true });
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return { ok: false, reason: 'Contul clientului nu mai există', clientId };
    throw e;
  }
  return { ok: true, result: 'sub_paid', clientId };
}

type PaymentRow = {
  id: string;
  kind: Kind;
  ref: string;
  client_id: string | null;
  session_id: string;
  payment_intent: string | null;
  amount_bani: number;
  status: 'paid' | 'refunded' | 'to_refund';
  note: string;
  credit_bani: number;
  refunded_bani: number;
  created_at: string;
  refunded_at: string | null;
  refunded_by: string | null;
  refund_ref: string | null;
  invoice_id: string | null;
  renewal: number;
};

/** Programarea a cărei plată e aceasta: o marcăm returnată (clientul vede „returnată”). */
async function syncBookingRefund(env: Env, p: PaymentRow, at: string) {
  if (p.kind !== 'booking') return;
  await env.DB.prepare('UPDATE bookings SET online_refunded_at = ? WHERE id = ? AND online_refunded_at IS NULL AND online_payment_ref IN (?, ?)')
    .bind(at, p.ref, p.payment_intent ?? '', p.session_id)
    .run();
}

/** Returnează pe card o plată din registru. Întoarce true dacă Stripe a acceptat; altfel plata rămâne „de returnat”, cu motivul. */
/** `retry`: o nouă încercare din panou folosește altă cheie de idempotență (Stripe păstrează 24 de ore și răspunsurile cu eroare). */
export async function refundPayment(env: Env, id: string, reason: string, retry = false): Promise<boolean> {
  const p = await env.DB.prepare('SELECT * FROM online_payments WHERE id = ?').bind(id).first<PaymentRow>();
  if (!p) return false;
  if (p.status === 'refunded') return true;
  const flag = async () => {
    await env.DB.prepare(`UPDATE online_payments SET status = 'to_refund', note = ? WHERE id = ? AND status != 'refunded'`).bind(reason.slice(0, 300), id).run();
    return false;
  };
  // Plată NETOPIA (ntp_…): returnarea se face la NETOPIA, pentru ce n-a fost returnat încă.
  if (p.payment_intent?.startsWith('ntp_')) {
    const left = p.amount_bani - p.refunded_bani;
    const rid = await netopiaRefund(env, p.payment_intent, left);
    if (!rid) return flag();
    const at = iso(new Date());
    await env.DB.prepare(
      `UPDATE online_payments SET status = 'refunded', note = ?, refunded_at = ?, refunded_by = 'stripe', refund_ref = ?, refunded_bani = amount_bani, credit_bani = 0 WHERE id = ?`,
    )
      .bind(reason.slice(0, 300), at, rid, id)
      .run();
    await syncBookingRefund(env, p, at);
    return true;
  }
  // Plată recurentă (factură Stripe): plata cu care se returnează (pi_…) se ia din factură, dacă evenimentul n-a avut-o.
  if (!p.payment_intent && p.invoice_id && env.STRIPE_SECRET_KEY) {
    p.payment_intent = await invoicePaymentIntent(env, p.invoice_id).catch(() => null);
    if (p.payment_intent) await env.DB.prepare('UPDATE online_payments SET payment_intent = ? WHERE id = ? AND payment_intent IS NULL').bind(p.payment_intent, id).run();
  }
  if (!p.payment_intent?.startsWith('pi_') || !env.STRIPE_SECRET_KEY) return flag();
  let r: Awaited<ReturnType<typeof stripePost>>;
  try {
    r = await stripePost(
      env,
      '/v1/refunds',
      new URLSearchParams({ payment_intent: p.payment_intent, 'metadata[payment]': id, 'metadata[kind]': p.kind, 'metadata[ref]': p.ref }),
      retry ? `refund-${id}-${Date.now()}` : `refund-${id}`,
    );
  } catch (e) {
    console.error('stripe refund', id, e);
    return flag();
  }
  if (!r.ok) {
    console.error('stripe refund', id, r.status, r.json?.error?.message);
    return flag();
  }
  const now = iso(new Date());
  await env.DB.prepare(`UPDATE online_payments SET status = 'refunded', note = ?, refunded_at = ?, refunded_by = 'stripe', refund_ref = ? WHERE id = ?`)
    .bind(reason.slice(0, 300), now, r.json?.id ?? null, id)
    .run();
  await syncBookingRefund(env, p, now);
  return true;
}

/** Plata Stripe (pi_…) a unei facturi: în versiunile vechi ale API-ului e pe factură, în cele noi în lista ei de plăți. */
export async function invoicePaymentIntent(env: Env, invoiceId: string): Promise<string | null> {
  const r = await stripeCall(env, 'GET', `/v1/invoices/${encodeURIComponent(invoiceId)}?expand[]=payments`);
  if (!r.ok || !r.json) return null;
  const j = r.json as { payment_intent?: unknown; payments?: { data?: Array<{ payment?: { payment_intent?: unknown } }> } };
  const pi = typeof j.payment_intent === 'string' ? j.payment_intent : j.payments?.data?.map((x) => x.payment?.payment_intent).find((x) => typeof x === 'string');
  return typeof pi === 'string' && pi.startsWith('pi_') ? pi : null;
}

/**
 * Ceva plătit cu cardul a fost anulat (comandă, card cadou sau abonament nefolosit): banii NU se returnează singuri pe card.
 * Rămân sold în contul celui care a plătit (se folosește singur la următoarea programare); fără cont, plata apare „de returnat”.
 * Doar proprietarul returnează pe card, din panou (Plăți online).
 */
export async function creditFor(env: Env, kind: Kind, ref: string, reason: string) {
  const c = await env.DB.prepare(
    `UPDATE online_payments SET credit_bani = amount_bani - refunded_bani, note = ? WHERE kind = ? AND ref = ? AND status = 'paid' AND client_id IS NOT NULL AND credit_bani = 0`,
  )
    .bind(`${reason}: banii au rămas sold în contul clientului`.slice(0, 300), kind, ref)
    .run();
  const f = await env.DB.prepare(`UPDATE online_payments SET status = 'to_refund', note = ? WHERE kind = ? AND ref = ? AND status = 'paid' AND client_id IS NULL`)
    .bind(`${reason} (cumpărător fără cont)`.slice(0, 300), kind, ref)
    .run();
  return { credited: c.meta.changes, flagged: f.meta.changes };
}

/**
 * Programare plătită (cu cardul sau din sold) și anulată: banii NU se returnează singuri pe card, ci rămân sold în contul clientului
 * și se folosesc singuri la următoarea programare. Doar proprietarul îi returnează, din panou (Plăți online → „Returnează pe card”).
 * Întoarce suma trecută în sold (bani).
 */
export async function creditBooking(env: Env, bookingId: string, reason = 'Programare anulată'): Promise<number> {
  const b = await env.DB.prepare('SELECT online_paid_bani, online_payment_ref FROM bookings WHERE id = ?')
    .bind(bookingId)
    .first<{ online_paid_bani: number | null; online_payment_ref: string | null }>();
  if (!b?.online_paid_bani || !b.online_payment_ref) return 0;
  const pay = await env.DB.prepare(`SELECT id FROM online_payments WHERE (payment_intent = ?1 OR session_id = ?1) AND status != 'refunded' LIMIT 1`)
    .bind(b.online_payment_ref)
    .first<{ id: string }>();
  if (!pay) return 0;
  // Marcat întâi pe programare: o anulare repetată nu adaugă soldul de două ori.
  const now = iso(new Date());
  const m = await env.DB.prepare('UPDATE bookings SET online_credited_at = ? WHERE id = ? AND online_credited_at IS NULL AND online_refunded_at IS NULL AND online_paid_bani > 0')
    .bind(now, bookingId)
    .run();
  if (!m.meta.changes) return 0;
  await env.DB.prepare('UPDATE online_payments SET credit_bani = min(amount_bani - refunded_bani, credit_bani + ?), note = ? WHERE id = ?')
    .bind(b.online_paid_bani, `${reason}: banii au rămas sold în contul clientului`.slice(0, 300), pay.id)
    .run();
  return b.online_paid_bani;
}

/**
 * Programare nouă (confirmată) a unui client cu sold: soldul plătește programarea (cât ajunge), iar ea apare „💳 Plătit”.
 * Se folosește cea mai veche plată cu sold. Întoarce suma folosită (bani).
 */
export async function applyCredit(env: Env, bookingId: string): Promise<number> {
  const b = await env.DB.prepare('SELECT client_id, price_bani, status, online_paid_bani FROM bookings WHERE id = ?')
    .bind(bookingId)
    .first<{ client_id: string; price_bani: number; status: string; online_paid_bani: number | null }>();
  if (!b || b.status !== 'confirmed' || b.online_paid_bani || !(b.price_bani > 0)) return 0;
  const c = await env.DB.prepare(
    `SELECT id, payment_intent, session_id, credit_bani FROM online_payments WHERE client_id = ? AND credit_bani > 0 AND status = 'paid' ORDER BY created_at LIMIT 1`,
  )
    .bind(b.client_id)
    .first<{ id: string; payment_intent: string | null; session_id: string; credit_bani: number }>();
  if (!c) return 0;
  const use = Math.min(c.credit_bani, b.price_bani);
  const took = await env.DB.prepare('UPDATE online_payments SET credit_bani = credit_bani - ? WHERE id = ? AND credit_bani >= ?').bind(use, c.id, use).run();
  if (!took.meta.changes) return 0;
  const set = await env.DB.prepare('UPDATE bookings SET online_paid_bani = ?, online_payment_ref = ?, online_credited_at = NULL WHERE id = ? AND online_paid_bani IS NULL')
    .bind(use, c.payment_intent ?? c.session_id, bookingId)
    .run();
  if (!set.meta.changes) {
    await env.DB.prepare('UPDATE online_payments SET credit_bani = credit_bani + ? WHERE id = ?').bind(use, c.id).run();
    return 0;
  }
  return use;
}

/** Soldul unui client (bani): plățile cu cardul rămase nefolosite după anulări. */
export async function clientCredit(env: Env, clientId: string): Promise<number> {
  const r = await env.DB.prepare(`SELECT coalesce(sum(credit_bani), 0) AS s FROM online_payments WHERE client_id = ? AND credit_bani > 0 AND status = 'paid'`)
    .bind(clientId)
    .first<{ s: number }>();
  return r?.s ?? 0;
}

/**
 * Din panou (doar proprietarul) sau la ștergerea contului: returnează pe card soldul rămas dintr-o plată (returnare parțială în Stripe).
 * Aruncă dacă Stripe refuză; atunci soldul rămâne neschimbat.
 */
export async function refundCredit(env: Env, id: string, by: string): Promise<{ refunded: number }> {
  const p = await env.DB.prepare('SELECT * FROM online_payments WHERE id = ?').bind(id).first<PaymentRow>();
  if (!p) throw new HttpError(404, 'not_found');
  if (p.status !== 'paid' || !(p.credit_bani > 0)) throw new HttpError(409, 'no_credit');
  const amount = p.credit_bani;
  let pi: string | null;
  let refundRef: string | null;
  if (p.payment_intent?.startsWith('ntp_')) {
    // Plată NETOPIA: returnare parțială la NETOPIA.
    if (!netopiaOn(env)) throw new HttpError(409, 'payments_off');
    pi = p.payment_intent;
    refundRef = await netopiaRefund(env, pi, amount);
    if (!refundRef) throw new HttpError(409, 'refund_failed');
  } else {
    if (!env.STRIPE_SECRET_KEY) throw new HttpError(409, 'payments_off');
    pi = p.payment_intent ?? (p.invoice_id ? await invoicePaymentIntent(env, p.invoice_id).catch(() => null) : null);
    if (!pi?.startsWith('pi_')) throw new HttpError(409, 'refund_failed');
    const r = await stripePost(
      env,
      '/v1/refunds',
      new URLSearchParams({ payment_intent: pi, amount: String(amount), 'metadata[payment]': id, 'metadata[kind]': p.kind, 'metadata[ref]': p.ref }),
      `credit-refund-${id}-${p.refunded_bani}-${amount}`,
    ).catch(() => null);
    if (!r?.ok) {
      console.error('stripe credit refund', id, r?.status, r?.json?.error?.message);
      throw new HttpError(409, 'refund_failed');
    }
    refundRef = r.json?.id ?? null;
  }
  const now = iso(new Date());
  const full = p.refunded_bani + amount >= p.amount_bani;
  await env.DB.prepare(
    `UPDATE online_payments SET credit_bani = credit_bani - ?, refunded_bani = refunded_bani + ?, refunded_at = ?, refunded_by = ?, refund_ref = ?,
       status = CASE WHEN ? THEN 'refunded' ELSE status END, note = ? WHERE id = ?`,
  )
    .bind(amount, amount, now, by, refundRef, full ? 1 : 0, `Returnat pe card: ${(amount / 100).toFixed(2).replace('.', ',')} lei`, id)
    .run();
  // Programările anulate a căror plată era în sold: acum apar „returnată pe card”.
  await env.DB.prepare('UPDATE bookings SET online_refunded_at = ? WHERE online_credited_at IS NOT NULL AND online_refunded_at IS NULL AND online_payment_ref IN (?, ?)')
    .bind(now, pi, p.session_id)
    .run();
  return { refunded: amount };
}

/** Contul se șterge: soldul rămas se returnează pe card (nu putem păstra banii unui cont șters). Ce nu merge rămâne „de returnat”. */
export async function refundClientCredits(env: Env, clientId: string) {
  const r = await env.DB.prepare(`SELECT id FROM online_payments WHERE client_id = ? AND credit_bani > 0 AND status = 'paid'`).bind(clientId).all<{ id: string }>();
  for (const p of r.results) {
    try {
      await refundCredit(env, p.id, 'stripe');
    } catch (e) {
      console.error('refund credit on delete', p.id, e);
      await env.DB.prepare(`UPDATE online_payments SET status = 'to_refund', note = 'Cont șters: soldul trebuie returnat pe card' WHERE id = ?`).bind(p.id).run();
    }
  }
}

/**
 * Anulare din panou a ceva plătit online care s-a putut folosi deja (card cadou, abonament). Nimic nu se returnează singur pe card:
 * nefolosit, toată plata rămâne sold în contul clientului; folosit parțial, rămâne sold doar partea nefolosită (`unusedBani`, poate fi 0:
 * salonul păstrează banii). Doar proprietarul returnează pe card, din Plăți online.
 */
export async function creditOrFlag(env: Env, kind: Kind, ref: string, reason: string, unusedBani: number | 'all') {
  if (unusedBani === 'all') return creditFor(env, kind, ref, reason);
  const left = Math.max(0, Math.round(unusedBani));
  const r = await env.DB.prepare(
    `UPDATE online_payments SET credit_bani = min(?, amount_bani - refunded_bani), note = ? WHERE kind = ? AND ref = ? AND status = 'paid' AND credit_bani = 0`,
  )
    .bind(left, `${reason}${left ? `: ${(left / 100).toFixed(2).replace('.', ',')} lei au rămas sold în contul clientului` : ': banii rămân la salon'}`.slice(0, 300), kind, ref)
    .run();
  return { credited: r.meta.changes, flagged: 0 };
}

/** Din panou: o plată „de returnat” a fost returnată de mână (din Stripe sau altfel). */
export async function markRefunded(env: Env, id: string, adminId: string) {
  const p = await env.DB.prepare('SELECT * FROM online_payments WHERE id = ?').bind(id).first<PaymentRow>();
  if (!p) throw new HttpError(404, 'not_found');
  if (p.status !== 'to_refund') throw new HttpError(409, 'not_to_refund');
  const now = iso(new Date());
  await env.DB.prepare(`UPDATE online_payments SET status = 'refunded', refunded_at = ?, refunded_by = ? WHERE id = ? AND status = 'to_refund'`).bind(now, adminId, id).run();
  await syncBookingRefund(env, p, now);
}

/** Din panou: încearcă din nou returnarea automată a unei plăți „de returnat”. */
export async function retryRefund(env: Env, id: string) {
  const p = await env.DB.prepare('SELECT status, note FROM online_payments WHERE id = ?').bind(id).first<{ status: string; note: string }>();
  if (!p) throw new HttpError(404, 'not_found');
  if (p.status !== 'to_refund') throw new HttpError(409, 'not_to_refund');
  return refundPayment(env, id, p.note || 'Returnare din panou', true);
}

const KIND_LABEL: Record<Kind, string> = { booking: 'Programare', order: 'Comandă magazin', gift: 'Card cadou', sub: 'Abonament' };
export const PAY_STATUS: Record<PaymentRow['status'], string> = { paid: 'Plătită', refunded: 'Returnată', to_refund: 'De returnat' };

/** Plățile online dintr-o perioadă (date ISO), cele mai noi primele, cu totaluri. `contacts` = include telefonul clientului. */
export async function listPayments(env: Env, f: { start: string; end: string; status?: string; kind?: string; contacts: boolean }) {
  // „Sold în cont”: toate plățile cu sold nefolosit, oricât de vechi.
  const credit = f.status === 'credit';
  const where = credit ? [`p.status = 'paid'`, 'p.credit_bani > 0'] : ['p.created_at >= ?', 'p.created_at < ?'];
  const vals: unknown[] = credit ? [] : [f.start, f.end];
  if (!credit && f.status && f.status in PAY_STATUS) where.push('p.status = ?'), vals.push(f.status);
  if (f.kind && KINDS.includes(f.kind as Kind)) where.push('p.kind = ?'), vals.push(f.kind);
  const r = await env.DB.prepare(
    `SELECT p.*, c.name AS client_name, c.phone AS client_phone, s.name AS service_name, b.starts_at AS booking_start, sb.name AS sub_name, g.code AS gift_code,
       coalesce(nullif(a.name, ''), a.email) AS refunded_by_name
     FROM online_payments p LEFT JOIN clients c ON c.id = p.client_id
     LEFT JOIN bookings b ON p.kind = 'booking' AND b.id = p.ref LEFT JOIN services s ON s.id = b.service_id
     LEFT JOIN subscriptions sb ON p.kind = 'sub' AND sb.id = p.ref
     LEFT JOIN gift_cards g ON p.kind = 'gift' AND g.id = p.ref
     LEFT JOIN admins a ON a.id = p.refunded_by
     WHERE ${where.join(' AND ')} ORDER BY p.created_at DESC LIMIT 2000`,
  )
    .bind(...vals)
    .all<PaymentRow & { client_name: string | null; client_phone: string | null; service_name: string | null; booking_start: string | null; sub_name: string | null; gift_code: string | null; refunded_by_name: string | null }>();
  const items = r.results.map((p) => ({
    id: p.id,
    kind: p.kind,
    kindLabel: KIND_LABEL[p.kind],
    ref: p.ref,
    what:
      p.kind === 'booking'
        ? (p.service_name ?? 'Programare')
        : p.kind === 'order'
          ? `Comanda ${p.ref.slice(-5).toUpperCase()}`
          : p.kind === 'gift'
            ? `Card cadou${p.gift_code ? ` ${p.gift_code}` : ''}`
            : `Abonament${p.sub_name ? `: ${p.sub_name}` : ''}${p.renewal ? ' · reînnoire automată' : ''}`,
    renewal: !!p.renewal,
    bookingStart: p.booking_start,
    clientId: p.client_id,
    clientName: p.client_name ?? '',
    ...(f.contacts && { clientPhone: p.client_phone?.startsWith('deleted:') ? '' : (p.client_phone ?? '') }),
    amount: p.amount_bani / 100,
    // Sold rămas în contul clientului din această plată (după o anulare) și cât s-a returnat deja pe card.
    credit: p.credit_bani / 100,
    refundedAmount: p.refunded_bani / 100,
    status: p.status,
    note: p.note,
    // Referința Stripe: plata (pi_…) dacă o avem, altfel sesiunea (cs_…).
    stripeRef: p.payment_intent ?? p.session_id,
    refundRef: p.refund_ref,
    createdAt: p.created_at,
    refundedAt: p.refunded_at,
    refundedBy: p.refunded_by === 'stripe' ? (p.payment_intent?.startsWith('ntp_') ? 'automat (NETOPIA)' : 'automat (Stripe)') : (p.refunded_by_name ?? (p.refunded_by ? 'echipa' : null)),
  }));
  const sum = (st: string) => items.filter((x) => x.status === st).reduce((n, x) => n + Math.round(x.amount * 100), 0) / 100;
  return {
    items,
    totals: { credit: items.filter((x) => x.status === 'paid').reduce((n, x) => n + Math.round(x.credit * 100), 0) / 100, count: items.length, paid: sum('paid'), refunded: sum('refunded'), toRefund: sum('to_refund'), toRefundCount: items.filter((x) => x.status === 'to_refund').length },
  };
}

/** Starea plăților online pentru Setări: ce lipsește (doar da/nu), modul cheii (test/live, niciodată cheia), adresa webhook-ului. */
export async function paymentsStatus(env: Env, reqUrl: string) {
  const key = env.STRIPE_SECRET_KEY ?? '';
  const mode = !key ? null : /^(sk|rk)_test_/.test(key) ? 'test' : /^(sk|rk)_live_/.test(key) ? 'live' : 'unknown';
  const base = publicBase(env, reqUrl);
  const [last, bad, open] = await Promise.all([
    getSetting<{ at?: string; type?: string; result?: string }>(env, 'stripe_webhook', {}),
    getSetting<{ at?: string }>(env, 'stripe_webhook_bad', {}),
    env.DB.prepare(`SELECT count(*) AS n, coalesce(sum(amount_bani), 0) AS s FROM online_payments WHERE status = 'to_refund'`).first<{ n: number; s: number }>(),
  ]);
  return {
    on: onlinePaymentsOn(env),
    // Cine primește plățile noi acum: 'netopia' (România) sau 'stripe'.
    provider: paymentProvider(env),
    netopia: await netopiaStatus(env, base),
    missing: { STRIPE_SECRET_KEY: !env.STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET: !env.STRIPE_WEBHOOK_SECRET, PUBLIC_URL: !env.PUBLIC_URL },
    mode,
    base,
    webhookUrl: `${base}/v1/payments/stripe`,
    events: STRIPE_EVENTS,
    lastWebhookAt: last.at ?? null,
    lastWebhookType: last.type ?? null,
    lastWebhookResult: last.result ?? null,
    lastBadSignatureAt: bad.at ?? null,
    toRefund: { count: open?.n ?? 0, amount: (open?.s ?? 0) / 100 },
  };
}
