import { autoFixAppAccounts } from '../appAccountsCheck';
import { phoneTail } from '../clientMerge';
import { packageWindowFor } from '../giftPackage';
import { Hono } from 'hono';
import { appAnalyticsOn } from '../tracking';
import { getAutomations, nearbyConfig } from '../growth';
import { activePackage, activeSeason, seasonPromo } from '../seasonCampaign';
import { publicRaffle, raffleRules } from '../raffle';
import { publicAppVersions } from '../stores';
import { attributeQr, ipHash } from '../qr';
import { accessFor, availability } from '../availability';
import { createSession, deleteSession, hashPassword, normalizePhone, optionalSession, newId, tokenFrom, verifyPassword } from '../auth';
import { clearFailures, failWrongPassword, findAccounts, loginKeys, parseIdentifier, recordFailure, throwIfLocked, validClientPassword } from '../clientPassword';
import { checkCode, issueCode, useCode } from '../otp';
import { captchaSiteKey, requireCaptcha } from '../captcha';
import { getPlans } from '../subscriptions';
import { getCustomSubSettings, quoteCustom } from '../customSubs';
import { serviceOffers } from '../offers';
import { BARBER_ALBUM_COL } from '../barberAlbum';
import { barber, BARBER_SERVICE_COLS, emailTaken, getBusiness, promo, service, type BarberRow, type PromoRow, type ServiceRow } from '../db';
import { HttpError, paymentProvider, type AppEnv } from '../env';
import { addDays, iso, isDay, localDay } from '../time';
import { extraOpenDays } from '../dayHours';
import { DOCS, legalDoc, type Doc } from '../legal';
import { checkSignature, recordConsent, signatureFrom } from '../consents';
import { localize } from '../contentI18n';
import { activeLocationId, activeLocations } from '../locations';
import { getAppearance } from '../appearance';
import { publicHolidayDecor } from '../holidayDecor';
import { product, type ProductRow } from '../shop';
import { parseBirthDate } from '../identity';
import { applyReferral, type ReferralResult } from '../referrals';

const refGiven = (v: unknown) => typeof v === 'string' && v.trim() !== '';
import { publicSocialPromo } from '../socialPromo';
import { noteWebhook, onlinePaymentsOn, publicBase, verifyStripeSignature } from '../payments';
import { handleNetopiaIpn, netopiaOn, noteNetopia, verifyNetopiaIpn } from '../netopia';
import { handleAnyStripeEvent } from '../recurring';
import { advisorAvailable, getStylePhotos, styleVersion } from '../advisor';
import { linkTicket, readTicket, socialConfig, socialSignIn, verifyIdToken, type Provider } from '../socialLogin';

export const publicRoutes = new Hono<AppEnv>();

/** Ce versiune a aplicației cerem (ecranul „Actualizare obligatorie / recomandată” din aplicație). */
publicRoutes.get('/app-version', async (c) => {
  c.header('Cache-Control', 'public, max-age=300');
  return c.json(await publicAppVersions(c.env));
});

/** O eroare din aplicația de pe telefon (trimisă la pornirea următoare, după o închidere neașteptată). Nu aruncă. */
publicRoutes.post('/app-errors', async (c) => {
  const b = await c.req.json<{ message?: unknown; stack?: unknown; fatal?: unknown; platform?: unknown; version?: unknown }>().catch(() => ({}) as Record<string, unknown>);
  const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
  const message = str(b.message, 500);
  if (!message) return c.json({ ok: true });
  // Cel mult 30 de erori pe zi de pe același IP: altfel oricine ar putea înlocui jurnalul (păstrează ultimele 300) cu mesaje false.
  const ip = await ipHash(c.env, c);
  if (ip) {
    const n = await c.env.DB.prepare(`INSERT INTO assistant_usage (day, key, n) VALUES (?, ?, 1) ON CONFLICT (day, key) DO UPDATE SET n = n + 1 RETURNING n`)
      .bind(iso(new Date()).slice(0, 10), `apperr:${ip}`)
      .first<{ n: number }>();
    if ((n?.n ?? 0) > 30) return c.json({ ok: true });
  }
  const who = await optionalSession(c).catch(() => null);
  console.error('app_error', message);
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO app_errors (id, platform, version, fatal, message, stack, client_id) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
      newId('err'),
      str(b.platform, 20),
      str(b.version, 30),
      b.fatal ? 1 : 0,
      message,
      str(b.stack, 4000),
      who?.kind === 'client' ? who.id : null,
    ),
    c.env.DB.prepare('DELETE FROM app_errors WHERE id NOT IN (SELECT id FROM app_errors ORDER BY created_at DESC LIMIT 300)'),
  ]);
  return c.json({ ok: true });
});

/** „Ești lângă salon”: zonele pe care le urmărește aplicația (doar la clienții care au pornit opțiunea). */
publicRoutes.get('/nearby', async (c) => c.json(await nearbyConfig(c.env)));

