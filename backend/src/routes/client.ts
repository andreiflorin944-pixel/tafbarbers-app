import { Hono } from 'hono';
import { hashPassword, newId, normalizePhone, requireClient, sha256, tokenFrom, verifyPassword } from '../auth';
import { clearFailures, lockedMinutes, loginKeys, recordFailure, throwIfLocked, validClientPassword } from '../clientPassword';
import { checkCode, issueCode, useCode } from '../otp';
import { createGiftCard, getAutomations, giftCard, sendNearby, type GiftCardRow } from '../growth';
import { activeSeason, seasonTexts } from '../seasonCampaign';
import { myRaffle } from '../raffle';
import { BOOKING_SELECT, cancelBooking, createBooking, moveByClient, reportLate } from '../bookings';
import { booking, client, emailTaken, getBusiness, type BookingRow, type ClientRow } from '../db';
import { clientCredit, createCheckout, publicBase } from '../payments';
import { HttpError, type AppEnv } from '../env';
import { iso } from '../time';
import { attributeQr } from '../qr';
import { deleteClient, exportClient } from '../gdpr';
import { cleanSignature, legalPending, marketingChannels, recordConsent } from '../consents';
import { createOrder, getOrder, getOrders, notifyOrder, setOrderStatus } from '../shop';
import { myReferrals } from '../referrals';
import { claimSocialPromo } from '../socialPromo';
import { getStylePhotos } from '../advisor';
import { hairstyle } from '../hairstyles';
import { localize, localizeBookings, localizeText } from '../contentI18n';
import { addExtra, removeExtra } from '../bookingExtras';
import { mySubscriptions } from '../subscriptions';
import { customSubHint, ensureCustomPlan, getCustomSubSettings, quoteCustom } from '../customSubs';
import { cardPortalUrl, createRecurringCheckout, setRenewal } from '../recurring';
import { joinWaitlist, myWaitlist, removeWaitlist } from '../waitlist';
import { activeLocationId } from '../locations';
import { addPhoto, deleteMediaUrl, deletePhoto, getIdentity, mediaUrl, parseBirthDate, saveMedia } from '../identity';

export const clientRoutes = new Hono<AppEnv>();
// Pe căi anume: rutele publice sunt montate tot sub /v1.
for (const p of ['/me', '/me/*', '/bookings', '/bookings/*', '/orders', '/orders/*', '/push-tokens']) clientRoutes.use(p, requireClient);

clientRoutes.get('/me', async (c) => {
  const r = await c.env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(c.get('client').clientId).first<ClientRow>();
  if (!r) throw new HttpError(401, 'unauthorized');
  // Deschiderea aplicației ține contul activ (conturile nefolosite de 1 an se șterg, inactive.ts); o scriere pe zi.
  const today = iso(new Date()).slice(0, 10);
  await c.env.DB.prepare('UPDATE clients SET last_active_at = ? WHERE id = ? AND (last_active_at IS NULL OR last_active_at < ?)').bind(iso(new Date()), r.id, today).run();
  // `legalPending`: aplicația îi arată termenii și politica de derulat, bifat și semnat înainte de orice altceva.
  // `socialPromoClaimed`: și-a deblocat deja reducerea „Urmărește-ne pe rețele” (o singură dată pe cont).
  return c.json({ ...client(r), socialPromoClaimed: !!(r as { social_promo_at?: string | null }).social_promo_at, legalPending: await legalPending(c.env, r.id), credit: (await clientCredit(c.env, r.id)) / 100 });
});

/** Semnarea termenilor și a politicii (cont vechi, client adăugat din panou sau documente actualizate). */
clientRoutes.post('/me/legal-sign', async (c) => {
  const b = await c.req.json<{ signature?: unknown; termsVersion?: unknown; privacyVersion?: unknown; lang?: string }>().catch(() => ({}) as Record<string, undefined>);
  const sign = cleanSignature(b.signature, b.termsVersion, b.privacyVersion);
  const id = c.get('client').clientId;
  await recordConsent(c.env, c, id, { source: 'sign', terms: true, marketing: null, lang: b.lang, sign });
  await c.env.DB.prepare('UPDATE clients SET terms_accepted_at = coalesce(terms_accepted_at, ?) WHERE id = ?').bind(iso(new Date()), id).run();
  return c.json({ ok: true });
});

/** Clientul deja în cont a deschis aplicația dintr-un cod QR. */
clientRoutes.post('/me/qr', async (c) => {
  const b = await c.req.json<{ code?: string }>();
  await attributeQr(c.env, c.get('client').clientId, false, b.code, null);
  return c.json({ ok: true });
});

clientRoutes.patch('/me', async (c) => {
  const b = await c.req.json<{
    name?: string;
    email?: string | null;
    lang?: string;
    birthDate?: string | null;
    marketing?: { sms?: boolean; email?: boolean; push?: boolean };
  }>();
  const id = c.get('client').clientId;
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (typeof b.name === 'string') sets.push('name = ?'), vals.push(b.name.trim().slice(0, 80));
  if (b.email !== undefined) {
    if (b.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email)) throw new HttpError(400, 'invalid_email');
    const me = await c.env.DB.prepare('SELECT phone, email FROM clients WHERE id = ?').bind(id).first<{ phone: string; email: string | null }>();
    // Adresa altui cont nu se poate lua (cu ea se intră în cont).
    if (b.email && b.email.toLowerCase() !== (me?.email ?? '').toLowerCase() && (await emailTaken(c.env, b.email, me?.phone ?? ''))) throw new HttpError(400, 'email_in_use');
    sets.push('email = ?'), vals.push(b.email || null);
  }
  if (b.lang && ['ro', 'en', 'fr', 'ar'].includes(b.lang)) sets.push('lang = ?'), vals.push(b.lang);
  if (b.birthDate !== undefined) {
    // Data nașterii (de ea ține cadoul de ziua clientului) se pune o singură dată; o schimbare o face salonul, din panou.
    const bd = parseBirthDate(b.birthDate);
    const cur = await c.env.DB.prepare('SELECT birth_date FROM clients WHERE id = ?').bind(id).first<{ birth_date: string | null }>();
    if (cur?.birth_date && bd !== cur.birth_date) throw new HttpError(409, 'birth_date_locked');
    if (!cur?.birth_date && bd) sets.push('birth_date = ?'), vals.push(bd);
  }
  for (const ch of ['sms', 'email', 'push'] as const) {
    if (typeof b.marketing?.[ch] === 'boolean') sets.push(`marketing_${ch} = ?`), vals.push(b.marketing[ch] ? 1 : 0);
  }
  // Dovada acordului (GDPR): data ultimei schimbări a preferințelor pentru oferte.
  const mkTouched = !!b.marketing && Object.values(b.marketing).some((v) => typeof v === 'boolean');
  if (mkTouched) sets.push('marketing_consent_at = ?'), vals.push(iso(new Date()));
  const before = mkTouched ? await c.env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(id).first<ClientRow>() : null;
  if (sets.length) await c.env.DB.prepare(`UPDATE clients SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();
  const r = await c.env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(id).first<ClientRow>();
  const me = client(r!);
  // Acordul pentru oferte dat sau retras: un rând nou în dovada acordurilor, doar dacă s-a schimbat ceva.
  if (before && marketingChannels(client(before).marketing) !== marketingChannels(me.marketing)) {
    await recordConsent(c.env, c, id, { source: 'profile', terms: false, marketing: me.marketing, lang: me.lang });
  }
  return c.json(me);
});

// --- Poza de profil și TAF Identity ---

const mimeOf = (h: string | undefined) => (h ?? '').split(';')[0].trim().toLowerCase();

clientRoutes.put('/me/photo', async (c) => {
  const id = c.get('client').clientId;
  const mediaId = await saveMedia(c.env, mimeOf(c.req.header('Content-Type')), await c.req.arrayBuffer(), id);
  const old = await c.env.DB.prepare('SELECT photo_url FROM clients WHERE id = ?').bind(id).first<{ photo_url: string | null }>();
  await c.env.DB.prepare('UPDATE clients SET photo_url = ? WHERE id = ?').bind(mediaUrl(mediaId), id).run();
  await deleteMediaUrl(c.env, old?.photo_url ?? null);
  return c.json({ photoUrl: mediaUrl(mediaId) });
});

clientRoutes.delete('/me/photo', async (c) => {
  const id = c.get('client').clientId;
  const old = await c.env.DB.prepare('SELECT photo_url FROM clients WHERE id = ?').bind(id).first<{ photo_url: string | null }>();
  await c.env.DB.prepare('UPDATE clients SET photo_url = NULL WHERE id = ?').bind(id).run();
  await deleteMediaUrl(c.env, old?.photo_url ?? null);
  return c.json({ ok: true });
});

clientRoutes.get('/me/identity', async (c) => c.json(await getIdentity(c.env, c.get('client').clientId, false)));

clientRoutes.put('/me/identity', async (c) => {
  const b = await c.req.json<{ note?: string }>();
  const id = c.get('client').clientId;
  await c.env.DB.prepare('UPDATE clients SET identity_note = ? WHERE id = ?').bind(String(b.note ?? '').slice(0, 1000), id).run();
  return c.json(await getIdentity(c.env, id, false));
});

clientRoutes.post('/me/identity/photos', async (c) => {
  const caption = (c.req.query('caption') ?? '').trim();
  const p = await addPhoto(c.env, c.get('client').clientId, mimeOf(c.req.header('Content-Type')), await c.req.arrayBuffer(), null, caption);
  return c.json(p, 201);
});

/** Tunsoarea recomandată de consilier, salvată în TAF Identity (poza ei, cu numele tunsorii), ca s-o vadă frizerul. */
clientRoutes.post('/me/identity/photos/style/:key', async (c) => {
  const h = hairstyle(c.req.param('key') ?? '');
  if (!h) throw new HttpError(404, 'not_found');
  const own = (await getStylePhotos(c.env)).photos[h.key]?.match(/^\/v1\/media\/([\w-]+)$/)?.[1];
  const m = await c.env.DB.prepare('SELECT mime, data FROM media WHERE id = ?')
    .bind(own ?? `style-${h.key}`)
    .first<{ mime: string; data: ArrayBuffer | number[] }>();
  if (!m) throw new HttpError(404, 'not_found');
  const buf = m.data instanceof ArrayBuffer ? m.data : new Uint8Array(m.data).buffer;
  const lang = c.req.query('lang');
  const name = lang === 'en' || lang === 'fr' || lang === 'ar' ? h.name[lang] : h.name.ro;
  const p = await addPhoto(c.env, c.get('client').clientId, m.mime, buf, null, name);
  return c.json(p, 201);
});

clientRoutes.patch('/me/identity/photos/:pid', async (c) => {
  const b = await c.req.json<{ caption?: string }>();
  await c.env.DB.prepare('UPDATE client_photos SET caption = ? WHERE id = ? AND client_id = ? AND private = 0')
    .bind(String(b.caption ?? '').slice(0, 200), c.req.param('pid'), c.get('client').clientId)
    .run();
  return c.json({ ok: true });
});

clientRoutes.delete('/me/identity/photos/:pid', async (c) => {
  await deletePhoto(c.env, c.get('client').clientId, c.req.param('pid'), false);
  return c.json({ ok: true });
});

// Titlurile bonusurilor, abonamentele și produsele comandate vin în limba aplicației (`?lang=en`), unde au fost traduse.
/** Telefonul a intrat în zona unei locații (opțiunea „Anunță-mă când sunt lângă salon”); serverul decide dacă trimite. */
clientRoutes.post('/me/nearby', async (c) => {
  const b = await c.req.json<{ locationId?: unknown }>().catch(() => ({}) as { locationId?: unknown });
  return c.json({ sent: await sendNearby(c.env, c.get('client').clientId, b.locationId) });
});

// Tombola săptămânii: dacă clientul e deja înscris săptămâna aceasta și premiile câștigate.
clientRoutes.get('/me/raffle', async (c) => c.json(await myRaffle(c.env, c.get('client').clientId, c.req.query('lang'))));

clientRoutes.get('/me/referrals', async (c) => {
  const lang = c.req.query('lang');
  const r = await myReferrals(c.env, c.get('client').clientId);
  return c.json({
    ...r,
    reward: r.reward && (await localizeText(c.env, lang, r.reward)),
    welcome: r.welcome && (await localizeText(c.env, lang, r.welcome)),
    bonuses: await localize(c.env, lang, r.bonuses, ['title']),
  });
});
/** „Urmărește-ne și deblochezi reducerea”: dă bonusul o singură dată pe cont. */
clientRoutes.post('/me/social-promo', async (c) => {
  const r = await claimSocialPromo(c.env, c.get('client').clientId);
  const [b] = r.bonus ? await localize(c.env, c.req.query('lang'), [r.bonus], ['title']) : [null];
  return c.json({ ...r, bonus: b });
});
clientRoutes.get('/me/subscriptions', async (c) => {
  const lang = c.req.query('lang');
  const r = await mySubscriptions(c.env, c.get('client').clientId);
  return c.json({ plans: await localize(c.env, lang, r.plans, ['name', 'description']), subscriptions: await localize(c.env, lang, r.subscriptions, ['name']) });
});

/**
 * Cumpărat de pe site (`?web=1`, pagina „Contul meu” de la /cont): după plată clientul se întoarce pe site, nu în aplicație.
 * Întoarcerea e la adresa pe care a fost deschisă pagina (tafbarbers.ro sau app.tafbarbers.ro), ca clientul să rămână intrat în cont.
 * Adresele sunt fixe (doar pe serverul nostru), deci nu se poate trimite clientul altundeva.
 */
const webBack = (web: string | undefined, reqUrl: string, tip: string) => {
  if (web !== '1') return {};
  const o = new URL(reqUrl).origin;
  return { successUrl: `${o}/cont/gata?tip=${tip}`, cancelUrl: `${o}/cont?anulat=1` };
};

// Carduri cadou: cele cumpărate de client și cele primite pe numărul lui de telefon.
clientRoutes.get('/me/gift-cards', async (c) => {
  const id = c.get('client').clientId;
  const me = await c.env.DB.prepare('SELECT phone, phone_unverified, lang FROM clients WHERE id = ?').bind(id).first<{ phone: string; phone_unverified: number | null; lang: string | null }>();
  // Cardurile primite pe număr se văd doar după ce numărul e dovedit cu cod prin SMS: altfel cine își face cont
  // cu numărul altcuiva (cod pe e-mail, Apple / Google) ar vedea codurile cardurilor trimise acelui număr.
  const myPhone = me && !me.phone_unverified ? me.phone : '';
  const r = await c.env.DB.prepare(
    `SELECT g.*, b.name AS buyer_name, pc.code AS promo_code FROM gift_cards g LEFT JOIN clients b ON b.id = g.buyer_client_id LEFT JOIN gift_promo_codes pc ON pc.id = g.promo_code_id
     WHERE (g.buyer_client_id = ? OR g.recipient_phone = ?) AND g.status != 'cancelled' ORDER BY g.created_at DESC LIMIT 50`,
  )
    .bind(id, myPhone)
    .all<GiftCardRow>();
  const s = (await getAutomations(c.env)).giftCard;
  const season = await activeSeason(c.env);
  return c.json({
    enabled: s.enabled,
    // Suma campaniei (ex. voucherul de Crăciun de 120 lei) apare printre sume, aleasă din oficiu în aplicație.
    amounts: season?.target === 'gift_card' && season.amount && !s.amounts.includes(season.amount) ? [...s.amounts, season.amount].sort((a, b) => a - b) : s.amounts,
    validMonths: s.validMonths,
    // Campania de sezon care duce la cardul cadou (ex. Crăciun): titlul de sus și urarea pusă din oficiu. null = nu e.
    season: season?.target === 'gift_card' ? seasonTexts(season, c.req.query('lang') || me?.lang) : null,
    bought: r.results.filter((g) => g.buyer_client_id === id).map((g) => ({ ...giftCard(g, true), buyerPhone: undefined, buyerEmail: undefined })),
    // Cel care primește vede codul doar după ce cardul a fost plătit.
    // Cine primește cardul nu vede cât a plătit cumpărătorul și nici codul de reducere.
    received: r.results.filter((g) => !!myPhone && g.recipient_phone === myPhone && g.buyer_client_id !== id).map((g) => ({ ...giftCard(g, true), price: g.amount_bani / 100, promoCode: null, buyerPhone: undefined, buyerEmail: undefined })),
  });
});

clientRoutes.post('/me/gift-cards', async (c) => {
  const b = await c.req.json<{ amount?: number; recipientName?: string; recipientPhone?: string; message?: string; promoCode?: string }>();
  const phone = b.recipientPhone?.trim() ? normalizePhone(b.recipientPhone) : null;
  const id = await createGiftCard(c.env, c.get('client').clientId, { ...b, recipientPhone: phone });
  return c.json({ id }, 201);
});

// Plata online: întoarce adresa paginii de plată Stripe. Codul pleacă automat după confirmarea plății.
clientRoutes.post('/me/gift-cards/:id/pay', async (c) => {
  const id = c.get('client').clientId;
  const g = await c.env.DB.prepare(`SELECT g.id, coalesce(g.price_bani, g.amount_bani) AS amount_bani, g.amount_bani AS value_bani, g.package_name, g.recipient_name, c.email FROM gift_cards g JOIN clients c ON c.id = g.buyer_client_id
     WHERE g.id = ? AND g.buyer_client_id = ? AND g.status = 'pending'`)
    .bind(c.req.param('id'), id)
    .first<{ id: string; amount_bani: number; value_bani: number; package_name: string | null; recipient_name: string; email: string | null }>();
  if (!g) throw new HttpError(409, 'not_pending');
  const shop = (await getBusiness(c.env)).name;
  const url = await createCheckout(c.env, {
    kind: 'gift',
    ref: g.id,
    amountBani: g.amount_bani,
    title: g.package_name ? `${g.package_name} · voucher cadou ${shop} (valoare ${g.value_bani / 100} lei)` : `Card cadou ${shop} · ${g.value_bani / 100} lei${g.value_bani !== g.amount_bani ? ' (cu cod de reducere)' : ''}`,
    email: g.email,
    base: publicBase(c.env, c.req.url),
    clientId: id,
    lang: c.req.query('lang'),
  });
  return c.json({ url });
});

/**
 * Plata cu cardul a unei programări din aplicație: prețul întreg, înainte de vizită, sau suma cerută de echipă
 * („Cere plata în aplicație”, și după tunsoare). O programare plătită deja nu se mai poate plăti.
 */
clientRoutes.post('/bookings/:id/pay', async (c) => {
  const b = await c.env.DB.prepare(`${BOOKING_SELECT} WHERE b.id = ? AND b.client_id = ?`).bind(c.req.param('id'), c.get('client').clientId).first<BookingRow>();
  if (!b) throw new HttpError(404, 'booking_not_found');
  if (b.online_paid_bani) throw new HttpError(409, 'booking_paid');
  const due = booking(b).payDue;
  const amountBani = due ? Math.round(due * 100) : b.status === 'confirmed' && Date.parse(b.starts_at) >= Date.now() ? b.price_bani : 0;
  if (!amountBani) throw new HttpError(409, 'not_payable');
  const me = await c.env.DB.prepare('SELECT email FROM clients WHERE id = ?').bind(b.client_id).first<{ email: string | null }>();
  const biz = await getBusiness(c.env);
  const url = await createCheckout(c.env, {
    kind: 'booking',
    ref: b.id,
    amountBani,
    title: `${b.service_name} · ${b.barber_name} · ${biz.name}`,
    email: me?.email,
    base: publicBase(c.env, c.req.url),
    clientId: b.client_id,
    lang: c.req.query('lang'),
  });
  return c.json({ url });
});

clientRoutes.post('/orders/:id/pay', async (c) => {
  const o = await getOrder(c.env, c.req.param('id')!);
  if (o.clientId !== c.get('client').clientId) throw new HttpError(404, 'not_found');
  if (o.paidAt) throw new HttpError(409, 'order_paid');
  if (o.status !== 'new' && o.status !== 'ready') throw new HttpError(409, 'not_payable');
  const me = await c.env.DB.prepare('SELECT email FROM clients WHERE id = ?').bind(o.clientId).first<{ email: string | null }>();
  const shop = (await getBusiness(c.env)).name;
  const url = await createCheckout(c.env, {
    kind: 'order',
    ref: o.id,
    amountBani: Math.round(o.total * 100),
    title: `Comanda ${o.code} · ${shop}`,
    email: me?.email,
    base: publicBase(c.env, c.req.url),
    clientId: o.clientId,
    lang: c.req.query('lang'),
    ...webBack(c.req.query('web'), c.req.url, 'order'),
  });
  return c.json({ url });
});

/**
 * Cumpără un abonament din aplicație, cu cardul. Se activează singur când Stripe confirmă plata (fără plata online: doar la salon).
 * Planurile de până la un an se plătesc recurent: Stripe taxează singur cardul la fiecare perioadă, până când clientul oprește reînnoirea.
 */
clientRoutes.post('/me/subscriptions/:planId/pay', async (c) => {
  const clientId = c.get('client').clientId;
  const p = await c.env.DB.prepare('SELECT id, name, price_bani, period_days FROM plans WHERE id = ? AND active = 1')
    .bind(c.req.param('planId'))
    .first<{ id: string; name: string; price_bani: number; period_days: number }>();
  if (!p) throw new HttpError(404, 'plan_not_found');
  const shop = (await getBusiness(c.env)).name;
  const base = publicBase(c.env, c.req.url);
  const title = `Abonament ${p.name} · ${shop}`;
  const back = webBack(c.req.query('web'), c.req.url, 'sub');
  const recurring = await createRecurringCheckout(c.env, { clientId, plan: p, title, base, lang: c.req.query('lang'), ...back });
  if (recurring) return c.json({ url: recurring, recurring: true });
  // Perioadă de peste un an: Stripe n-o poate reînnoi singur, deci o plată o singură dată.
  const me = await c.env.DB.prepare('SELECT email FROM clients WHERE id = ?').bind(clientId).first<{ email: string | null }>();
  // Id-ul abonamentului se alege acum; abonamentul apare doar după plată, o singură dată.
  const url = await createCheckout(c.env, {
    kind: 'sub',
    ref: newId('sb'),
    amountBani: p.price_bani,
    title,
    email: me?.email,
    base,
    clientId,
    lang: c.req.query('lang'),
    meta: { plan: p.id },
    ...back,
  });
  return c.json({ url, recurring: false });
});

/** Sugestia pentru clienții fideli de pe Acasă (vizitele din ultimele 30 de zile și cât ar fi economisit), sau `null`. */
clientRoutes.get('/me/custom-sub/hint', async (c) => c.json(await customSubHint(c.env, c.get('client').clientId)));

/**
 * Cumpără un abonament personalizat cu cardul: `{ items: [{ serviceId, qty }], autoRenew }`.
 * `autoRenew: true` = „Retragere automată lunară” (Stripe taxează cardul la fiecare 30 de zile);
 * `false` = „Plătesc eu în fiecare lună” (o plată acum, iar luna următoare clientul plătește din nou din aplicație).
 * Prețul se calculează pe server, cu prețurile de acum.
 */
clientRoutes.post('/me/custom-sub/pay', async (c) => {
  const clientId = c.get('client').clientId;
  const b = await c.req.json<{ items?: unknown; autoRenew?: boolean; barberId?: string | null }>().catch(() => ({}) as { items?: unknown; autoRenew?: boolean; barberId?: string | null });
  const s = await getCustomSubSettings(c.env);
  if (!s.enabled) throw new HttpError(409, 'custom_sub_off');
  const q = await quoteCustom(c.env, b.items, s, b.barberId);
  const planId = await ensureCustomPlan(c.env, q);
  const shop = (await getBusiness(c.env)).name;
  const base = publicBase(c.env, c.req.url);
  const title = `${q.name} · ${shop}`;
  const plan = { id: planId, name: q.name, price_bani: q.priceBani, period_days: q.periodDays };
  const back = webBack(c.req.query('web'), c.req.url, 'sub');
  if (b.autoRenew) {
    const url = await createRecurringCheckout(c.env, { clientId, plan, title, base, lang: c.req.query('lang'), ...back });
    if (url) return c.json({ url, recurring: true });
  }
  const me = await c.env.DB.prepare('SELECT email FROM clients WHERE id = ?').bind(clientId).first<{ email: string | null }>();
  const url = await createCheckout(c.env, {
    kind: 'sub',
    ref: newId('sb'),
    amountBani: q.priceBani,
    title,
    email: me?.email,
    base,
    clientId,
    lang: c.req.query('lang'),
    meta: { plan: planId },
    ...back,
  });
  return c.json({ url, recurring: false });
});

/**
 * Oprește (`{ on: false }`) sau pornește (`{ on: true }`) reînnoirea automată a unui abonament al clientului.
 * Pornită după ce abonamentul Stripe s-a încheiat (sau pentru unul plătit la salon): întoarce `url`, pagina de plată nouă.
 */
clientRoutes.post('/me/subscriptions/:id/renewal', async (c) => {
  const b = await c.req.json<{ on?: boolean }>().catch(() => ({}) as { on?: boolean });
  if (typeof b.on !== 'boolean') throw new HttpError(400, 'invalid_body');
  const shop = (await getBusiness(c.env)).name;
  const r = await setRenewal(c.env, c.req.param('id'), b.on, { clientId: c.get('client').clientId }, {
    base: publicBase(c.env, c.req.url),
    lang: c.req.query('lang'),
    title: async (name) => `Abonament ${name} · ${shop}`,
  });
  return c.json(r);
});

/** „Schimbă cardul” pentru plățile automate ale abonamentului: pagina Stripe unde clientul pune alt card. */
clientRoutes.post('/me/subscriptions/card', async (c) => {
  const url = await cardPortalUrl(c.env, c.get('client').clientId, publicBase(c.env, c.req.url), c.req.query('lang'));
  return c.json({ url });
});

clientRoutes.post('/me/gift-cards/:id/cancel', async (c) => {
  const r = await c.env.DB.prepare(`UPDATE gift_cards SET status = 'cancelled' WHERE id = ? AND buyer_client_id = ? AND status = 'pending'`)
    .bind(c.req.param('id'), c.get('client').clientId)
    .run();
  if (!r.meta.changes) throw new HttpError(409, 'not_pending');
  return c.json({ ok: true });
});

/** Pozele înainte / după ale clientului, puse de frizer. */
clientRoutes.get('/me/before-after', async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT x.id, x.before_media, x.after_media, x.created_at, x.show_example, br.name AS barber_name FROM before_after x LEFT JOIN barbers br ON br.id = x.barber_id
     WHERE x.client_id = ? ORDER BY x.created_at DESC LIMIT 50`,
  )
    .bind(c.get('client').clientId)
    .all<{ id: string; before_media: string; after_media: string; created_at: string; show_example: number; barber_name: string | null }>();
  return c.json(
    r.results.map((x) => ({
      id: x.id,
      before: mediaUrl(x.before_media),
      after: mediaUrl(x.after_media),
      barberName: x.barber_name,
      createdAt: x.created_at,
      // Perechea apare ca exemplu altor clienți în consilierul AI (clientul vede asta și o poate opri).
      showExample: !!x.show_example,
    })),
  );
});