publicRoutes.get('/business', async (c) => {
  const [biz, appearance, auto, advisor, stylePhotos, captchaKey, analytics] = await Promise.all([getBusiness(c.env), getAppearance(c.env), getAutomations(c.env), advisorAvailable(c.env), getStylePhotos(c.env), captchaSiteKey(c.env), appAnalyticsOn(c.env)]);
  // Programul salonului = reuniunea programului frizerilor, pe zile (0 = duminică).
  const rows = await c.env.DB.prepare(
    `SELECT h.weekday, MIN(h.start_min) AS s, MAX(h.end_min) AS e
     FROM working_hours h JOIN barbers b ON b.id = h.barber_id WHERE b.active = 1 GROUP BY h.weekday`,
  ).all<{ weekday: number; s: number; e: number }>();
  const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const hours = Array.from({ length: 7 }, (_, wd) => {
    const r = rows.results.find((x) => x.weekday === wd);
    return r ? { open: hm(r.s), close: hm(r.e) } : null;
  });
  // Zilele închise de obicei în care lucrează totuși cineva (program pe zile, ex. o duminică): aplicația le lasă alese.
  const today = localDay(c.env.TIMEZONE, new Date());
  const openDays = await extraOpenDays(c.env, today, addDays(today, Math.max(31, biz.maxDaysAhead ?? 30) + 1));
  // Textele despre salon în limba aplicației (`?lang=en`), unde au fost traduse.
  const [texts] = await localize(c.env, c.req.query('lang'), [biz], ['tagline', 'description', 'cancellationPolicy']);
  const socialPromo = await publicSocialPromo(c.env, biz);
  const decor = await publicHolidayDecor(c.env, c.req.query('lang'));
  return c.json({ ...texts, hours, openDays, socialPromo, decor, appearance, onlinePayments: onlinePaymentsOn(c.env), autoRenewPay: paymentProvider(c.env) === 'stripe', otpSms: auto.otpSms, social: socialConfig(c.env), advisor, styleV: styleVersion(stylePhotos), captchaSiteKey: captchaKey, googleReviewUrl: auto.links?.googleReviewUrl || null, analytics });
});