/** Clientul își retrage acordul: perechea nu mai apare ca exemplu altor clienți. */
clientRoutes.post('/me/before-after/:id/hide-example', async (c) => {
  const r = await c.env.DB.prepare('UPDATE before_after SET show_example = 0, example_withdrawn_at = ? WHERE id = ? AND client_id = ? AND show_example = 1')
    .bind(iso(new Date()), c.req.param('id'), c.get('client').clientId)
    .run();
  if (!r.meta.changes) {
    const own = await c.env.DB.prepare('SELECT 1 FROM before_after WHERE id = ? AND client_id = ?').bind(c.req.param('id'), c.get('client').clientId).first();
    if (!own) throw new HttpError(404, 'not_found');
  }
  return c.json({ ok: true });
});

// --- Parola contului (opțională; intrarea cu cod merge în continuare) ---

// Cod pe e-mailul contului (SMS doar fără e-mail), pentru schimbarea parolei când clientul nu o mai știe pe cea veche.
clientRoutes.post('/me/password/code', async (c) => {
  const me = await c.env.DB.prepare('SELECT phone, email FROM clients WHERE id = ?').bind(c.get('client').clientId).first<{ phone: string; email: string | null }>();
  if (!me) throw new HttpError(401, 'unauthorized');
  const channel = me.email ? 'email' : 'sms';
  const { code } = await issueCode(c, { phone: me.phone, email: me.email, channel, lang: c.req.query('lang') ?? 'ro', purpose: 'reset' });
  return c.json({ ok: true, channel, sentTo: me.email ?? me.phone, ...(c.env.DEV_OTP === '1' && { devCode: code }) });
});

// Prima parolă: ajunge să fie în cont. Schimbarea: parola de acum sau un cod proaspăt primit pe e-mail.
// Celelalte dispozitive ies din cont la schimbare (cel de acum rămâne).
clientRoutes.post('/me/password', async (c) => {
  const b = await c.req.json<{ password?: string; current?: string; code?: string }>();
  const id = c.get('client').clientId;
  const password = validClientPassword(b.password);
  const me = await c.env.DB.prepare('SELECT phone, password_hash FROM clients WHERE id = ?').bind(id).first<{ phone: string; password_hash: string | null }>();
  if (!me) throw new HttpError(401, 'unauthorized');
  const keys = await loginKeys(c, null, [id]);
  if (me.password_hash) {
    if (typeof b.current === 'string' && b.current) {
      await throwIfLocked(c.env, keys);
      if (b.current.length > 200 || !(await verifyPassword(b.current, me.password_hash))) {
        await recordFailure(c.env, keys);
        const minutes = await lockedMinutes(c.env, keys);
        if (minutes) throw new HttpError(429, 'login_locked', undefined, { minutes });
        throw new HttpError(400, 'wrong_password');
      }
    } else if (typeof b.code === 'string' && b.code) {
      await useCode(c.env, me.phone, await checkCode(c.env, me.phone, b.code));
    } else throw new HttpError(400, 'current_password_required');
  }
  const keep = await sha256(tokenFrom(c) ?? '');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE clients SET password_hash = ?, password_set_at = ? WHERE id = ?').bind(await hashPassword(password), iso(new Date()), id),
    c.env.DB.prepare(`DELETE FROM sessions WHERE kind = 'client' AND subject_id = ? AND token_hash != ?`).bind(id, keep),
  ]);
  await clearFailures(c.env, keys.accounts);
  return c.json({ ok: true, hasPassword: true });
});