// Stripe ne anunță aici plățile. Semnătura se verifică pe corpul exact, cu secretul webhook-ului.
publicRoutes.post('/payments/stripe', async (c) => {
  const secret = c.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new HttpError(404, 'not_found');
  const body = await c.req.text();
  if (!(await verifyStripeSignature(secret, body, c.req.header('stripe-signature')))) {
    // Semnătură greșită: de obicei secretul webhook-ului nu e cel din Stripe. Se vede în Setări → Plăți online.
    await noteWebhook(c.env, 'stripe_webhook_bad', {});
    throw new HttpError(400, 'bad_signature');
  }
  let ev: Parameters<typeof handleAnyStripeEvent>[1];
  try {
    ev = JSON.parse(body);
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
  const result = await handleAnyStripeEvent(c.env, ev, publicBase(c.env, c.req.url));
  await noteWebhook(c.env, 'stripe_webhook', { type: String(ev.type ?? ''), result });
  return c.json({ received: true, result });
});

// NETOPIA ne anunță aici plățile (IPN). Semnătura (JWT RS512) se verifică pe corpul exact; răspunsul cerut de NETOPIA e { errorCode: 0 }.
publicRoutes.post('/payments/netopia', async (c) => {
  if (!netopiaOn(c.env)) throw new HttpError(404, 'not_found');
  const body = await c.req.text();
  const bad = await verifyNetopiaIpn(c.env, body, c.req.header('verification-token') ?? c.req.header('authorization'));
  if (bad) {
    await noteNetopia(c.env, 'netopia_ipn_bad', { reason: bad });
    return c.json({ errorType: 2, errorCode: 1, errorMessage: bad }, 400);
  }
  let ev: Parameters<typeof handleNetopiaIpn>[1];
  try {
    ev = JSON.parse(body);
  } catch {
    return c.json({ errorType: 2, errorCode: 1, errorMessage: 'invalid_json' }, 400);
  }
  // O eroare neașteptată (ex. baza de date) aruncă mai departe: răspunsul nu e 200, deci NETOPIA retrimite notificarea.
  const result = await handleNetopiaIpn(c.env, ev);
  await noteNetopia(c.env, 'netopia_ipn', { result });
  return c.json({ errorCode: 0 });
});

// Pozele urcate din panou. Id-ul e nou la fiecare urcare, deci se pot ține în cache oricât.
publicRoutes.get('/media/:id', async (c) => {
  const r = await c.env.DB.prepare('SELECT mime, data FROM media WHERE id = ?').bind(c.req.param('id')).first<{ mime: string; data: ArrayBuffer | number[] }>();
  if (!r) throw new HttpError(404, 'not_found');
  const body = r.data instanceof ArrayBuffer ? r.data : new Uint8Array(r.data).buffer;
  return c.body(body as ArrayBuffer, 200, {
    'Content-Type': r.mime,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  });
});

publicRoutes.get('/products', async (c) => {
  const r = await c.env.DB.prepare('SELECT * FROM products WHERE active = 1 AND for_sale = 1 ORDER BY sort, name').all<ProductRow>();
  return c.json(await localize(c.env, c.req.query('lang'), r.results.map(product), ['name', 'description']));
});

// Serviciile „doar membri” apar doar pentru membrii TAF Club (sau abonament activ) și pentru echipă.
// `?addons=1`: doar „extra fără timp” (ex. Spălat), care se adaugă pe o programare; fără el, doar serviciile care se programează.
publicRoutes.get('/services', async (c) => {
  const who = await optionalSession(c);
  const all = who?.kind === 'admin' || (await accessFor(c.env, who?.kind === 'client' ? who.id : null)) === 'member';
  const addons = c.req.query('addons') === '1' ? 1 : 0;
  const [r, offers] = await Promise.all([
    c.env.DB.prepare(`SELECT * FROM services WHERE active = 1 AND addon = ?${all ? '' : ' AND members_only = 0'} ORDER BY sort, name`).bind(addons).all<ServiceRow>(),
    serviceOffers(c.env),
  ]);
  // `offer`: reducerea din bannerul activ; aplicația arată prețul redus, iar serverul îl pune la programare.
  // Pachetul de sezon (ex. Experiența TAF): cine are voucherul pachetului primește zilele în care se poate programa (`packageWindow`).
  // Ceilalți îl văd cât timp pachetul se vinde (ex. 1–24 decembrie), cu prețul de cumpărare (`packageBuy`), dar nu se pot programa la el.
  const hasPkg = r.results.some((x) => x.gift_package);
  const win = hasPkg && who?.kind === 'client' ? await packageWindowFor(c.env, who.id) : null;
  const sale = hasPkg && !win && who?.kind !== 'admin' ? await activePackage(c.env) : null;
  const list = r.results
    .filter((x) => !x.gift_package || who?.kind === 'admin' || win || sale)
    .map((x) => ({
      ...service(x),
      ...(offers.has(x.id) && { offer: offers.get(x.id) }),
      ...(x.gift_package && win && { packageWindow: { from: win.from, until: win.until } }),
      ...(x.gift_package && !win && sale && { packageBuy: { price: sale.price, value: sale.value } }),
    }));
  return c.json(await localize(c.env, c.req.query('lang'), list, ['name', 'description']));
});

/**
 * GET /next-free?serviceId=… — prima oră liberă (la orice frizer, în orice locație), pentru cardul de pe prima pagină.
 * Fără serviciu: ultimul serviciu programat de client (dacă e logat), altfel primul serviciu din listă.
 * Caută din azi până la limita „cu câte zile înainte” (cel mult 21 de zile). `null` dacă nu e nimic liber.
 */
publicRoutes.get('/next-free', async (c) => {
  const who = await optionalSession(c);
  const access = who?.kind === 'admin' ? 'staff' : await accessFor(c.env, who?.id);
  const asked = c.req.query('serviceId');
  let serviceId: string | null = null;
  if (asked) serviceId = (await c.env.DB.prepare('SELECT id FROM services WHERE id = ? AND active = 1 AND addon = 0').bind(asked).first<{ id: string }>())?.id ?? null;
  if (!serviceId && who?.kind === 'client') {
    serviceId =
      (
        await c.env.DB.prepare(
          `SELECT b.service_id AS id FROM bookings b JOIN services s ON s.id = b.service_id AND s.active = 1 AND s.addon = 0${access === 'public' ? ' AND s.members_only = 0' : ''} WHERE b.client_id = ? AND s.gift_package = 0 ORDER BY b.starts_at DESC LIMIT 1`,
        )
          .bind(who.id)
          .first<{ id: string }>()
      )?.id ?? null;
  }
  if (!serviceId) serviceId = (await c.env.DB.prepare('SELECT id FROM services WHERE active = 1 AND members_only = 0 AND addon = 0 AND gift_package = 0 ORDER BY sort, name LIMIT 1').first<{ id: string }>())?.id ?? null;
  if (!serviceId) return c.json(null);
  const biz = await getBusiness(c.env);
  const today = localDay(c.env.TIMEZONE, new Date());
  const days = Math.min(biz.maxDaysAhead ?? 30, 21);
  for (let i = 0; i <= days; i++) {
    const day = addDays(today, i);
    const slot = (await availability(c.env, { serviceId, barberId: null, locationId: null, day, access }))[0];
    if (slot) return c.json({ serviceId, barberId: slot.barberId, start: slot.start, membersOnly: !!slot.membersOnly });
  }
  return c.json(null);
});

// Locațiile active (primul pas la programare). Numele și adresa rămân cum sunt scrise în panou (nume proprii).
publicRoutes.get('/locations', async (c) => c.json(await activeLocations(c.env)));

// Fiecare frizer cu locația lui (`locationId`); frizerii dintr-o locație dezactivată nu mai apar.
publicRoutes.get('/barbers', async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT b.*, ${BARBER_SERVICE_COLS}, ${BARBER_ALBUM_COL}
     FROM barbers b LEFT JOIN locations l ON l.id = b.location_id
     WHERE b.active = 1 AND (b.location_id IS NULL OR l.active = 1) ORDER BY b.sort, b.name`,
  ).all<BarberRow>();
  return c.json(await localize(c.env, c.req.query('lang'), r.results.map(barber), ['role', 'bio']));
});

publicRoutes.get('/plans', async (c) => c.json(await localize(c.env, c.req.query('lang'), await getPlans(c.env, false), ['name', 'description'])));

/** Abonamentul personalizat: dacă e pornit, reducerile pe număr de vizite, limitele și serviciile care pot intra (gol = toate). */
publicRoutes.get('/custom-sub', async (c) => {
  const s = await getCustomSubSettings(c.env);
  return c.json({ enabled: s.enabled, discounts: s.discounts, minVisits: s.minVisits, maxVisits: s.maxVisits, periodDays: s.periodDays, serviceIds: s.serviceIds });
});

/** Prețul unei combinații (același calcul ca la plată), ex. `{ items: [{ serviceId, qty }] }`. */
publicRoutes.post('/custom-sub/quote', async (c) => {
  const b = await c.req.json<{ items?: unknown; barberId?: string | null }>().catch(() => ({}) as { items?: unknown; barberId?: string | null });
  const s = await getCustomSubSettings(c.env);
  if (!s.enabled) throw new HttpError(409, 'custom_sub_off');
  const q = await quoteCustom(c.env, b.items, s, b.barberId);
  return c.json({ items: q.lines, visits: q.visits, discount: q.pct, fullPrice: q.fullBani / 100, price: q.priceBani / 100, periodDays: q.periodDays, barberId: q.barberId });
});

// Tombola săptămânii (fără cont): premiile, ultimii câștigători și regulamentul.
publicRoutes.get('/raffle', async (c) => c.json(await publicRaffle(c.env, c.req.query('lang'))));
publicRoutes.get('/raffle/rules', async (c) => {
  const r = await raffleRules(c.env);
  return c.json({ title: r.title, body: r.body });
});

publicRoutes.get('/promos', async (c) => {
  const now = iso(new Date());
  const lang = c.req.query('lang') ?? 'ro';
  const r = await c.env.DB.prepare(
    `SELECT * FROM promos WHERE active = 1
     AND (starts_at IS NULL OR starts_at <= ?) AND (ends_at IS NULL OR ends_at > ?) ORDER BY sort`,
  )
    .bind(now, now)
    .all<PromoRow>();
  // Bannerul „abonament personalizat” apare doar cât funcția e pornită din panou.
  const customOn = r.results.some((p) => p.action_type === 'custom_sub') && (await getCustomSubSettings(c.env)).enabled;
  const list: Array<ReturnType<typeof promo> | ReturnType<typeof seasonPromo>> = r.results.filter((p) => p.action_type !== 'custom_sub' || customOn).map((p) => promo(p, lang));
  // Campania de sezon (Crăciun, Paște...): primul banner, cât ține perioada setată în panou.
  const season = await activeSeason(c.env);
  if (season) list.unshift(seasonPromo(season, lang));
  return c.json(list);
});

/** GET /availability?serviceId=…&barberId=…&locationId=…&day=YYYY-MM-DD&extra=… (fără frizer: orice frizer din locație) */
publicRoutes.get('/availability', async (c) => {
  const { serviceId, barberId, day } = c.req.query();
  const locationId = await activeLocationId(c.env, c.req.query('locationId'));
  if (!serviceId || !isDay(day)) throw new HttpError(400, 'invalid_query');
  const biz = await getBusiness(c.env);
  const today = localDay(c.env.TIMEZONE, new Date());
  // Cu cont: membrii TAF Club văd și orele „doar membri” (marcate); panoul le vede pe toate.
  const who = await optionalSession(c);
  const access = who?.kind === 'admin' ? 'staff' : await accessFor(c.env, who?.id);
  // Panoul poate programa și în zilele trecute (ex. o programare uitată); clienții doar de azi încolo.
  // Pachetul de sezon are zilele lui (ex. de pe 4 ianuarie până expiră voucherul), nu limita obișnuită de zile înainte.
  const pkg = (await c.env.DB.prepare('SELECT gift_package FROM services WHERE id = ?').bind(serviceId).first<{ gift_package: number }>())?.gift_package;
  if ((day < today && who?.kind !== 'admin') || (!pkg && day > addDays(today, biz.maxDaysAhead ?? 30))) return c.json([]);
  // Panoul, la mutarea unei programări: ora ei de acum contează ca liberă (`exclude` = programarea mutată).
  // Clientul, la „Mută programarea”: doar programarea lui (ora ei de acum contează ca liberă).
  let exclude = who?.kind === 'admin' ? c.req.query('exclude') || undefined : undefined;
  if (who?.kind === 'client' && c.req.query('exclude')) {
    const own = await c.env.DB.prepare('SELECT id FROM bookings WHERE id = ? AND client_id = ?').bind(c.req.query('exclude'), who.id).first<{ id: string }>();
    exclude = own?.id;
  }
  // `extra=a,b`: servicii adăugate la aceeași programare (durata lor se adună).
  const extraServiceIds = (c.req.query('extra') ?? '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 8);
  return c.json(await availability(c.env, { serviceId, barberId: barberId || null, locationId, day, access, excludeBookingId: exclude, anyTime: who?.kind === 'admin', extraServiceIds, clientId: who?.kind === 'client' ? who.id : null }));
});

publicRoutes.get('/legal/:doc', async (c) => {
  const doc = c.req.param('doc') as Doc;
  if (!DOCS.includes(doc)) throw new HttpError(404, 'not_found');
  return c.json(await legalDoc(c.env, doc, c.req.query('lang') ?? 'ro'));
});

// --- Login cu cod pe e-mail (principal) sau SMS (alternativă); limitele și trimiterea codului sunt în otp.ts ---

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

publicRoutes.post('/auth/otp', async (c) => {
  type Body = { phone?: string; email?: string; channel?: string; captcha?: string };
  const body = await c.req.json<Body>().catch(() => ({}) as Body);
  // Întâi verificarea „nu sunt robot” (cât e pornită din panou), înainte de orice căutare a contului sau trimitere.
  await requireCaptcha(c, body.captcha);
  const phone = normalizePhone(body.phone);
  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const channel = body.channel === 'sms' || (!body.channel && !rawEmail) ? 'sms' : 'email';
  if (rawEmail && (rawEmail.length > 200 || !EMAIL_RE.test(rawEmail))) throw new HttpError(400, 'invalid_email');
  if (channel === 'email' && !rawEmail) throw new HttpError(400, 'invalid_email');
  const email = rawEmail || null;

  const client = await c.env.DB.prepare('SELECT email, blocked_at FROM clients WHERE phone = ?').bind(phone).first<{ email: string | null; blocked_at: string | null }>();
  // Cont blocat din panou: nu trimitem niciun cod (nici SMS, nici e-mail).
  if (client?.blocked_at) throw new HttpError(403, 'account_blocked');
  // Numărul a fost îmbinat de salon în altă fișă a clientului (Posibile duplicate): intră cu celălalt număr sau cu e-mailul.
  if (!client && (await c.env.DB.prepare('SELECT 1 FROM client_phones WHERE phone = ?').bind(phone).first())) throw new HttpError(409, 'phone_merged');
  if (channel === 'email' && client) {
    // Contul există deja: codul merge doar pe adresa salvată în el, altfel oricine ar putea
    // intra în contul altcuiva scriind numărul lui și propriul e-mail.
    if (!client.email) throw new HttpError(400, 'email_not_on_account');
    if (client.email.toLowerCase() !== email) throw new HttpError(400, 'email_mismatch');
  }
  // Cont nou: o adresă de e-mail ține de un singur cont (altfel se pot face conturi la nesfârșit cu același e-mail, ex. pentru bonusuri).
  if (!client && email && (await emailTaken(c.env, email, phone))) throw new HttpError(400, 'email_in_use');
  const { code } = await issueCode(c, { phone, email, channel, lang: c.req.query('lang') ?? 'ro' });
  return c.json({ ok: true, phone, channel, newAccount: !client, sentTo: channel === 'email' ? email : phone, ...(c.env.DEV_OTP === '1' && { devCode: code }) });
});

publicRoutes.post('/auth/verify', async (c) => {
  const body = await c.req.json<{ phone?: string; code?: string; name?: string; lang?: string; acceptTerms?: boolean; birthDate?: string; email?: string; ref?: string; marketing?: boolean; qr?: string; socialTicket?: string; password?: string; signature?: string; termsVersion?: string; privacyVersion?: string }>();
  // Semnătura de la derularea termenilor și a politicii (aplicațiile vechi nu o trimit; acelor clienți li se cere după intrare).
  const sign = signatureFrom(body);
  await checkSignature(c.env, sign);
  const phone = normalizePhone(body.phone);
  // Parola aleasă la „Creează cont” (opțională aici: conturile din Apple / Google sau din panou nu au una).
  const password = body.password === undefined || body.password === '' ? null : validClientPassword(body.password);
  const row = await checkCode(c.env, phone, body.code);
  let client = await c.env.DB.prepare('SELECT id, name, email FROM clients WHERE phone = ?')
    .bind(phone)
    .first<{ id: string; name: string; email: string | null }>();
  // Cont nou: acordul pentru termeni și confidențialitate e obligatoriu (codul rămâne valabil).
  if (!client && body.acceptTerms !== true) throw new HttpError(400, 'terms_required');
  // Cont nou: cerem un e-mail (vine din cererea codului sau din formular); data nașterii e opțională.
  const birthDate = body.birthDate ? parseBirthDate(body.birthDate) : null;
  const formEmail = typeof body.email === 'string' && EMAIL_RE.test(body.email.trim()) ? body.email.trim().toLowerCase() : null;
  const email = row.email ?? formEmail;
  if (!client && !email) throw new HttpError(400, 'email_required');
  if (!client && email && (await emailTaken(c.env, email, phone))) throw new HttpError(400, 'email_in_use');
  // Codul se folosește o singură dată (două cereri odată cu același cod: doar una intră).
  await useCode(c.env, phone, row);

  const isNew = !client;
  // Ce s-a întâmplat cu codul de recomandare (aplicația îi arată clientului dacă nu s-a aplicat).
  let referral: ReferralResult | null = null;
  if (!client) {
    client = { id: newId('cl'), name: (body.name ?? '').trim().slice(0, 80), email };
    // Ofertele se trimit doar cu bifa separată de la creare (GDPR): fără ea, toate canalele de marketing rămân oprite.
    const mk = body.marketing === true ? 1 : 0;
    await c.env.DB.prepare(
      `INSERT INTO clients (id, phone, name, email, lang, terms_accepted_at, birth_date, marketing_push, marketing_email, marketing_sms, marketing_consent_at, phone_unverified)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        client.id,
        phone,
        client.name,
        email,
        ['ro', 'en', 'fr', 'ar'].includes(body.lang ?? '') ? body.lang : 'ro',
        iso(new Date()),
        birthDate,
        mk,
        mk,
        mk,
        mk ? iso(new Date()) : null,
        row.channel === 'email' ? 1 : 0,
      )
      .run();
    await recordConsent(c.env, c, client.id, { source: 'register', terms: true, marketing: { push: !!mk, email: !!mk, sms: !!mk }, lang: body.lang, sign });
    // Număr dovedit prin SMS: fișa veche a aceluiași număr scris diferit (ex. +4007… adusă din Barberly) se îmbină imediat în cont,
    // ca programările și vizitele de acolo să apară în aplicație de la prima intrare.
    if (row.channel === 'sms') {
      try {
        await autoFixAppAccounts(c.env, phoneTail(phone));
      } catch (e) {
        console.error('app check', e);
      }
    }
    // După îmbinare: cine a mai fost la salon (vizite pe fișa veche) nu primește codul de recomandare.
    referral = await applyReferral(c.env, client.id, body.ref);
  } else {
    // Contul a fost creat cu cod pe e-mail (numărul nu a fost dovedit), iar acum cineva intră cu cod prin SMS pe acel număr:
    // numărul e al lui. Contul trece la el: celelalte sesiuni se închid, iar e-mailul rămâne doar cel scris acum (dacă l-a scris).
    // Parola pusă de cel de dinainte se șterge și ea (altfel ar intra în continuare cu telefonul și parola).
    if (row.channel === 'sms') {
      const taken = await c.env.DB.prepare('UPDATE clients SET phone_unverified = 0, email = ?, password_hash = NULL, password_set_at = NULL WHERE id = ? AND phone_unverified = 1')
        .bind(row.email, client.id)
        .run();
      if (taken.meta.changes) {
        await c.env.DB.prepare(`DELETE FROM sessions WHERE kind = 'client' AND subject_id = ?`).bind(client.id).run();
        client.email = row.email;
      }
    }
    if (!client.name && body.name?.trim()) {
      await c.env.DB.prepare('UPDATE clients SET name = ? WHERE id = ?').bind(body.name.trim().slice(0, 80), client.id).run();
    }
    // Cont fără e-mail (ex. adăugat din panou): îl salvăm pe cel scris la intrare.
    if (!client.email && email) {
      await c.env.DB.prepare('UPDATE clients SET email = ? WHERE id = ?').bind(email, client.id).run();
    }
    if (birthDate) {
      await c.env.DB.prepare('UPDATE clients SET birth_date = coalesce(birth_date, ?) WHERE id = ?').bind(birthDate, client.id).run();
    }
    // Acordul pentru oferte dat acum (bifa de la „Creează cont” pe un număr care avea deja cont): îl păstrăm ca dovadă doar dacă s-a schimbat ceva.
    let mkChanged = false;
    if (body.marketing === true) {
      const r = await c.env.DB.prepare(
        `UPDATE clients SET marketing_push = 1, marketing_email = 1, marketing_sms = 1, marketing_consent_at = ?
         WHERE id = ? AND NOT (marketing_push = 1 AND marketing_email = 1 AND marketing_sms = 1)`,
      )
        .bind(iso(new Date()), client.id)
        .run();
      mkChanged = !!r.meta.changes;
    }
    // Clienții adăugați din panou își dau acordul la prima intrare în aplicație.
    let firstAccept = false;
    if (body.acceptTerms === true) {
      const r = await c.env.DB.prepare('UPDATE clients SET terms_accepted_at = ? WHERE id = ? AND terms_accepted_at IS NULL').bind(iso(new Date()), client.id).run();
      firstAccept = !!r.meta.changes;
    }
    // Client care exista deja în baza de date (adus din panou sau din Barberly) și intră acum prima dată în aplicație, cu un cod:
    // se leagă doar dacă n-a mai fost la salon (recomandarea e pentru clienți noi). Cine folosea deja aplicația e client existent.
    referral = firstAccept ? await applyReferral(c.env, client.id, body.ref) : refGiven(body.ref) ? 'existing_client' : null;
    if (firstAccept || mkChanged || sign) {
      await recordConsent(c.env, c, client.id, {
        source: firstAccept ? 'first_login' : sign ? 'sign' : 'login',
        terms: firstAccept || !!sign,
        marketing: mkChanged ? { push: true, email: true, sms: true } : null,
        lang: body.lang,
        sign,
      });
    }
  }
  // Campaniile QR: codul scanat (îl trimite aplicația) sau o scanare recentă din aceeași rețea.
  try {
    await attributeQr(c.env, client.id, isNew, body.qr, await ipHash(c.env, c));
  } catch (e) {
    console.error('qr', e);
  }
  // Prima logare cu Apple / Google, terminată cu codul pe acest număr: legăm contul extern de client.
  if (body.socialTicket) {
    try {
      await linkTicket(c.env, await readTicket(c.env, body.socialTicket), client.id);
    } catch (e) {
      if (!(e instanceof HttpError)) console.error('social link', e);
    }
  }
  // Parola de la crearea contului: se pune doar dacă contul nu are deja una (codul a dovedit e-mailul sau telefonul).
  if (password) {
    await c.env.DB.prepare('UPDATE clients SET password_hash = ?, password_set_at = ? WHERE id = ? AND password_hash IS NULL')
      .bind(await hashPassword(password), iso(new Date()), client.id)
      .run();
  }
  const token = await createSession(c.env.DB, 'client', client.id);
  return c.json({ token, clientId: client.id, ...(referral && { referral }) });
});