clientRoutes.get('/me/export', async (c) => c.json(await exportClient(c.env, c.get('client').clientId)));

clientRoutes.delete('/me', async (c) => {
  await deleteClient(c.env, c.get('client').clientId);
  return c.json({ ok: true });
});

clientRoutes.get('/me/bookings', async (c) => {
  const r = await c.env.DB.prepare(`${BOOKING_SELECT} WHERE b.client_id = ? ORDER BY b.starts_at DESC LIMIT 100`)
    .bind(c.get('client').clientId)
    .all<BookingRow>();
  return c.json(await localizeBookings(c.env, c.req.query('lang'), r.results.map(booking)));
});

clientRoutes.post('/bookings', async (c) => {
  const b = await c.req.json<{ serviceId?: string; extraServiceIds?: string[]; barberId?: string | null; locationId?: string | null; start?: string; note?: string }>();
  if (!b.serviceId || !b.start) throw new HttpError(400, 'invalid_body');
  // „Orice frizer” din locația aleasă (cu frizer ales, locația e a lui).
  const locationId = b.barberId ? null : await activeLocationId(c.env, b.locationId);
  // Programare și anulare la nesfârșit ar trimite tot atâtea SMS-uri de confirmare: cel mult 10 programări noi pe zi.
  const today = await c.env.DB.prepare(`SELECT count(*) AS n FROM bookings WHERE client_id = ? AND source = 'app' AND created_at > ?`)
    .bind(c.get('client').clientId, iso(new Date(Date.now() - 86_400_000)))
    .first<{ n: number }>();
  if ((today?.n ?? 0) >= 10) throw new HttpError(429, 'too_many_bookings_today');
  // Clientul poate face mai multe programări (și pentru altcineva, sau din timp); doar o limită largă ca să nu blocheze tot
  // programul: cel mult 10 programări viitoare active (cererile în așteptare se numără și ele).
  const created = await createBooking(c.env, {
    maxActive: 10,
    clientId: c.get('client').clientId,
    serviceId: b.serviceId,
    extraServiceIds: b.extraServiceIds,
    barberId: b.barberId ?? null,
    locationId,
    start: b.start,
    note: b.note,
    source: 'app',
    defer: (p) => c.executionCtx.waitUntil(p),
  });
  // Numele serviciului în limba aplicației (ca în lista programărilor).
  return c.json((await localizeBookings(c.env, c.req.query('lang'), [created]))[0], 201);
});

// --- Lista de așteptare: „Anunță-mă dacă se eliberează un loc” ---

clientRoutes.get('/me/waitlist', async (c) => c.json(await myWaitlist(c.env, c.get('client').clientId)));

clientRoutes.post('/me/waitlist', async (c) => {
  const b = await c.req.json<{ serviceId?: string; barberId?: string | null; locationId?: string | null; day?: string; part?: string }>().catch(() => ({}));
  const r = await joinWaitlist(c.env, c.get('client').clientId, b);
  return c.json(r.entry, r.created ? 201 : 200);
});

clientRoutes.delete('/me/waitlist/:id', async (c) => {
  await removeWaitlist(c.env, c.req.param('id'), 'client', { clientId: c.get('client').clientId });
  return c.json({ ok: true });
});

clientRoutes.post('/bookings/:id/cancel', async (c) => {
  const b = await cancelBooking(c.env, c.req.param('id'), 'client', c.get('client').clientId);
  return c.json((await localizeBookings(c.env, c.req.query('lang'), [b]))[0]);
});

// „Mută programarea”: clientul alege altă zi sau oră (același frizer, același serviciu), până cu X ore înainte (Setări).
clientRoutes.post('/bookings/:id/move', async (c) => {
  const body = await c.req.json<{ start?: unknown }>().catch(() => ({}) as { start?: unknown });
  const b = await moveByClient(c.env, c.req.param('id'), c.get('client').clientId, body.start);
  return c.json((await localizeBookings(c.env, c.req.query('lang'), [b]))[0]);
});