// Logare cu Apple sau Google. Contul extern deja legat intră direct; altfel aplicația cere numărul de telefon.
publicRoutes.post('/auth/social', async (c) => {
  const body = await c.req.json<{ provider?: string; idToken?: string; nonce?: string; name?: string }>().catch(() => ({}) as { provider?: string });
  const provider = body.provider === 'apple' || body.provider === 'google' ? (body.provider as Provider) : null;
  if (!provider) throw new HttpError(400, 'invalid_body');
  const id = await verifyIdToken(c.env, provider, (body as { idToken?: string }).idToken ?? '', (body as { nonce?: string }).nonce);
  return c.json(await socialSignIn(c.env, id, String((body as { name?: string }).name ?? '').trim()));
});

// Prima logare cu Apple / Google: completarea contului cu telefonul (și data nașterii, acordurile).
// E-mailul confirmat de Apple / Google ține loc de cod. Numărul nu e dovedit încă (ca la contul făcut cu cod pe e-mail):
// prima intrare cu cod prin SMS pe acel număr îl confirmă.
publicRoutes.post('/auth/social/complete', async (c) => {
  const body = await c.req.json<{ ticket?: string; phone?: string; name?: string; lang?: string; acceptTerms?: boolean; birthDate?: string; ref?: string; marketing?: boolean; qr?: string; signature?: string; termsVersion?: string; privacyVersion?: string }>();
  const sign = signatureFrom(body);
  await checkSignature(c.env, sign);
  const t = await readTicket(c.env, body.ticket);
  const phone = normalizePhone(body.phone);
  const existing = await c.env.DB.prepare('SELECT id, email FROM clients WHERE phone = ? AND deleted_at IS NULL').bind(phone).first<{ id: string; email: string | null }>();
  let clientId: string;
  let isNew = false;
  let referral: ReferralResult | null = null;
  if (existing) {
    // Numărul are deja cont: îl legăm doar dacă e același e-mail confirmat; altfel trebuie codul pe acest număr.
    if (!(t.email_verified && t.email && existing.email?.toLowerCase() === t.email)) throw new HttpError(409, 'phone_has_account');
    clientId = existing.id;
    // Client adăugat din panou care intră prima dată, cu Apple / Google: acordul îl dă acum.
    if (body.acceptTerms === true) {
      const r = await c.env.DB.prepare('UPDATE clients SET terms_accepted_at = ? WHERE id = ? AND terms_accepted_at IS NULL').bind(iso(new Date()), clientId).run();
      // Prima intrare în aplicație a unui client care exista deja: recomandarea se leagă doar dacă n-a mai fost la salon.
      referral = r.meta.changes ? await applyReferral(c.env, clientId, body.ref) : refGiven(body.ref) ? 'existing_client' : null;
      if (r.meta.changes || sign) await recordConsent(c.env, c, clientId, { source: r.meta.changes ? 'first_login' : 'sign', terms: true, marketing: null, lang: body.lang, sign });
    } else if (sign) {
      await recordConsent(c.env, c, clientId, { source: 'sign', terms: true, marketing: null, lang: body.lang, sign });
    }
  } else {
    if (!t.email_verified || !t.email) throw new HttpError(400, 'code_required');
    if (body.acceptTerms !== true) throw new HttpError(400, 'terms_required');
    const birthDate = body.birthDate ? parseBirthDate(body.birthDate) : null;
    if (await emailTaken(c.env, t.email, phone)) throw new HttpError(400, 'email_in_use');
    clientId = newId('cl');
    isNew = true;
    const mk = body.marketing === true ? 1 : 0;
    await c.env.DB.prepare(
      `INSERT INTO clients (id, phone, name, email, lang, terms_accepted_at, birth_date, marketing_push, marketing_email, marketing_sms, marketing_consent_at, phone_unverified)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    )
      .bind(
        clientId,
        phone,
        (body.name ?? '').trim().slice(0, 80) || t.name,
        t.email,
        ['ro', 'en', 'fr', 'ar'].includes(body.lang ?? '') ? body.lang : 'ro',
        iso(new Date()),
        birthDate,
        mk,
        mk,
        mk,
        mk ? iso(new Date()) : null,
      )
      .run();
    await recordConsent(c.env, c, clientId, { source: 'social', terms: true, marketing: { push: !!mk, email: !!mk, sms: !!mk }, lang: body.lang, sign });
    referral = await applyReferral(c.env, clientId, body.ref);
  }
  await linkTicket(c.env, t, clientId);
  try {
    await attributeQr(c.env, clientId, isNew, body.qr, await ipHash(c.env, c));
  } catch (e) {
    console.error('qr', e);
  }
  const token = await createSession(c.env.DB, 'client', clientId);
  return c.json({ token, clientId, ...(referral && { referral }) });
});

// --- Intrarea cu e-mail (sau telefon) și parolă; „Am uitat parola” cu cod pe e-mail ---

// Răspuns precis (cererea lui florin, 5 dec 2026): cont inexistent, cont fără parolă, parolă greșită (cu încercările rămase)
// sau intrare blocată (cu minutele rămase). „Am uitat parola” și intrarea cu cod spun oricum dacă un e-mail / telefon are cont;
// ghicirea în masă e oprită de blocarea pe IP (20 de greșeli) și pe cont (5 greșeli).
publicRoutes.post('/auth/password/login', async (c) => {
  const body = await c.req.json<{ identifier?: string; password?: string }>().catch(() => ({}) as { identifier?: string; password?: string });
  const id = parseIdentifier(body.identifier);
  if (!id) throw new HttpError(400, 'invalid_identifier');
  const password = typeof body.password === 'string' ? body.password : '';
  if (!password) throw new HttpError(400, 'password_required');
  const accounts = await findAccounts(c.env, id);
  const keys = await loginKeys(c, id, accounts.map((a) => a.id));
  await throwIfLocked(c.env, keys);
  if (!accounts.length) {
    await recordFailure(c.env, keys);
    throw new HttpError(404, id.kind === 'email' ? 'no_account_email' : 'no_account_phone');
  }
  // Contul există, dar n-a pus niciodată o parolă (a intrat doar cu cod, Apple / Google sau a fost adus din panou).
  const withPassword = accounts.filter((a) => a.password_hash);
  if (!withPassword.length) throw new HttpError(400, 'no_password');
  let found: (typeof accounts)[number] | null = null;
  if (password.length <= 200) {
    for (const a of withPassword) {
      if (await verifyPassword(password, a.password_hash!)) {
        found = a;
        break;
      }
    }
  }
  if (!found) return failWrongPassword(c.env, keys);
  const match = found;
  await clearFailures(c.env, [keys.ident, `acct:${match.id}`].filter((x): x is string => !!x));
  const token = await createSession(c.env.DB, 'client', match.id);
  return c.json({ token, clientId: match.id });
});

// Mesajele pentru cont au prioritate (regula lui florin, 25 nov 2026): codul de recuperare pleacă pe TOATE căile contului
// (SMS pe telefon și e-mail, dacă le are), indiferent de mesajele automate oprite sau de „Cod prin SMS” din panou.
// Primul pleacă pe ce a scris clientul. Clientul află unde a plecat codul (mascat), ori că nu există cont cu acele date
// (verificarea anti-robot oprește încercările în masă, iar intrarea cu cod spune oricum dacă un număr are cont).
const maskEmail = (e: string) => {
  const [u, d] = e.split('@');
  return `${u.slice(0, Math.min(2, u.length))}***@${d}`;
};
const maskPhone = (p: string) => `${p.slice(0, p.length - 9)}${p.slice(-9, -7)}*****${p.slice(-2)}`;

publicRoutes.post('/auth/password/forgot', async (c) => {
  const body = await c.req.json<{ identifier?: string; captcha?: string }>().catch(() => ({}) as { identifier?: string; captcha?: string });
  const id = parseIdentifier(body.identifier);
  if (!id) throw new HttpError(400, 'invalid_identifier');
  await requireCaptcha(c, body.captcha);
  const [acct] = await findAccounts(c.env, id);
  if (!acct) throw new HttpError(404, id.kind === 'email' ? 'no_account_email' : 'no_account_phone');
  const blocked = await c.env.DB.prepare('SELECT blocked_at FROM clients WHERE id = ?').bind(acct.id).first<{ blocked_at: string | null }>();
  if (blocked?.blocked_at) throw new HttpError(403, 'account_blocked');
  const lang = c.req.query('lang') ?? 'ro';
  const first: 'email' | 'sms' = id.kind === 'phone' || !acct.email ? 'sms' : 'email';
  const opts = { phone: acct.phone, email: acct.email, lang, purpose: 'reset' as const, both: true, smsEvenIfOff: true };
  let r: Awaited<ReturnType<typeof issueCode>>;
  try {
    r = await issueCode(c, { ...opts, channel: first });
  } catch (e) {
    // Număr din afara listei de țări pentru SMS: direct pe e-mail, dacă are.
    if (!(e instanceof HttpError) || first !== 'sms' || !acct.email || e.code !== 'country_not_supported') throw e;
    r = await issueCode(c, { ...opts, channel: 'email' });
  }
  if (!r.sent) throw new HttpError(400, 'code_not_sent');
  const mask = (ch: 'email' | 'sms') => (ch === 'email' ? maskEmail(acct.email!) : maskPhone(acct.phone));
  const sentTo = r.channels.map(mask).join(' + ');
  return c.json({ ok: true, channel: r.channels.length > 1 ? 'both' : r.channel, sentTo, ...(c.env.DEV_OTP === '1' && { devCode: r.code }) });
});

// Codul + parola nouă: parola se pune, toate celelalte sesiuni se închid, iar clientul intră în cont.
publicRoutes.post('/auth/password/reset', async (c) => {
  const body = await c.req.json<{ identifier?: string; code?: string; password?: string; acceptTerms?: boolean; lang?: string }>();
  const password = validClientPassword(body.password);
  const id = parseIdentifier(body.identifier);
  if (!id) throw new HttpError(400, 'invalid_identifier');
  const [acct] = await findAccounts(c.env, id);
  if (!acct) throw new HttpError(404, id.kind === 'email' ? 'no_account_email' : 'no_account_phone');
  const row = await checkCode(c.env, acct.phone, body.code);
  await useCode(c.env, acct.phone, row);
  // Cod prin SMS pe un cont făcut cu cod pe e-mail (numărul nedovedit): ca la intrarea cu cod, contul trece la cel cu telefonul.
  const takeover = row.channel === 'sms' && !!acct.phone_unverified;
  const now = iso(new Date());
  await c.env.DB.batch([
    takeover
      ? c.env.DB.prepare('UPDATE clients SET password_hash = ?, password_set_at = ?, phone_unverified = 0, email = ? WHERE id = ?').bind(await hashPassword(password), now, row.email, acct.id)
      : c.env.DB.prepare('UPDATE clients SET password_hash = ?, password_set_at = ? WHERE id = ?').bind(await hashPassword(password), now, acct.id),
    c.env.DB.prepare(`DELETE FROM sessions WHERE kind = 'client' AND subject_id = ?`).bind(acct.id),
  ]);
  const keys = await loginKeys(c, id, [acct.id]);
  await clearFailures(c.env, [keys.ident, ...keys.accounts].filter((x): x is string => !!x));
  // Client adăugat din panou care intră prima dată: acordul e cel din textul de pe ecranul de intrare.
  if (body.acceptTerms === true && !acct.terms_accepted_at) {
    const r = await c.env.DB.prepare('UPDATE clients SET terms_accepted_at = ? WHERE id = ? AND terms_accepted_at IS NULL').bind(now, acct.id).run();
    if (r.meta.changes) await recordConsent(c.env, c, acct.id, { source: 'first_login', terms: true, marketing: null, lang: body.lang });
  }
  const token = await createSession(c.env.DB, 'client', acct.id);
  return c.json({ token, clientId: acct.id });
});

publicRoutes.post('/auth/logout', async (c) => {
  const t = tokenFrom(c);
  if (t) await deleteSession(c.env.DB, t);
  return c.json({ ok: true });
});