// Clientul adaugă un serviciu la programarea lui (ex. Vopsit barbă), dacă frizerul are timp după; sau îl scoate.
clientRoutes.post('/bookings/:id/extras', async (c) => {
  const body = await c.req.json<{ serviceId?: unknown }>().catch(() => ({}) as { serviceId?: unknown });
  const b = await addExtra(c.env, c.req.param('id'), body.serviceId, { clientId: c.get('client').clientId }, { defer: (p) => c.executionCtx.waitUntil(p) });
  return c.json((await localizeBookings(c.env, c.req.query('lang'), [b]))[0]);
});

clientRoutes.delete('/bookings/:id/extras/:extraId', async (c) => {
  const b = await removeExtra(c.env, c.req.param('id'), c.req.param('extraId'), { clientId: c.get('client').clientId });
  return c.json((await localizeBookings(c.env, c.req.query('lang'), [b]))[0]);
});

// „Întârzii”: clientul anunță echipa că ajunge mai târziu (5–30 min, cu o notiță opțională).
clientRoutes.post('/bookings/:id/late', async (c) => {
  const body = await c.req.json<{ minutes?: unknown; note?: unknown }>().catch(() => ({}));
  const b = await reportLate(c.env, c.get('client').clientId, c.req.param('id'), body, (p) => c.executionCtx.waitUntil(p));
  return c.json((await localizeBookings(c.env, c.req.query('lang'), [b]))[0]);
});

// --- Magazin ---

const stripClient = <T extends { clientName: string; clientPhone: string }>({ clientName: _n, clientPhone: _p, ...o }: T) => o;

clientRoutes.get('/me/orders', async (c) => {
  const orders = (await getOrders(c.env, 'o.client_id = ?', [c.get('client').clientId], 50)).map(stripClient);
  const lang = c.req.query('lang');
  const names = await localize(c.env, lang, orders.flatMap((o) => o.items), ['name']);
  let i = 0;
  return c.json(orders.map((o) => ({ ...o, items: o.items.map(() => names[i++]) })));
});

clientRoutes.post('/orders', async (c) => {
  const o = await createOrder(c.env, c.get('client').clientId, await c.req.json());
  c.executionCtx.waitUntil(notifyOrder(c.env, o.id, 'order_created').catch((e) => console.error('order_created', e)));
  return c.json(stripClient(o), 201);
});

clientRoutes.post('/orders/:id/cancel', async (c) => {
  const id = c.req.param('id')!;
  const o = await getOrder(c.env, id);
  if (o.clientId !== c.get('client').clientId) throw new HttpError(404, 'not_found');
  // O comandă plătită online se anulează doar de la salon, care returnează și banii.
  if (o.paidAt) throw new HttpError(409, 'order_paid');
  // Clientul poate anula doar până când salonul o pregătește.
  if (!(await setOrderStatus(c.env, id, 'cancelled', ['new']))) throw new HttpError(409, 'not_cancellable');
  return c.json(stripClient(await getOrder(c.env, id)));
});

clientRoutes.post('/push-tokens', async (c) => {
  const b = await c.req.json<{ token?: string; platform?: string }>();
  if (!b.token || !/^Expo(nent)?PushToken\[.+\]$/.test(b.token)) throw new HttpError(400, 'invalid_token');
  await c.env.DB.prepare(
    `INSERT INTO push_tokens (token, client_id, platform, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET client_id = excluded.client_id, platform = excluded.platform, updated_at = excluded.updated_at`,
  )
    .bind(b.token, c.get('client').clientId, (b.platform ?? '').slice(0, 20), iso(new Date()))
    .run();
  return c.json({ ok: true });
});

/** La ieșirea din cont: telefonul nu mai primește notificările acestui client. */
clientRoutes.delete('/push-tokens', async (c) => {
  const b = await c.req.json<{ token?: string }>().catch(() => ({}) as { token?: string });
  if (b.token) await c.env.DB.prepare('DELETE FROM push_tokens WHERE token = ? AND client_id = ?').bind(b.token, c.get('client').clientId).run();
  return c.json({ ok: true });
});
