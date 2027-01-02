import { Hono, type Context, type Next } from 'hono';
import { getGooglePlace, syncGoogleRating } from '../googleReviews';
import { notesRoutes } from '../notes';
import { socialAdmin } from '../social';
import { qrAdmin } from '../qr';
import { storesAdmin } from '../stores';
import { websiteAdmin } from '../website';
import { barberlyAdmin } from '../barberly';
import { barberlyPushAdmin } from '../barberlyPush';
import { announceAdmin } from '../announce';
import { captchaAdmin, requireCaptcha } from '../captcha';
import { checkCode, issueCode, useCode } from '../otp';
import { clearFailures, failWrongPassword, loginKeys, recordFailure, throwIfLocked } from '../clientPassword';
import { barberHours, bookingsBrief, dayConflicts, hoursConflicts, overlapping } from '../scheduleConflicts';
import { cleanIntervals, dayOverrides, formatIntervals, hoursOnDay } from '../dayHours';
import {
  createSession,
  deleteSession,
  hashPassword,
  newId,
  normalizePhone,
  requireAdmin,
  sha256,
  timingSafeEqual,
  tokenFrom,
  verifyPassword,
} from '../auth';
import { acceptRequest, BOOKING_SELECT, cancelBooking, cancelPayRequest, createBooking, editBooking, getBooking, HOLDS_SLOT, logBookingEvent, pendingRequests, recentLate, refuseRequest, sendPayRequest, type BookingEdit } from '../bookings';
import { getPaymentAlert, savePaymentAlert } from '../paymentAlert';
import { clientCredit, refundCredit, listPayments, markRefunded, onlinePaymentsOn, paymentsStatus, publicBase, creditOrFlag, retryRefund } from '../payments';
import {
  barber,
  booking,
  client,
  getBusiness,
  promo,
  service,
  getSetting,
  setSetting,
  tryLock,
  unlock,
  type BarberRow,
  type BookingRow,
  type ClientRow,
  type PromoRow,
  type ServiceRow,
  BARBER_SERVICE_COLS,
} from '../db';
import { HttpError, PERMS, isRole, parsePerms, type AppEnv, type Env, type Perm, type Role } from '../env';
import { runCampaign } from '../campaigns';
import { audiencePreview, cleanFilter } from '../campaignAudience';

type CampaignTemplate = { name: string; title: string; body: string };
import { addDays, iso, isBirthdayOn, isDay, localDay, localToUtc } from '../time';
import { clientsCells, clientsCsv, deleteClient } from '../gdpr';
import { clientStats, filterClients, SEGMENTS, SORTS, type Segment, type Sort } from '../clientList';
import { DOCS, getLegal, legalBase, legalDoc, saveLegal } from '../legal';
import { getOrder, getOrders, notifyOrder, product, setOrderStatus, type OrderStatus, type ProductRow } from '../shop';
import { sendTemplate } from '../sendTemplate';
import { listTemplates, saveTemplate, TEMPLATE_EVENTS, WILDCARDS, type TplEvent, type TplField } from '../templates';
import { addPhoto, deleteMediaUrl, deletePhoto, getIdentity, mediaUrl, parseBirthDate, saveMedia, sniffImage } from '../identity';
import { getBonuses, getReferralSettings, giveBonus, parseReward, refreshReferralBonuses, saveReferralSettings, type Reward } from '../referrals';
import {
  activateSubscription,
  completeBooking,
  getPlans,
  getSubscriptions,
  planValues,
  subscription,
  undoCompletion,
  usableSubscription,
  isClubMember,
  type PlanInput,
  RENEWAL_COLS,
  RENEWAL_JOIN,
} from '../subscriptions';
import { getSeasonCampaign, saveSeasonCampaign, type SeasonCampaign } from '../seasonCampaign';
import { getHolidayDecor, saveHolidayDecor, type HolidayDecor } from '../holidayDecor';
import { cancelDraw, drawWinner, raffleRules, raffleWeek, saveRaffleSettings, type RaffleSettings } from '../raffle';
import { customRefundBani, usedByService, ensureCustomPlan, getCustomSubSettings, quoteCustom, saveCustomSubSettings, type CustomSubSettings } from '../customSubs';
import { setRenewal, stopPlanRenewals, stopRecurringFor } from '../recurring';
import { cancelSeriesFrom, repeatBooking } from '../bookingSeries';
import { getBirthdaySettings, saveBirthdaySettings } from '../birthday';
import { getSocialPromoSettings, promoTitle, saveSocialPromoSettings, socialLinks, socialPromoStats } from '../socialPromo';
import { buildDashboard, buildReport, REPORTS, reportCells, type ReportKind } from '../reports';
import { localizeReport, reportText } from '../reportsI18n';
import { xlsx } from '../xlsx';
import { adjustMove, cancelNir, createNir, getNir, listNir, stockOut, type NirInput } from '../stock';
import { generatePromos, giftBase, listPromos, quotePromo, setPromoActive } from '../giftPromo';
import { activateGiftCard, createGiftCard, freeSlotsSoon, getAutomations, giftCard, saveAutomations, switchMessage, type GiftCardRow } from '../growth';
import { sendPush, sendSms } from '../notify';
import { autoTranslate } from '../translate';
import { addExtra, removeExtra } from '../bookingExtras';
import { blockClient, cleanupDelete, cleanupMatches, unblockClient } from '../clientCleanup';
import { ensureTranslated, langOf, localize, localizeBookings, lookup, lookupAll, saveTranslations, TR_LANGS, withTranslations, type ManualTr, type TrLang } from '../contentI18n';
import { translateAll } from '../translateAll';
import { listConsents } from '../consents';
import { advisorStats, BUNDLED_STYLES, getAdvisor, getStylePhotos, setAdvisor, setStylePhotos, styleVersion } from '../advisor';
import { HAIRSTYLES, HOME_STYLES, hairstyle } from '../hairstyles';
import { aiOf } from '../translate';
import { allLocations, checkLocationId, createLocation, defaultLocationId, updateLocation } from '../locations';
import { adminWaitlist, checkWaitlist, removeWaitlist } from '../waitlist';
import { blockOccurrences, createBlock, deleteBlock, listBlocks, removeBlockPart, type BlockInput } from '../blocks';
import { getAppearance, isImageUrl, MEDIA_MAX, MEDIA_TYPES, saveAppearance } from '../appearance';
import { addAlbumPhoto, BARBER_ALBUM_COL, deleteAlbumPhoto, getAlbum } from '../barberAlbum';
import { cancelDebt, clientDebts, settleDebts } from '../debts';
import { WALKIN_ID } from '../walkin';
import { appAccountsCheck, autoFixAppAccounts, lookupClient } from '../appAccountsCheck';
import { clientIdByPhone, duplicateSummary, findClientForPhone, markNotDuplicates, mergeClients, pickKeep, profiles as mergeProfiles, scanDuplicates } from '../clientMerge';

/** Iconițele pe care le poate avea un banner (nume din Ionicons; aplicația folosește varianta cu contur). */
const PROMO_ICONS: string[] = ['pricetag', 'flame', 'school', 'bag-handle', 'cut', 'sparkles', 'star', 'diamond', 'gift', 'water', 'hourglass', 'trophy', 'people', 'ribbon', 'flash', 'heart'];

export const adminRoutes = new Hono<AppEnv>();

// --- Autentificare ---

/** Primul cont de admin. Merge o singură dată și cere ADMIN_SETUP_KEY (secret în Cloudflare). */
adminRoutes.post('/setup', async (c) => {
  const b = await c.req.json<{ setupKey?: string; email?: string; password?: string; name?: string }>();
  if (!c.env.ADMIN_SETUP_KEY || !timingSafeEqual(String(b.setupKey ?? ''), c.env.ADMIN_SETUP_KEY))
    throw new HttpError(403, 'forbidden');
  const n = await c.env.DB.prepare('SELECT count(*) AS n FROM admins').first<{ n: number }>();
  if ((n?.n ?? 0) > 0) throw new HttpError(409, 'already_set_up');
  const email = validEmail(b.email);
  validPassword(b.password);
  const id = newId('ad');
  await c.env.DB.prepare(`INSERT INTO admins (id, email, name, password_hash, role) VALUES (?, ?, ?, ?, 'org_admin')`)
    .bind(id, email, (b.name ?? '').slice(0, 80), await hashPassword(b.password!))
    .run();
  return c.json({ token: await createSession(c.env.DB, 'admin', id) }, 201);
});

adminRoutes.post('/login', async (c) => {
  const b = await c.req.json<{ email?: string; password?: string }>();
  const email = String(b.email ?? '').trim().toLowerCase().slice(0, 200);
  const password = String(b.password ?? '').slice(0, 200);
  const a = await c.env.DB.prepare('SELECT id, password_hash FROM admins WHERE email = ?')
    .bind(email)
    .first<{ id: string; password_hash: string }>();
  // Ca la clienți: 5 parole greșite în 15 minute pe cont (sau pe adresa scrisă) și 20 pe IP blochează intrarea 15 minute.
  // Cheile echipei au prefix propriu, ca blocarea unui cont de client să nu le atingă (și invers).
  const keys = await loginKeys(c, email ? { kind: 'email', value: `staff:${email}` } : null, a ? [`staff:${a.id}`] : []);
  await throwIfLocked(c.env, keys);
  // Mesaj precis (cererea lui florin, 5 dec 2026): nu există cont cu acest e-mail, sau parola e greșită (cu încercările rămase).
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'invalid_email');
  if (!password) throw new HttpError(400, 'password_required');
  if (!a) {
    await recordFailure(c.env, keys);
    throw new HttpError(404, 'no_staff_account');
  }
  if (!(await verifyPassword(password, a.password_hash))) await failWrongPassword(c.env, keys);
  await clearFailures(c.env, [keys.ident, ...keys.accounts].filter((x): x is string => !!x));
  return c.json({ token: await createSession(c.env.DB, 'admin', a.id) });
});

// --- „Am uitat parola” pentru echipă (panou și aplicația echipei) ---
// Codul pleacă pe e-mailul contului din panou. Codul stă în aceeași tabelă ca la clienți, sub cheia `staff:<id cont>`,
// deci are aceleași limite (45 de secunde între coduri, 10 pe zi, 8 greșeli pe oră, pe IP). Bifa „nu sunt robot” se cere
// ca la clienți, cât e pornită din panou.
const staffCodeKey = (adminId: string) => `staff:${adminId}`;

// Răspuns precis: fără cont cu acest e-mail, ori codul n-a putut pleca (cu motivul). Bifa „nu sunt robot” oprește încercările în masă.
adminRoutes.post('/password/forgot', async (c) => {
  const b = await c.req.json<{ email?: string; captcha?: string }>().catch(() => ({}) as { email?: string; captcha?: string });
  const email = String(b.email ?? '').trim().toLowerCase().slice(0, 200);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'invalid_email');
  await requireCaptcha(c, b.captcha);
  const a = await c.env.DB.prepare('SELECT id, email FROM admins WHERE email = ?').bind(email).first<{ id: string; email: string }>();
  if (!a) throw new HttpError(404, 'no_staff_account');
  const r = await issueCode(c, { phone: staffCodeKey(a.id), email: a.email, channel: 'email', lang: c.req.query('lang') ?? 'ro', purpose: 'reset' });
  if (!r.sent) throw new HttpError(400, 'code_not_sent');
  return c.json({ ok: true, ...(c.env.DEV_OTP === '1' && { devCode: r.code }) });
});

// Codul + parola nouă: parola se schimbă, contul iese de pe toate dispozitivele și intră direct aici.
adminRoutes.post('/password/reset', async (c) => {
  const b = await c.req.json<{ email?: string; code?: string; password?: string }>().catch(() => ({}) as { email?: string; code?: string; password?: string });
  const email = String(b.email ?? '').trim().toLowerCase().slice(0, 200);
  validPassword(b.password);
  const a = email ? await c.env.DB.prepare('SELECT id FROM admins WHERE email = ?').bind(email).first<{ id: string }>() : null;
  if (!a) throw new HttpError(404, 'no_staff_account');
  const row = await checkCode(c.env, staffCodeKey(a.id), b.code);
  await useCode(c.env, staffCodeKey(a.id), row);
  await c.env.DB.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').bind(await hashPassword(b.password!), a.id).run();
  await logoutAdmin(c.env.DB, a.id, null);
  const keys = await loginKeys(c, { kind: 'email', value: `staff:${email}` }, [`staff:${a.id}`]);
  await clearFailures(c.env, [keys.ident, ...keys.accounts].filter((x): x is string => !!x));
  return c.json({ token: await createSession(c.env.DB, 'admin', a.id) });
});

adminRoutes.use('*', requireAdmin);

// Fără dreptul „contacts”, telefonul și e-mailul clienților nu pleacă de pe server: le scoatem din
// toate răspunsurile cu date de clienți (programări, fișe, comenzi, abonamente, recomandări, zile de naștere).
const CLIENT_DATA = /^\/v1\/admin\/(bookings|clients|referrals|subscriptions|birthdays|orders|waitlist|gift-cards)(\/|$)/;
const CONTACT_KEYS = new Set(['phone', 'email', 'clientPhone', 'clientEmail', 'recipientPhone']);
function stripContacts(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripContacts);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !CONTACT_KEYS.has(k)).map(([k, x]) => [k, stripContacts(x)]));
  return v;
}
adminRoutes.use('*', async (c, next) => {
  await next();
  if (c.get('admin').perms.contacts || !CLIENT_DATA.test(c.req.path)) return;
  if (!(c.res.headers.get('Content-Type') ?? '').includes('application/json')) return;
  const body = stripContacts(await c.res.json());
  const headers = new Headers(c.res.headers);
  headers.delete('Content-Length');
  c.res = new Response(JSON.stringify(body), { status: c.res.status, headers });
});

// Notițe pentru echipă (sarcini, scripturi de filmat).
adminRoutes.route('/', notesRoutes);
adminRoutes.route('/', socialAdmin);
adminRoutes.route('/', qrAdmin);
adminRoutes.route('/', storesAdmin);
adminRoutes.route('/', websiteAdmin);
// Copierea programărilor din Barberly (scriptul din Gmail, jurnalul).
adminRoutes.route('/', barberlyAdmin);
adminRoutes.route('/', barberlyPushAdmin);
adminRoutes.route('/', announceAdmin);
// Protecția anti-robot la cererea codurilor (cheile Turnstile).
adminRoutes.route('/', captchaAdmin);

adminRoutes.post('/logout', async (c) => {
  const t = tokenFrom(c);
  if (t) await deleteSession(c.env.DB, t);
  return c.json({ ok: true });
});

adminRoutes.get('/me', async (c) => {
  const a = await c.env.DB.prepare('SELECT a.id, a.email, a.name, a.barber_id, a.notify_bookings, a.notify_tasks, b.photo_url, b.bio, b.nickname, b.role AS rank FROM admins a LEFT JOIN barbers b ON b.id = a.barber_id WHERE a.id = ?')
    .bind(c.get('admin').adminId)
    .first<{ id: string; email: string; name: string; barber_id: string | null; notify_bookings: number; notify_tasks: number; photo_url: string | null; bio: string | null; nickname: string | null; rank: string | null }>();
  const s = c.get('admin');
  // `onlinePayments`: plata cu cardul din aplicație e pornită (altfel acțiunea „Cere plata în aplicație” nu apare).
  return c.json({ id: a!.id, email: a!.email, name: a!.name, barberId: a!.barber_id, barberPhotoUrl: a!.photo_url ?? null, barberProfile: a!.barber_id ? { bio: a!.bio ?? '', nickname: a!.nickname ?? '', rank: a!.rank ?? '' } : null, role: s.role, owner: s.owner, permissions: s.perms, locationId: s.locationId, notifyBookings: !!a!.notify_bookings, notifyTasks: !!a!.notify_tasks, onlinePayments: onlinePaymentsOn(c.env) });
});

// Telefonul din aplicația echipei primește anunțurile despre programări (programare nouă, anulare, mutare).
adminRoutes.post('/me/push', async (c) => {
  const b = await c.req.json<{ token?: unknown; platform?: unknown }>();
  const token = String(b.token ?? '');
  if (!/^Expo(nent)?PushToken\[[^\]]{1,200}\]$/.test(token)) throw new HttpError(400, 'invalid_token');
  await c.env.DB.prepare(
    `INSERT INTO staff_push_tokens (token, admin_id, platform, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET admin_id = excluded.admin_id, platform = excluded.platform, updated_at = excluded.updated_at`,
  )
    .bind(token, c.get('admin').adminId, String(b.platform ?? '').slice(0, 20), iso(new Date()))
    .run();
  return c.json({ ok: true });
});

adminRoutes.delete('/me/push', async (c) => {
  const b = await c.req.json<{ token?: unknown }>().catch(() => ({ token: undefined }));
  if (b.token) await c.env.DB.prepare('DELETE FROM staff_push_tokens WHERE token = ? AND admin_id = ?').bind(String(b.token), c.get('admin').adminId).run();
  return c.json({ ok: true });
});

// Pornește sau oprește anunțurile despre programări și amintirile cu taskuri pentru contul ăsta.
adminRoutes.patch('/me/notify', async (c) => {
  const b = await c.req.json<{ bookings?: unknown; tasks?: unknown }>();
  if (typeof b.bookings !== 'boolean' && typeof b.tasks !== 'boolean') throw new HttpError(400, 'invalid_body');
  const id = c.get('admin').adminId;
  if (typeof b.bookings === 'boolean') await c.env.DB.prepare('UPDATE admins SET notify_bookings = ? WHERE id = ?').bind(b.bookings ? 1 : 0, id).run();
  // Amintirile cu taskuri la începutul și la sfârșitul programului.
  if (typeof b.tasks === 'boolean') await c.env.DB.prepare('UPDATE admins SET notify_tasks = ? WHERE id = ?').bind(b.tasks ? 1 : 0, id).run();
  const a = await c.env.DB.prepare('SELECT notify_bookings, notify_tasks FROM admins WHERE id = ?').bind(id).first<{ notify_bookings: number; notify_tasks: number }>();
  return c.json({ ok: true, notifyBookings: !!a?.notify_bookings, notifyTasks: !!a?.notify_tasks });
});

// Frizerul își schimbă singur poza de profil (corpul cererii = poza). Doar pe a lui; patronul o poate schimba din fișa frizerului.
adminRoutes.post('/me/photo', async (c) => {
  const barberId = c.get('admin').barberId;
  if (!barberId) throw new HttpError(403, 'no_barber');
  const buf = await c.req.arrayBuffer();
  // Tipul după conținut: aplicația de pe Android trimite uneori alt tip în antet.
  const mime = sniffImage(buf) ?? (c.req.header('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
  if (!MEDIA_TYPES[mime]) throw new HttpError(400, 'unsupported_image');
  if (!buf.byteLength) throw new HttpError(400, 'empty_file');
  if (buf.byteLength > MEDIA_MAX) throw new HttpError(400, 'image_too_large');
  const id = newId('m');
  const url = `/v1/media/${id}`;
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO media (id, mime, data, size, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, mime, buf, buf.byteLength, iso(new Date())),
    c.env.DB.prepare('UPDATE barbers SET photo_url = ? WHERE id = ?').bind(url, barberId),
  ]);
  return c.json({ photoUrl: url });
});

// Frizerul își scrie singur descrierea și porecla (rangul îl alege patronul).
adminRoutes.patch('/me/profile', async (c) => {
  const barberId = c.get('admin').barberId;
  if (!barberId) throw new HttpError(403, 'no_barber');
  const b = await c.req.json<{ bio?: unknown; nickname?: unknown }>();
  const v: Record<string, unknown> = {};
  if (b.bio !== undefined) v.bio = String(b.bio ?? '').slice(0, 1000);
  if (b.nickname !== undefined) v.nickname = String(b.nickname ?? '').trim().slice(0, 40);
  if (Object.keys(v).length) await update(c.env.DB, 'barbers', barberId, v);
  return c.json({ ok: true });
});

// Albumul de lucrări al frizerului legat de cont: pozele cu tunsorile făcute (le văd clienții la profilul lui).
adminRoutes.get('/me/album', async (c) => {
  const barberId = c.get('admin').barberId;
  if (!barberId) throw new HttpError(403, 'no_barber');
  return c.json(await getAlbum(c.env, barberId));
});
adminRoutes.post('/me/album', async (c) => {
  const a = c.get('admin');
  if (!a.barberId) throw new HttpError(403, 'no_barber');
  return c.json(await addAlbumPhoto(c.env, a.barberId, await c.req.arrayBuffer(), a.adminId), 201);
});
adminRoutes.delete('/me/album/:photoId', async (c) => {
  const barberId = c.get('admin').barberId;
  if (!barberId) throw new HttpError(403, 'no_barber');
  await deleteAlbumPhoto(c.env, c.req.param('photoId')!, barberId);
  return c.json({ ok: true });
});

adminRoutes.delete('/me/photo', async (c) => {
  const barberId = c.get('admin').barberId;
  if (!barberId) throw new HttpError(403, 'no_barber');
  await c.env.DB.prepare('UPDATE barbers SET photo_url = NULL WHERE id = ?').bind(barberId).run();
  return c.json({ ok: true });
});

/** Catalogul, campaniile și setările sunt doar pentru proprietar. */
async function ownerOnly(c: Context<AppEnv>, next: Next) {
  if (!c.get('admin').owner) throw new HttpError(403, 'owner_only');
  await next();
}

/** Cum s-a încasat la salon: numerar (implicit), card la POS sau transfer. */
const payMethodOf = (m: unknown) => (m === 'card' || m === 'transfer' ? m : 'cash');

function need(c: Context<AppEnv>, perm: Perm) {
  if (!c.get('admin').perms[perm]) throw new HttpError(403, 'no_permission');
}

/** Fără dreptul „bookings_all”, contul lucrează doar pe programările frizerului lui (sau pe niciuna, dacă nu e legat de un frizer). */
function ownBarber(c: Context<AppEnv>): string | null {
  const a = c.get('admin');
  return a.perms.bookings_all ? null : (a.barberId ?? '__niciunul__');
}

/** Administratorul de locație repartizat pe o unitate lucrează doar cu ea (null = toate locațiile). */
function ownLocation(c: Context<AppEnv>): string | null {
  return c.get('admin').locationId;
}

/** Administratorul de locație lucrează doar cu frizerii locației lui. */
async function barberInLocation(c: Context<AppEnv>, barberId: string) {
  const loc = ownLocation(c);
  if (!loc) return;
  const br = await c.env.DB.prepare('SELECT location_id FROM barbers WHERE id = ?').bind(barberId).first<{ location_id: string | null }>();
  if (!br || br.location_id !== loc) throw new HttpError(403, 'forbidden');
}

function cleanPerms(raw: unknown): Record<string, boolean> {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return Object.fromEntries(PERMS.filter((p) => typeof o[p] === 'boolean').map((p) => [p, o[p] as boolean]));
}

// --- Echipa (conturi admin) ---

adminRoutes.get('/admins', ownerOnly, async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT a.*,
       (SELECT count(*) FROM sessions s WHERE s.kind = 'admin' AND s.subject_id = a.id AND s.expires_at > ?) AS sessions
     FROM admins a ORDER BY a.email`,
  )
    .bind(iso(new Date()))
    .all();
  return c.json(
    r.results.map((a: any) => {
      const role: Role = isRole(a.role) ? a.role : 'barber';
      // `sessions` = pe câte dispozitive e conectat acum (panou sau aplicație).
      return { id: a.id, email: a.email, name: a.name, barberId: a.barber_id, role, locationId: a.location_id ?? null, permissions: parsePerms(a.permissions, role), sessions: a.sessions };
    }),
  );
});

adminRoutes.post('/admins', ownerOnly, async (c) => {
  const b = await c.req.json<{ email?: string; password?: string; name?: string; barberId?: string | null; role?: string; permissions?: unknown }>();
  const email = validEmail(b.email);
  validPassword(b.password);
  // Fără rol trimis: cont legat de un frizer = frizer, altfel administrator de organizație (ca înainte).
  const role: Role = b.role === undefined ? (b.barberId ? 'barber' : 'org_admin') : isRole(b.role) ? b.role : (() => { throw new HttpError(400, 'invalid_role'); })();
  const id = newId('ad');
  await c.env.DB.prepare('INSERT INTO admins (id, email, name, password_hash, barber_id, role, permissions) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, email, (b.name ?? '').slice(0, 80), await hashPassword(b.password!), b.barberId || null, role, JSON.stringify(cleanPerms(b.permissions)))
    .run()
    .catch(() => {
      throw new HttpError(409, 'email_taken');
    });
  return c.json({ id }, 201);
});

adminRoutes.patch('/admins/:id', ownerOnly, async (c) => {
  const id = c.req.param('id')!;
  const b = await c.req.json<{ name?: string; email?: string; barberId?: string | null; role?: string; permissions?: unknown; password?: string; locationId?: string | null }>();
  if (b.role !== undefined && !isRole(b.role)) throw new HttpError(400, 'invalid_role');
  const cur = await c.env.DB.prepare('SELECT email FROM admins WHERE id = ?').bind(id).first<{ email: string }>();
  if (!cur) throw new HttpError(404, 'not_found');
  // E-mail nou: nu poate fi al altui cont al echipei. Parola și sesiunile rămân; doar codurile de recuperare
  // trimise pe adresa veche nu mai merg.
  const newEmail = b.email === undefined ? null : validEmail(b.email);
  const emailChanged = newEmail !== null && newEmail !== cur.email;
  if (emailChanged) {
    const taken = await c.env.DB.prepare('SELECT 1 FROM admins WHERE email = ? AND id != ?').bind(newEmail, id).first();
    if (taken) throw new HttpError(409, 'email_taken');
  }
  if (id === c.get('admin').adminId && b.role !== undefined && b.role !== 'org_admin') throw new HttpError(400, 'cannot_demote_self');
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (b.role !== undefined) sets.push('role = ?'), vals.push(b.role);
  if (b.name !== undefined) sets.push('name = ?'), vals.push(String(b.name).slice(0, 80));
  if (emailChanged) sets.push('email = ?'), vals.push(newEmail);
  if (b.barberId !== undefined) sets.push('barber_id = ?'), vals.push(b.barberId || null);
  if (b.locationId !== undefined) sets.push('location_id = ?'), vals.push(b.locationId || null);
  if (b.permissions !== undefined) sets.push('permissions = ?'), vals.push(JSON.stringify(cleanPerms(b.permissions)));
  if (b.password) {
    validPassword(b.password);
    sets.push('password_hash = ?'), vals.push(await hashPassword(b.password));
  }
  if (sets.length)
    await c.env.DB.prepare(`UPDATE admins SET ${sets.join(', ')} WHERE id = ?`)
      .bind(...vals, id)
      .run()
      .catch((e) => {
        if (emailChanged && /UNIQUE/i.test(String(e))) throw new HttpError(409, 'email_taken');
        throw e;
      });
  if (emailChanged) await c.env.DB.prepare('DELETE FROM otp_codes WHERE phone = ?').bind(staffCodeKey(id)).run();
  // Parolă nouă pusă de proprietar: contul e scos de pe toate dispozitivele (în afară de sesiunea ta, dacă e contul tău).
  if (b.password) await logoutAdmin(c.env.DB, id, id === c.get('admin').adminId ? tokenFrom(c) : null);
  return c.json({ ok: true });
});

/** Proprietarul deconectează un membru al echipei de pe toate dispozitivele (panou și aplicație). */
adminRoutes.post('/admins/:id/logout', ownerOnly, async (c) => {
  const id = c.req.param('id')!;
  const n = await logoutAdmin(c.env.DB, id, id === c.get('admin').adminId ? tokenFrom(c) : null);
  return c.json({ ok: true, loggedOut: n });
});

/** Ieși de pe toate celelalte dispozitive (sesiunea curentă rămâne). */
adminRoutes.post('/me/logout-others', async (c) => {
  const n = await logoutAdmin(c.env.DB, c.get('admin').adminId, tokenFrom(c));
  return c.json({ ok: true, loggedOut: n });
});

async function logoutAdmin(db: D1Database, adminId: string, keepToken: string | null): Promise<number> {
  const keep = keepToken ? await sha256(keepToken) : '';
  const r = await db.prepare(`DELETE FROM sessions WHERE kind = 'admin' AND subject_id = ? AND token_hash != ?`).bind(adminId, keep).run();
  // Scos din toate dispozitivele (de patron): telefoanele lui nu mai primesc anunțurile echipei.
  if (!keepToken) await db.prepare('DELETE FROM staff_push_tokens WHERE admin_id = ?').bind(adminId).run();
  return r.meta.changes ?? 0;
}

adminRoutes.post('/me/password', async (c) => {
  const b = await c.req.json<{ current?: string; next?: string }>();
  const a = await c.env.DB.prepare('SELECT password_hash FROM admins WHERE id = ?')
    .bind(c.get('admin').adminId)
    .first<{ password_hash: string }>();
  if (!(await verifyPassword(String(b.current ?? ''), a!.password_hash))) throw new HttpError(400, 'wrong_password');
  validPassword(b.next);
  await c.env.DB.prepare('UPDATE admins SET password_hash = ? WHERE id = ?')
    .bind(await hashPassword(b.next!), c.get('admin').adminId)
    .run();
  // După schimbarea parolei, celelalte dispozitive trebuie să intre din nou.
  await logoutAdmin(c.env.DB, c.get('admin').adminId, tokenFrom(c));
  return c.json({ ok: true });
});

adminRoutes.delete('/admins/:id', ownerOnly, async (c) => {
  if (c.req.param('id')! === c.get('admin').adminId) throw new HttpError(400, 'cannot_delete_self');
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM sessions WHERE kind = 'admin' AND subject_id = ?`).bind(c.req.param('id')!),
    c.env.DB.prepare('DELETE FROM staff_push_tokens WHERE admin_id = ?').bind(c.req.param('id')!),
    c.env.DB.prepare('DELETE FROM otp_codes WHERE phone = ?').bind(staffCodeKey(c.req.param('id')!)),
    // Doar contul de acces se șterge: frizerul din calendar (programări, prețuri, album, program) rămâne neatins
    // și poate primi oricând un cont nou, din „Frizer în calendar”.
    c.env.DB.prepare('DELETE FROM admins WHERE id = ?').bind(c.req.param('id')!),
  ]);
  return c.json({ ok: true });
});

// --- Setări salon ---

const BIZ_TEXTS = ['tagline', 'description', 'cancellationPolicy'] as const;
adminRoutes.get('/settings', async (c) => c.json((await withTranslations(c.env, [await getBusiness(c.env)], [...BIZ_TEXTS]))[0]));
adminRoutes.put('/settings', ownerOnly, async (c) => {
  const cur = await getBusiness(c.env);
  const b = await c.req.json<Record<string, unknown>>();
  const allowed = [
    'name', 'tagline', 'description', 'address', 'phone', 'website', 'instagram', 'facebook', 'tiktok',
    'slotStepMin', 'cancelHours', 'moveHours', 'minLeadMin', 'maxDaysAhead', 'cancellationPolicy',
    'legalName', 'cui', 'regCom', 'legalAddress', 'legalEmail',
  ];
  const next = { ...cur } as Record<string, unknown>;
  for (const k of allowed) if (k in b) next[k] = b[k];
  for (const k of ['youtube', 'snapchat', 'x']) if (k in b) next[k] = String(b[k] ?? '').trim().slice(0, 200);
  // Nota Google (1–5, cu o zecimală) și numărul de recenzii; gol = nu se arată.
  if ('googleRating' in b) {
    const r = b.googleRating === null || b.googleRating === '' ? null : Math.round(Number(String(b.googleRating).replace(',', '.')) * 10) / 10;
    if (r !== null && !(r >= 1 && r <= 5)) throw new HttpError(400, 'invalid_rating');
    next.googleRating = r;
  }
  if ('googleReviews' in b) {
    const n = b.googleReviews === null || b.googleReviews === '' ? null : Math.round(Number(b.googleReviews));
    if (n !== null && !(n >= 0 && n < 1e6)) throw new HttpError(400, 'invalid_number');
    next.googleReviews = n;
  }
  // Aprobarea programărilor din aplicație: pornită / oprită și, opțional, doar pentru anumiți frizeri.
  if ('requireApproval' in b) next.requireApproval = b.requireApproval === true;
  if ('approvalBarberIds' in b) {
    const ids = Array.isArray(b.approvalBarberIds) ? b.approvalBarberIds.filter((x): x is string => typeof x === 'string').slice(0, 100) : [];
    const known = ids.length
      ? (await c.env.DB.prepare(`SELECT id FROM barbers WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<{ id: string }>()).results.map((r) => r.id)
      : [];
    next.approvalBarberIds = ids.filter((id, i) => known.includes(id) && ids.indexOf(id) === i);
  }
  await setSetting(c.env, 'business', next);
  // Textele despre salon se arată clienților și în engleză și franceză.
  const cb = cur as Record<string, unknown>;
  await saveTranslations(c.env, Object.fromEntries(BIZ_TEXTS.map((k) => [k, { ro: next[k] as string, prev: cb[k] as string }])), b.translations as ManualTr);
  return c.json((await withTranslations(c.env, [next], [...BIZ_TEXTS]))[0]);
});

// --- Nota Google, citită automat (Setări → Salonul) ---

adminRoutes.get('/google-rating', ownerOnly, async (c) => c.json({ ...(await getGooglePlace(c.env)), hasKey: !!c.env.GOOGLE_PLACES_KEY }));
adminRoutes.post('/google-rating/refresh', ownerOnly, async (c) => {
  const b = await c.req.json<{ placeId?: string }>().catch(() => ({}) as { placeId?: string });
  return c.json({ ...(await syncGoogleRating(c.env, { force: true, placeId: typeof b.placeId === 'string' ? b.placeId : undefined })), hasKey: !!c.env.GOOGLE_PLACES_KEY });
});

// --- Traducerea conținutului în engleză și franceză ---

/** Câte texte din panou nu sunt încă traduse (fără să traducă nimic). */
adminRoutes.get('/translations/status', ownerOnly, async (c) => c.json(await translateAll(c.env, { dry: true })));

/**
 * „Tradu tot conținutul acum”: o bucată de traduceri (un buget de apeluri la AI). Panoul o cheamă din nou cât timp
 * `remaining` > 0; `fresh` (la primul apel) încearcă din nou și textele care n-au mers data trecută.
 */
adminRoutes.post('/translations/run', ownerOnly, async (c) => {
  const b = await c.req.json<{ fresh?: boolean }>().catch(() => ({}) as { fresh?: boolean });
  return c.json(await translateAll(c.env, { fresh: b.fresh === true }));
});

// --- Aspectul aplicației și poze ---

adminRoutes.get('/appearance', async (c) => c.json(await getAppearance(c.env)));
adminRoutes.put('/appearance', ownerOnly, async (c) => c.json(await saveAppearance(c.env, await c.req.json())));
adminRoutes.get('/holiday-decor', async (c) => c.json(await getHolidayDecor(c.env)));
adminRoutes.put('/holiday-decor', ownerOnly, async (c) => c.json(await saveHolidayDecor(c.env, await c.req.json<Partial<HolidayDecor>>())));

/** Urcă o poză (corpul cererii = fișierul). Întoarce adresa ei, de pus la logo, serviciu sau frizer. */
adminRoutes.post('/media', ownerOnly, async (c) => {
  const buf = await c.req.arrayBuffer();
  // Tipul după conținut: aplicația de pe Android trimite uneori alt tip în antet.
  const mime = sniffImage(buf) ?? (c.req.header('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
  if (!MEDIA_TYPES[mime]) throw new HttpError(400, 'unsupported_image');
  if (!buf.byteLength) throw new HttpError(400, 'empty_file');
  if (buf.byteLength > MEDIA_MAX) throw new HttpError(400, 'image_too_large');
  const id = newId('m');
  await c.env.DB.prepare('INSERT INTO media (id, mime, data, size, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, mime, buf, buf.byteLength, iso(new Date()))
    .run();
  return c.json({ id, url: `/v1/media/${id}` }, 201);
});

// --- Magazin: produse și comenzi ---

type ProductInput = {
  name?: string;
  description?: string;
  price?: number;
  imageUrl?: string | null;
  stock?: number | null;
  sort?: number;
  active?: boolean;
  forSale?: boolean;
  unit?: string;
  cost?: number | null;
};
function productValues(b: ProductInput, create: boolean) {
  const v: Record<string, unknown> = {};
  if (b.name !== undefined || create) {
    if (!b.name?.trim()) throw new HttpError(400, 'name_required');
    v.name = b.name.trim().slice(0, 120);
  }
  if (b.description !== undefined) v.description = String(b.description).slice(0, 1000);
  if (b.price !== undefined || create) {
    const p = Math.round(Number(b.price) * 100);
    if (!(p >= 0 && p <= 10_000_00)) throw new HttpError(400, 'invalid_price');
    v.price_bani = p;
  }
  if (b.imageUrl !== undefined) {
    if (b.imageUrl && !isImageUrl(b.imageUrl)) throw new HttpError(400, 'invalid_url');
    v.image_url = b.imageUrl || null;
  }
  if (b.stock !== undefined) {
    if (b.stock !== null && !(Number.isInteger(b.stock) && b.stock >= 0 && b.stock <= 100000)) throw new HttpError(400, 'invalid_stock');
    v.stock = b.stock;
  }
  if (b.sort !== undefined) v.sort = Math.floor(Number(b.sort)) || 0;
  if (b.active !== undefined) v.active = b.active ? 1 : 0;
  if (b.forSale !== undefined) v.for_sale = b.forSale ? 1 : 0;
  if (b.unit !== undefined) v.unit = String(b.unit).trim().slice(0, 12) || 'buc';
  if (b.cost !== undefined) {
    const k = b.cost === null ? null : Math.round(Number(b.cost) * 100);
    if (k !== null && !(k >= 0 && k <= 10_000_000)) throw new HttpError(400, 'invalid_price');
    v.cost_bani = k;
  }
  return v;
}

adminRoutes.get('/products', async (c) => {
  const r = await c.env.DB.prepare('SELECT * FROM products ORDER BY sort, name').all<ProductRow>();
  return c.json(await withTranslations(c.env, r.results.map(product), ['name', 'description']));
});

adminRoutes.post('/products', ownerOnly, async (c) => {
  const body = await c.req.json<ProductInput & { translations?: ManualTr }>();
  const v = productValues(body, true);
  const id = newId('p');
  await c.env.DB.prepare(
    'INSERT INTO products (id, name, description, price_bani, image_url, stock, sort, active, created_at, for_sale, unit, cost_bani) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, v.name, v.description ?? '', v.price_bani, v.image_url ?? null, v.stock ?? null, v.sort ?? 0, v.active ?? 1, iso(new Date()), v.for_sale ?? 1, v.unit ?? 'buc', v.cost_bani ?? null)
    .run();
  if (typeof v.stock === 'number' && v.stock > 0) await adjustMove(c.env, c.get('admin').adminId, id, v.stock, 'Stoc inițial').run();
  await saveTranslations(c.env, { name: { ro: v.name as string }, description: { ro: v.description as string | undefined } }, body.translations);
  return c.json(product((await c.env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first<ProductRow>())!), 201);
});

adminRoutes.patch('/products/:id', ownerOnly, async (c) => {
  const id = c.req.param('id')!;
  const body = await c.req.json<ProductInput & { translations?: ManualTr }>();
  const v = productValues(body, false);
  const before = await c.env.DB.prepare('SELECT stock, name, description FROM products WHERE id = ?').bind(id).first<{ stock: number | null; name: string; description: string }>();
  await update(c.env.DB, 'products', id, v);
  // Stocul schimbat de mână apare în fișa de magazie ca o corecție.
  if (before && typeof v.stock === 'number' && v.stock !== (before.stock ?? 0)) {
    await adjustMove(c.env, c.get('admin').adminId, id, v.stock - (before.stock ?? 0), 'Modificat din fișa produsului').run();
  }
  const r = await c.env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first<ProductRow>();
  if (!r) throw new HttpError(404, 'not_found');
  await saveTranslations(c.env, { name: { ro: r.name, prev: before?.name }, description: { ro: r.description, prev: before?.description } }, body.translations);
  return c.json(product(r));
});

// Un produs care apare în comenzi doar se ascunde, ca istoricul să rămână corect.
adminRoutes.delete('/products/:id', ownerOnly, async (c) => {
  const id = c.req.param('id')!;
  const used = await c.env.DB.prepare('SELECT 1 FROM order_items WHERE product_id = ?1 UNION SELECT 1 FROM stock_moves WHERE product_id = ?1 LIMIT 1').bind(id).first();
  if (used) await c.env.DB.prepare('UPDATE products SET active = 0 WHERE id = ?').bind(id).run();
  else await c.env.DB.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
  return c.json({ ok: true, deactivated: !!used });
});

// --- Gestiune: NIR, ieșiri, fișa de magazie (dreptul „Magazin”) ---

adminRoutes.get('/nir', async (c) => {
  need(c, 'shop');
  return c.json(await listNir(c.env));
});
adminRoutes.get('/nir/:id', async (c) => {
  need(c, 'shop');
  return c.json(await getNir(c.env, c.req.param('id')!));
});
adminRoutes.post('/nir', async (c) => {
  need(c, 'shop');
  return c.json(await createNir(c.env, c.get('admin').adminId, await c.req.json<NirInput>()), 201);
});
adminRoutes.post('/nir/:id/cancel', ownerOnly, async (c) => c.json(await cancelNir(c.env, c.get('admin').adminId, c.req.param('id')!)));
adminRoutes.post('/stock/out', async (c) => {
  need(c, 'shop');
  return c.json(await stockOut(c.env, c.get('admin').adminId, await c.req.json()));
});

adminRoutes.get('/orders', async (c) => {
  need(c, 'shop');
  const status = c.req.query('status');
  if (status === 'open') return c.json(await getOrders(c.env, `o.status IN ('new', 'ready')`, [], 200));
  if (status && ['new', 'ready', 'picked_up', 'cancelled'].includes(status)) return c.json(await getOrders(c.env, 'o.status = ?', [status], 200));
  return c.json(await getOrders(c.env, '1 = 1', [], 200));
});

// Tranziții permise: nouă → gata (SMS la client) → ridicată; anulare cât timp nu e ridicată.
const ORDER_FROM: Record<string, OrderStatus[]> = { ready: ['new'], picked_up: ['new', 'ready'], cancelled: ['new', 'ready'] };
adminRoutes.patch('/orders/:id', async (c) => {
  need(c, 'shop');
  const id = c.req.param('id')!;
  const { status, payMethod } = await c.req.json<{ status?: string; payMethod?: string }>();
  const from = status ? ORDER_FROM[status] : undefined;
  if (!from) throw new HttpError(400, 'invalid_status');
  await getOrder(c.env, id);
  if (!(await setOrderStatus(c.env, id, status as OrderStatus, from))) throw new HttpError(409, 'invalid_transition');
  if (status === 'cancelled') c.executionCtx.waitUntil(notifyOrder(c.env, id, 'order_cancelled').catch((e) => console.error('order_cancelled', e)));
  // La ridicare se încasează la salon, dacă nu a fost plătită deja online.
  if (status === 'picked_up')
    await c.env.DB.prepare('UPDATE orders SET paid_at = ?, pay_method = ? WHERE id = ? AND paid_at IS NULL').bind(iso(new Date()), payMethodOf(payMethod), id).run();
  return c.json(await getOrder(c.env, id));
});

// --- Servicii ---

// `?addons=1`: doar „extra fără timp” (ex. Spălat, Ceară pe față); `?addons=all`: toate. Fără: doar serviciile care se programează.
adminRoutes.get('/services', async (c) => {
  const q = c.req.query('addons');
  const where = q === 'all' ? '' : q === '1' ? 'WHERE addon = 1' : 'WHERE addon = 0';
  const r = await c.env.DB.prepare(`SELECT * FROM services ${where} ORDER BY sort, name`).all<ServiceRow>();
  return c.json(await withTranslations(c.env, r.results.map(service), ['name', 'description']));
});

adminRoutes.post('/services', ownerOnly, async (c) => {
  const b = await c.req.json<ServiceInput>();
  const id = newId('svc');
  // Extra fără timp: durata e mereu 0 (nu ocupă loc în calendar).
  if (b.addon) b.durationMin = 0;
  const v = serviceValues(b, true);
  await c.env.DB.prepare(
    'INSERT INTO services (id, name, description, duration_min, price_bani, color, image_url, sort, active, members_only, addon, gift_package) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, v.name, v.description ?? '', v.duration_min, v.price_bani, v.color ?? '#3B3FE0', v.image_url ?? null, v.sort ?? 0, v.active ?? 1, v.members_only ?? 0, b.addon ? 1 : 0, v.gift_package ?? 0)
    .run();
  // Serviciu nou: implicit îl fac toți frizerii.
  await c.env.DB.prepare('INSERT INTO barber_services (barber_id, service_id) SELECT id, ? FROM barbers').bind(id).run();
  await saveTranslations(c.env, { name: { ro: v.name }, description: { ro: v.description } }, b.translations);
  return c.json(service((await c.env.DB.prepare('SELECT * FROM services WHERE id = ?').bind(id).first<ServiceRow>())!), 201);
});

adminRoutes.patch('/services/:id', ownerOnly, async (c) => {
  const b = await c.req.json<ServiceInput>();
  const prev = await c.env.DB.prepare('SELECT name, description, addon FROM services WHERE id = ?').bind(c.req.param('id')!).first<{ name: string; description: string; addon: number }>();
  // Felul (serviciu sau extra fără timp) nu se schimbă după creare; la un extra durata rămâne 0.
  if (prev?.addon) delete b.durationMin;
  const v = serviceValues(b, false);
  await update(c.env.DB, 'services', c.req.param('id')!, v);
  const r = await c.env.DB.prepare('SELECT * FROM services WHERE id = ?').bind(c.req.param('id')!).first<ServiceRow>();
  if (!r) throw new HttpError(404, 'not_found');
  await saveTranslations(c.env, { name: { ro: r.name, prev: prev?.name }, description: { ro: r.description, prev: prev?.description } }, b.translations);
  return c.json(service(r));
});

// Ștergerea unui serviciu cu istoric îl dezactivează, ca programările vechi să-și păstreze numele.
adminRoutes.delete('/services/:id', ownerOnly, async (c) => {
  const used = await c.env.DB.prepare('SELECT 1 FROM bookings WHERE service_id = ? LIMIT 1').bind(c.req.param('id')!).first();
  if (used) await c.env.DB.prepare('UPDATE services SET active = 0 WHERE id = ?').bind(c.req.param('id')!).run();
  else await c.env.DB.prepare('DELETE FROM services WHERE id = ?').bind(c.req.param('id')!).run();
  return c.json({ ok: true, deactivated: !!used });
});

type ServiceInput = {
  /** Corecturile de mână ale traducerilor (engleză, franceză). */
  translations?: ManualTr;
  name?: string;
  description?: string;
  durationMin?: number;
  price?: number;
  color?: string;
  imageUrl?: string | null;
  sort?: number;
  active?: boolean;
  membersOnly?: boolean;
  giftPackage?: boolean;
  /** Doar la creare: „extra fără timp” (ex. Spălat), cu preț și fără durată. */
  addon?: boolean;
};
function serviceValues(b: ServiceInput, create: boolean) {
  const v: Record<string, unknown> = {};
  if (b.name !== undefined || create) {
    if (!b.name?.trim()) throw new HttpError(400, 'name_required');
    v.name = b.name.trim().slice(0, 120);
  }
  if (b.durationMin !== undefined || create) {
    if (!(create && b.addon && b.durationMin === 0) && (!Number.isInteger(b.durationMin) || b.durationMin! < 5 || b.durationMin! > 480)) throw new HttpError(400, 'invalid_duration');
    v.duration_min = b.durationMin;
  }
  if (b.price !== undefined || create) {
    if (typeof b.price !== 'number' || b.price < 0) throw new HttpError(400, 'invalid_price');
    v.price_bani = Math.round(b.price * 100);
  }
  if (b.description !== undefined) v.description = String(b.description).slice(0, 2000);
  if (b.color !== undefined) v.color = String(b.color).slice(0, 20);
  if (b.imageUrl !== undefined) {
    if (b.imageUrl && !isImageUrl(b.imageUrl)) throw new HttpError(400, 'invalid_url');
    v.image_url = b.imageUrl || null;
  }
  if (b.sort !== undefined) v.sort = Number(b.sort) || 0;
  if (b.active !== undefined) v.active = b.active ? 1 : 0;
  if (b.membersOnly !== undefined) v.members_only = b.membersOnly ? 1 : 0;
  if (b.giftPackage !== undefined) v.gift_package = b.giftPackage ? 1 : 0;
  return v as { name: string; description?: string; duration_min: number; price_bani: number; color?: string; image_url?: string | null; sort?: number; active?: number; members_only?: number; gift_package?: number };
}

// --- Frizeri, programul și serviciile lor ---

const BARBER_SELECT = `SELECT b.*, ${BARBER_SERVICE_COLS}, ${BARBER_ALBUM_COL} FROM barbers b`;

adminRoutes.get('/barbers', async (c) => {
  const now = localDay(c.env.TIMEZONE, new Date());
  const [r, h, special] = await Promise.all([
    (ownLocation(c)
      ? c.env.DB.prepare(`${BARBER_SELECT} WHERE b.location_id = ? ORDER BY b.sort, b.name`).bind(ownLocation(c))
      : c.env.DB.prepare(`${BARBER_SELECT} ORDER BY b.sort, b.name`)
    ).all<BarberRow>(),
    c.env.DB.prepare('SELECT barber_id, weekday, start_min, end_min FROM working_hours ORDER BY weekday, start_min').all<{
      barber_id: string;
      weekday: number;
      start_min: number;
      end_min: number;
    }>(),
    dayOverrides(c.env, addDays(now, -62), addDays(now, 400)),
  ]);
  return c.json(
    await withTranslations(
      c.env,
      r.results.map((b) => ({
        ...barber(b),
        hours: h.results.filter((x) => x.barber_id === b.id).map((x) => ({ weekday: x.weekday, start: x.start_min, end: x.end_min })),
        // Zilele cu program special (ex. o duminică lucrătoare, o zi liberă), de acum 2 luni până peste un an.
        dayHours: special.get(b.id) ?? [],
      })),
      ['role', 'bio'],
    ),
  );
});

type BarberInput = {
  translations?: ManualTr;
  name?: string;
  role?: string;
  bio?: string;
  nickname?: string;
  photoUrl?: string | null;
  color?: string | null;
  sort?: number;
  active?: boolean;
  /** Locația în care lucrează. */
  locationId?: string;
  serviceIds?: string[];
  /** Prețuri proprii în lei pe serviciu; null = prețul standard. */
  prices?: Record<string, number | null>;
  /** Durate proprii în minute pe serviciu; null = durata standard. */
  durations?: Record<string, number | null>;
  hours?: Array<{ weekday: number; start: number; end: number }>;
};

function barberColor(v: unknown) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v)) throw new HttpError(400, 'invalid_color');
  return v.toUpperCase();
}

adminRoutes.post('/barbers', ownerOnly, async (c) => {
  const b = await c.req.json<BarberInput>();
  if (!b.name?.trim()) throw new HttpError(400, 'name_required');
  if (b.photoUrl && !isImageUrl(b.photoUrl)) throw new HttpError(400, 'invalid_url');
  const id = newId('br');
  // Fără locație aleasă: prima locație activă (cât timp salonul are o singură locație, nu trebuie aleasă).
  const locationId = b.locationId ? await checkLocationId(c.env, b.locationId) : await defaultLocationId(c.env);
  await c.env.DB.prepare('INSERT INTO barbers (id, name, role, bio, nickname, photo_url, color, sort, location_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, b.name.trim().slice(0, 80), (b.role ?? 'Barber').slice(0, 60), (b.bio ?? '').slice(0, 1000), String(b.nickname ?? '').trim().slice(0, 40), b.photoUrl ?? null, barberColor(b.color), b.sort ?? 0, locationId)
    .run();
  await saveBarberRelations(c.env.DB, id, {
    prices: b.prices,
    durations: b.durations,
    serviceIds: b.serviceIds ?? (await c.env.DB.prepare('SELECT id FROM services').all<{ id: string }>()).results.map((s) => s.id),
    hours: b.hours,
  });
  await saveTranslations(c.env, { role: { ro: (b.role ?? 'Barber').slice(0, 60) }, bio: { ro: (b.bio ?? '').slice(0, 1000) } }, b.translations);
  return c.json({ id }, 201);
});

adminRoutes.patch('/barbers/:id', ownerOnly, async (c) => {
  const b = await c.req.json<BarberInput>();
  const id = c.req.param('id')!;
  const v: Record<string, unknown> = {};
  if (b.name !== undefined) v.name = String(b.name).trim().slice(0, 80);
  if (b.role !== undefined) v.role = String(b.role).slice(0, 60);
  if (b.bio !== undefined) v.bio = String(b.bio).slice(0, 1000);
  if (b.nickname !== undefined) v.nickname = String(b.nickname).trim().slice(0, 40);
  if (b.photoUrl !== undefined) {
    if (b.photoUrl && !isImageUrl(b.photoUrl)) throw new HttpError(400, 'invalid_url');
    v.photo_url = b.photoUrl || null;
  }
  if (b.color !== undefined) v.color = barberColor(b.color);
  if (b.sort !== undefined) v.sort = Number(b.sort) || 0;
  if (b.active !== undefined) v.active = b.active ? 1 : 0;
  if (b.locationId !== undefined) v.location_id = await checkLocationId(c.env, b.locationId);
  const prev = await c.env.DB.prepare('SELECT role, bio, location_id FROM barbers WHERE id = ?').bind(id).first<{ role: string; bio: string; location_id: string | null }>();
  await update(c.env.DB, 'barbers', id, v);
  // Frizerul s-a mutat în altă locație: programările lui viitoare (confirmate sau cereri) se mută cu el, ca clientul să vadă
  // adresa unde îl găsește și calendarul filtrat pe locație să le arate. Cele trecute rămân la locația de atunci.
  let movedBookings = 0;
  if (prev && v.location_id && v.location_id !== prev.location_id) {
    const r = await c.env.DB.prepare(`UPDATE bookings SET location_id = ? WHERE barber_id = ? AND starts_at > ? AND status IN ('confirmed','requested')`)
      .bind(v.location_id, id, iso(new Date()))
      .run();
    movedBookings = r.meta.changes ?? 0;
  }
  const hoursBefore = b.hours ? await barberHours(c.env, id) : null;
  await saveBarberRelations(c.env.DB, id, b);
  // Program nou: programările viitoare care nu mai încap în el (panoul le arată, nu se anulează singure).
  const moved = hoursBefore ? await hoursConflicts(c.env, id, hoursBefore, await barberHours(c.env, id)) : [];
  if (prev)
    await saveTranslations(c.env, { role: { ro: (v.role as string) ?? prev.role, prev: prev.role }, bio: { ro: (v.bio as string) ?? prev.bio, prev: prev.bio } }, b.translations);
  // Programul s-a schimbat: poate s-au eliberat ore pentru lista de așteptare.
  if (b.hours || b.serviceIds || b.durations || b.active || b.locationId) await waitlistNow(c.env);
  return c.json({ ok: true, movedBookings, affected: await bookingsBrief(c.env, moved) });
});

/**
 * Programul unui frizer pe o zi anume (ca „Program de lucru personalizat” din Barberly), ex. o duminică lucrătoare.
 * Corp: { hours: [{start,end}] } = program special (minute), { off: true } = zi liberă, { reset: true } = ca de obicei.
 * Se aplică peste tot: orele libere din aplicație și site, calendarul, aplicația echipei, Tafi.
 * Proprietarul pentru oricine; frizerul doar pentru el (ca la pauze și concedii).
 */
adminRoutes.put('/barbers/:id/day/:day', async (c) => {
  need(c, 'timeoff');
  const scoped = timeOffScope(c);
  const id = c.req.param('id')!;
  const day = c.req.param('day')!;
  if (scoped && scoped !== id) throw new HttpError(403, 'forbidden');
  if (!isDay(day)) throw new HttpError(400, 'invalid_day');
  if (!(await c.env.DB.prepare('SELECT 1 FROM barbers WHERE id = ?').bind(id).first())) throw new HttpError(404, 'barber_not_found');
  const b = await c.req.json<{ hours?: unknown; off?: boolean; reset?: boolean }>();
  const before = (await hoursOnDay(c.env, day, [id])).map((x) => ({ start: x.start_min, end: x.end_min }));
  if (b.reset) await c.env.DB.prepare('DELETE FROM day_hours WHERE barber_id = ? AND day = ?').bind(id, day).run();
  else {
    const list = b.off ? [] : cleanIntervals(b.hours);
    if (!b.off && !list.length) throw new HttpError(400, 'invalid_hours');
    await c.env.DB.prepare(
      `INSERT INTO day_hours (barber_id, day, intervals) VALUES (?, ?, ?)
       ON CONFLICT (barber_id, day) DO UPDATE SET intervals = excluded.intervals, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`,
    )
      .bind(id, day, formatIntervals(list))
      .run();
  }
  const after = (await hoursOnDay(c.env, day, [id])).map((x) => ({ start: x.start_min, end: x.end_min }));
  // Programările deja făcute care nu mai încap: panoul le arată, nu se anulează singure.
  const moved = await dayConflicts(c.env, id, day, before, after);
  await waitlistNow(c.env);
  return c.json({ ok: true, hours: after, affected: await bookingsBrief(c.env, moved) });
});

// Albumul oricărui frizer, din panou (Frizeri → fișa frizerului): doar patronul urcă și șterge.
adminRoutes.post('/barbers/:id/album', ownerOnly, async (c) =>
  c.json(await addAlbumPhoto(c.env, c.req.param('id')!, await c.req.arrayBuffer(), c.get('admin').adminId), 201),
);
adminRoutes.delete('/barbers/:id/album/:photoId', ownerOnly, async (c) => {
  await deleteAlbumPhoto(c.env, c.req.param('photoId')!, c.req.param('id')!);
  return c.json({ ok: true });
});

// --- Locații (Setări → Locații): doar proprietarul le schimbă; lista o vede toată echipa (filtrul din calendar) ---

adminRoutes.get('/locations', async (c) => c.json(await allLocations(c.env)));
adminRoutes.post('/locations', ownerOnly, async (c) => c.json({ id: await createLocation(c.env, await c.req.json()) }, 201));
adminRoutes.patch('/locations/:id', ownerOnly, async (c) => {
  const b = await c.req.json<Record<string, unknown>>();
  await updateLocation(c.env, c.req.param('id')!, b);
  // Locație repornită: frizerii ei primesc din nou programări, deci pot fi ore libere pentru lista de așteptare.
  if (b.active === true) await waitlistNow(c.env);
  return c.json({ ok: true });
});

/** Verifică pe loc lista de așteptare după o schimbare de program (fără să strice răspunsul dacă eșuează). */
async function waitlistNow(env: Env) {
  try {
    await checkWaitlist(env);
  } catch (e) {
    console.error('waitlist check', e);
  }
}

adminRoutes.delete('/barbers/:id', ownerOnly, async (c) => {
  const id = c.req.param('id')!;
  const used = await c.env.DB.prepare('SELECT 1 FROM bookings WHERE barber_id = ? LIMIT 1').bind(id).first();
  if (used) await c.env.DB.prepare('UPDATE barbers SET active = 0 WHERE id = ?').bind(id).run();
  else await c.env.DB.prepare('DELETE FROM barbers WHERE id = ?').bind(id).run();
  return c.json({ ok: true, deactivated: !!used });
});

async function saveBarberRelations(db: D1Database, id: string, b: Pick<BarberInput, 'serviceIds' | 'hours' | 'prices' | 'durations'>) {
  const stmts: D1PreparedStatement[] = [];
  const prices = new Map<string, number | null>();
  for (const [sid, lei] of Object.entries(b.prices ?? {})) {
    if (lei === null || lei === undefined || (lei as unknown) === '') prices.set(sid, null);
    else {
      const bani = Math.round(Number(lei) * 100);
      if (!(bani >= 0 && bani <= 100_000_00)) throw new HttpError(400, 'invalid_price');
      prices.set(sid, bani);
    }
  }
  const durations = new Map<string, number | null>();
  for (const [sid, min] of Object.entries(b.durations ?? {})) {
    if (min === null || min === undefined || (min as unknown) === '') durations.set(sid, null);
    else {
      const m = Math.round(Number(min));
      if (!(m >= 5 && m <= 480)) throw new HttpError(400, 'invalid_duration');
      durations.set(sid, m);
    }
  }
  if (b.serviceIds) {
    // Păstrăm prețurile și duratele proprii existente pentru serviciile care rămân bifate.
    const old = await db
      .prepare('SELECT service_id, price_bani, duration_min FROM barber_services WHERE barber_id = ?')
      .bind(id)
      .all<{ service_id: string; price_bani: number | null; duration_min: number | null }>();
    const keep = new Map(old.results.map((r) => [r.service_id, r]));
    // Extra-urile fără timp le face orice frizer: rândurile lor (prețul propriu) nu se șterg când lista nu le conține
    // (ex. aplicația echipei, care trimite doar serviciile); se salvează doar prețul primit pentru ele.
    const addonIds = new Set((await db.prepare('SELECT id FROM services WHERE addon = 1').all<{ id: string }>()).results.map((r) => r.id));
    stmts.push(db.prepare('DELETE FROM barber_services WHERE barber_id = ? AND service_id NOT IN (SELECT id FROM services WHERE addon = 1)').bind(id));
    for (const s of addonIds) {
      if (!prices.has(s)) continue;
      stmts.push(
        db
          .prepare('INSERT INTO barber_services (barber_id, service_id, price_bani) VALUES (?, ?, ?) ON CONFLICT (barber_id, service_id) DO UPDATE SET price_bani = excluded.price_bani')
          .bind(id, s, prices.get(s)!),
      );
    }
    for (const s of b.serviceIds.filter((x) => !addonIds.has(x))) {
      const price = prices.has(s) ? prices.get(s)! : (keep.get(s)?.price_bani ?? null);
      const dur = durations.has(s) ? durations.get(s)! : (keep.get(s)?.duration_min ?? null);
      stmts.push(db.prepare('INSERT INTO barber_services (barber_id, service_id, price_bani, duration_min) VALUES (?, ?, ?, ?)').bind(id, s, price, dur));
    }
  } else {
    for (const [s, price] of prices) stmts.push(db.prepare('UPDATE barber_services SET price_bani = ? WHERE barber_id = ? AND service_id = ?').bind(price, id, s));
    for (const [s, dur] of durations) stmts.push(db.prepare('UPDATE barber_services SET duration_min = ? WHERE barber_id = ? AND service_id = ?').bind(dur, id, s));
  }
  if (b.hours) {
    for (const h of b.hours) {
      if (!(h.weekday >= 0 && h.weekday <= 6 && h.start >= 0 && h.end <= 1440 && h.end > h.start)) throw new HttpError(400, 'invalid_hours');
    }
    stmts.push(db.prepare('DELETE FROM working_hours WHERE barber_id = ?').bind(id));
    for (const h of b.hours)
      stmts.push(db.prepare('INSERT INTO working_hours (barber_id, weekday, start_min, end_min) VALUES (?, ?, ?, ?)').bind(id, h.weekday, h.start, h.end));
  }
  if (stmts.length) await db.batch(stmts);
}

// --- Concedii / zile libere ---

adminRoutes.get('/time-off', async (c) => {
  const from = c.req.query('from') ?? iso(new Date(Date.now() - 7 * 86_400_000));
  const loc = ownLocation(c);
  const r = await c.env.DB.prepare(
    `SELECT * FROM time_off WHERE ends_at > ? ${loc ? 'AND (barber_id IS NULL OR barber_id IN (SELECT id FROM barbers WHERE location_id = ?))' : ''} ORDER BY starts_at`,
  )
    .bind(...(loc ? [from, loc] : [from]))
    .all();
  return c.json(
    r.results.map((t: any) => ({ id: t.id, barberId: t.barber_id, start: t.starts_at, end: t.ends_at, reason: t.reason })),
  );
});

/** Acceptă fie ISO {start,end}, fie zile locale {fromDay,toDay} (zile întregi, inclusiv). */
/**
 * Pentru cine pune un cont concedii și blocuri: proprietarul și administratorul de locație pentru oricine (și tot salonul),
 * frizerul doar pentru el. Un cont fără frizer legat și fără „toate programările” nu poate închide tot salonul.
 */
function timeOffScope(c: Context<AppEnv>): string | null {
  const a = c.get('admin');
  if (a.owner) return null;
  if (a.barberId) return a.barberId;
  if (a.perms.bookings_all) return null;
  throw new HttpError(403, 'timeoff_no_barber');
}

adminRoutes.post('/time-off', async (c) => {
  const b = await c.req.json<{ barberId?: string | null; start?: string; end?: string; fromDay?: string; toDay?: string; reason?: string }>();
  need(c, 'timeoff');
  const scoped = timeOffScope(c);
  const barberId = scoped ?? (b.barberId || null);
  let start: string, end: string;
  if (isDay(b.fromDay) && isDay(b.toDay)) {
    start = iso(localToUtc(c.env.TIMEZONE, b.fromDay, 0));
    end = iso(localToUtc(c.env.TIMEZONE, b.toDay, 1440));
  } else {
    if (!b.start || !b.end || Number.isNaN(Date.parse(b.start)) || Number.isNaN(Date.parse(b.end))) throw new HttpError(400, 'invalid_range');
    start = iso(new Date(b.start));
    end = iso(new Date(b.end));
  }
  if (end <= start) throw new HttpError(400, 'invalid_range');
  const r = await c.env.DB.prepare('INSERT INTO time_off (barber_id, starts_at, ends_at, reason) VALUES (?, ?, ?, ?)')
    .bind(barberId, start, end, (b.reason ?? '').slice(0, 200))
    .run();
  // Programările deja făcute în zilele libere rămân: panoul le arată, ca să fie anulate (cu mesaj la client) sau păstrate.
  const ids = await overlapping(c.env, start, end, barberId);
  return c.json({ id: r.meta.last_row_id, conflicts: ids.length, affected: await bookingsBrief(c.env, ids) }, 201);
});

adminRoutes.delete('/time-off/:id', async (c) => {
  need(c, 'timeoff');
  const scoped = timeOffScope(c);
  const r = await c.env.DB.prepare(`DELETE FROM time_off WHERE id = ? ${scoped ? 'AND barber_id = ?' : ''}`)
    .bind(...(scoped ? [c.req.param('id')!, scoped] : [c.req.param('id')!]))
    .run();
  if (r.meta.changes) await waitlistNow(c.env);
  return c.json({ ok: true });
});

// --- Blocuri în program: pauză de masă, liber, educațional, altceva, doar membri TAF Club ---

adminRoutes.get('/blocks', async (c) => {
  const scoped = c.get('admin').owner ? null : c.get('admin').barberId;
  return c.json(await listBlocks(c.env, scoped ?? c.req.query('barberId') ?? null));
});

/** Aparițiile blocurilor pe zile (pentru calendar): ?from=AAAA-LL-ZZ&to=AAAA-LL-ZZ (cel mult 62 de zile). */
adminRoutes.get('/blocks/occurrences', async (c) => {
  const { from, to } = c.req.query();
  if (!isDay(from) || !isDay(to) || to < from) throw new HttpError(400, 'invalid_query');
  const own = ownBarber(c);
  return c.json(await blockOccurrences(c.env, from, to, own));
});

adminRoutes.post('/blocks', async (c) => {
  need(c, 'timeoff');
  const b = await c.req.json<BlockInput>().catch(() => ({}) as BlockInput);
  // Frizerul pune blocuri doar în programul lui, ca la concedii.
  const scoped = timeOffScope(c);
  const { affectedIds, ...r } = await createBlock(c.env, { ...b, barberId: scoped ?? (b.barberId || null) }, c.get('admin').adminId);
  return c.json({ ...r, affected: await bookingsBrief(c.env, affectedIds) }, 201);
});

adminRoutes.delete('/blocks/:id', async (c) => {
  need(c, 'timeoff');
  const scoped = timeOffScope(c);
  // S-au eliberat ore: poate are cineva nevoie de ele pe lista de așteptare.
  if (await deleteBlock(c.env, c.req.param('id')!, scoped)) await waitlistNow(c.env);
  return c.json({ ok: true });
});

/** Șterge doar o zi dintr-un bloc recurent și/sau doar la un frizer: { day?: 'AAAA-LL-ZZ', barberId?: string }. */
adminRoutes.post('/blocks/:id/remove', async (c) => {
  need(c, 'timeoff');
  const scoped = timeOffScope(c);
  const b = await c.req.json<{ day?: string | null; barberId?: string | null }>().catch(() => ({}) as { day?: string | null; barberId?: string | null });
  if (await removeBlockPart(c.env, c.req.param('id')!, b, scoped)) await waitlistNow(c.env);
  return c.json({ ok: true });
});

// --- Programări ---

/** GET /bookings?from=ISO&to=ISO&barberId=…&locationId=…&status=… */
adminRoutes.get('/bookings', async (c) => {
  const q = c.req.query();
  const where = ['b.starts_at >= ?', 'b.starts_at < ?'];
  const vals: unknown[] = [q.from ?? iso(new Date(Date.now() - 86_400_000)), q.to ?? iso(new Date(Date.now() + 30 * 86_400_000))];
  const barberId = ownBarber(c) ?? q.barberId;
  if (barberId) where.push('b.barber_id = ?'), vals.push(barberId);
  const locationId = ownLocation(c) ?? q.locationId;
  if (locationId) where.push('b.location_id = ?'), vals.push(locationId);
  if (q.status) where.push('b.status = ?'), vals.push(q.status);
  const r = await c.env.DB.prepare(`${BOOKING_SELECT} WHERE ${where.join(' AND ')} ORDER BY b.starts_at LIMIT 1000`)
    .bind(...vals)
    .all<BookingRow>();
  // Clienții care au completat TAF Identity (poze sau descriere): în calendar apare eticheta „TAF Identity”.
  const ids = [...new Set(r.results.map((x) => x.client_id))];
  const withIdentity = new Set<string>();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const rows = await c.env.DB.prepare(
      `SELECT id FROM clients WHERE id IN (${part.map(() => '?').join(',')})
       AND (identity_note != '' OR EXISTS (SELECT 1 FROM client_photos p WHERE p.client_id = clients.id AND p.private = 0))`,
    )
      .bind(...part)
      .all<{ id: string }>();
    for (const x of rows.results) withIdentity.add(x.id);
  }
  const list = r.results.map((x) => ({ ...booking(x), identity: withIdentity.has(x.client_id) }));
  // Aplicația echipei cere limba ei: numele serviciilor vin traduse (panoul nu trimite limba, rămâne în română).
  return c.json(await localizeBookings(c.env, q.lang, list));
});

/** Programare făcută din panou (telefon/walk-in). Clientul se creează după număr dacă nu există. */
adminRoutes.post('/bookings', async (c) => {
  const b = await c.req.json<{
    phone?: string;
    clientId?: string;
    name?: string;
    serviceId?: string;
    extraServiceIds?: string[];
    barberId?: string | null;
    start?: string;
    note?: string;
    force?: boolean;
    notify?: boolean;
    /** „Client fără programare” (walk-in): fără cont și fără mesaje; `name` e opțional. */
    walkIn?: boolean;
  }>();
  need(c, 'bookings_create');
  if (!b.serviceId || !b.start) throw new HttpError(400, 'invalid_body');
  // Client ales din bază în panou (căutat după telefon sau nume), sau după numărul de telefon.
  let cl: { id: string; name: string } | null = null;
  if (b.walkIn) {
    cl = { id: WALKIN_ID, name: '' };
  } else if (b.clientId) {
    need(c, 'clients');
    cl = await c.env.DB.prepare('SELECT id, name FROM clients WHERE id = ? AND deleted_at IS NULL').bind(b.clientId).first<{ id: string; name: string }>();
    if (!cl) throw new HttpError(404, 'client_not_found');
  }
  const phone = cl ? '' : normalizePhone(b.phone);
  if (!cl) {
    // Numărul exact, un număr îmbinat într-o fișă (Posibile duplicate) sau același număr scris diferit: programarea merge pe
    // fișa clientului (cea din aplicație, dacă are cont), ca el s-o vadă în aplicație.
    const found = await findClientForPhone(c.env, phone);
    if (found) cl = await c.env.DB.prepare('SELECT id, name FROM clients WHERE id = ?').bind(found).first<{ id: string; name: string }>();
  }
  if (!cl) {
    cl = { id: newId('cl'), name: (b.name ?? '').trim() };
    await c.env.DB.prepare('INSERT INTO clients (id, phone, name, marketing_push) VALUES (?, ?, ?, 0)').bind(cl.id, phone, cl.name.slice(0, 80)).run();
  } else if (!b.walkIn && !cl.name && b.name?.trim()) {
    await c.env.DB.prepare('UPDATE clients SET name = ? WHERE id = ?').bind(b.name.trim().slice(0, 80), cl.id).run();
  }
  const barberId = ownBarber(c) ?? b.barberId ?? null;
  // Administratorul de locație programează doar la frizerii locației lui („orice frizer” = din locația lui).
  if (barberId) await barberInLocation(c, barberId);
  const created = await createBooking(c.env, {
    clientId: cl.id,
    serviceId: b.serviceId,
    extraServiceIds: b.extraServiceIds,
    barberId,
    locationId: ownLocation(c),
    start: b.start,
    note: b.note,
    source: 'admin',
    skipAvailabilityCheck: !!b.force && !!barberId,
    allowOverlap: !!b.force,
    notify: b.notify !== false,
    adminId: c.get('admin').adminId,
    defer: (p) => c.executionCtx.waitUntil(p),
    ...(b.walkIn && { walkinName: b.name ?? '' }),
  });
  return c.json(created, 201);
});

// Serviciu adăugat la o programare (ex. Tuns & Barbă + Vopsit barbă): durata și prețul se adună. `force` = chiar dacă nu mai e timp în program.
adminRoutes.post('/bookings/:id/extras', async (c) => {
  need(c, 'bookings_manage');
  const cur = await getBooking(c.env, c.req.param('id')!);
  if (!cur || !inScope(c, cur)) throw new HttpError(404, 'not_found');
  const body = await c.req.json<{ serviceId?: unknown; force?: boolean }>().catch(() => ({}) as { serviceId?: unknown; force?: boolean });
  return c.json(await addExtra(c.env, cur.id, body.serviceId, { adminId: c.get('admin').adminId }, { force: !!body.force, defer: (p) => c.executionCtx.waitUntil(p) }));
});

adminRoutes.delete('/bookings/:id/extras/:extraId', async (c) => {
  need(c, 'bookings_manage');
  const cur = await getBooking(c.env, c.req.param('id')!);
  if (!cur || !inScope(c, cur)) throw new HttpError(404, 'not_found');
  return c.json(await removeExtra(c.env, cur.id, c.req.param('extraId')!, { adminId: c.get('admin').adminId }));
});

// Repetă programarea în fiecare săptămână (sau la 2, 3, 4 săptămâni), în aceeași zi, la aceeași oră. `dryRun` = doar arată datele libere și pe cele sărite.
adminRoutes.post('/bookings/:id/repeat', async (c) => {
  need(c, 'bookings_create');
  const cur = await getBooking(c.env, c.req.param('id')!);
  if (!cur || !inScope(c, cur)) throw new HttpError(404, 'not_found');
  const body = await c.req.json<{ everyWeeks?: unknown; count?: unknown; until?: unknown; dryRun?: boolean }>().catch(() => ({}) as Record<string, never>);
  return c.json(await repeatBooking(c.env, cur.id, { ...body, dryRun: !!body.dryRun }, c.get('admin').adminId));
});

// „Anulează și repetările următoare”: aceasta și cele de după ea din aceeași serie (fără mesaje la client).
adminRoutes.post('/bookings/:id/cancel-series', async (c) => {
  need(c, 'bookings_manage');
  const cur = await getBooking(c.env, c.req.param('id')!);
  if (!cur || !inScope(c, cur)) throw new HttpError(404, 'not_found');
  const r = await cancelSeriesFrom(c.env, cur.id, c.get('admin').adminId, { barberId: ownBarber(c), locationId: ownLocation(c) });
  return c.json({ ...r, booking: await getBooking(c.env, cur.id) });
});

adminRoutes.patch('/bookings/:id', async (c) => {
  const id = c.req.param('id')!;
  const cur = await getBooking(c.env, id);
  need(c, 'bookings_manage');
  const scoped = ownBarber(c);
  if (!cur || !inScope(c, cur)) throw new HttpError(404, 'not_found');
  const b = await c.req.json<{ status?: string; note?: string; walkinName?: string | null } & BookingEdit>();
  if (b.status === 'cancelled') return c.json(await cancelBooking(c.env, id, 'admin', undefined, c.get('admin').adminId));
  // Mutată (altă oră sau alt frizer), alt serviciu sau alt preț: „Salvați modificările” din panoul programării.
  // Frizerul care vede doar programările lui nu le poate da altui frizer.
  if (b.start !== undefined || b.barberId !== undefined || b.serviceId !== undefined || (b.price !== undefined && b.price !== null)) {
    if (scoped && b.barberId && b.barberId !== scoped) throw new HttpError(403, 'forbidden');
    if (b.barberId && b.barberId !== cur.barberId) await barberInLocation(c, b.barberId);
    await editBooking(c.env, id, b, c.get('admin').adminId);
    if (b.note === undefined) return c.json(await getBooking(c.env, id));
  }
  // O cerere se acceptă (cu mesaj la client) sau se refuză; nu se poate marca direct încheiată sau neprezentare.
  if (cur.status === 'requested' && b.status === 'confirmed') return c.json(await acceptRequest(c.env, id, c.get('admin').adminId));
  if (cur.status === 'requested' && b.status) throw new HttpError(409, 'booking_requested');
  // O programare anulată (sau o cerere refuzată / expirată) nu se reînvie: ora ei poate fi deja luată de altcineva.
  if (cur.status === 'cancelled' && b.status) throw new HttpError(409, 'booking_cancelled');
  const v: Record<string, unknown> = {};
  if (b.status && b.status !== cur.status) {
    if (!['confirmed', 'completed', 'no_show'].includes(b.status)) throw new HttpError(400, 'invalid_status');
    // Încheiată se marchează doar din „Încasează” (cu plata); o tunsoare încheiată se redeschide doar cu „Anulează confirmarea plății”.
    if (b.status === 'completed') throw new HttpError(409, 'use_checkout');
    if (cur.status === 'completed') throw new HttpError(409, 'booking_completed');
    if (b.status === 'confirmed') {
      // „Readu la confirmată” după „Nu a venit”: doar dacă ora n-a fost luată între timp de altcineva.
      const r = await c.env.DB.prepare(
        `UPDATE bookings SET status = 'confirmed' WHERE id = ? AND status = 'no_show'
         AND NOT EXISTS (SELECT 1 FROM bookings o WHERE o.id != ?1 AND o.barber_id = ? AND o.status IN ${HOLDS_SLOT} AND o.starts_at < ? AND o.ends_at > ?)`,
      )
        .bind(id, cur.barberId, cur.end, cur.start)
        .run();
      if (!r.meta.changes) throw new HttpError(409, 'slot_unavailable');
    } else v.status = b.status;
    await logBookingEvent(c.env, id, b.status === 'no_show' ? 'no_show' : 'reopened', {}, c.get('admin').adminId);
  }
  if (b.note !== undefined) v.note = String(b.note).slice(0, 500);
  // Numele clientului fără programare (walk-in) se poate scrie sau schimba după.
  if (b.walkinName !== undefined && cur.walkIn) v.walkin_name = String(b.walkinName ?? '').trim().slice(0, 80);
  await update(c.env.DB, 'bookings', id, v);
  return c.json(await getBooking(c.env, id));
});

/**
 * Istoricul programării, pentru taburile Jurnal / Plăți / Notificări din panoul programării:
 * jurnalul (creată, acceptată, mutată, încheiată, anulată…), plățile (la salon, online, returnări, cererea de plată) și mesajele trimise clientului.
 */
adminRoutes.get('/bookings/:id/activity', async (c) => {
  const cur = await bookingForStaff(c);
  const row = (await c.env.DB.prepare(
    `SELECT b.created_at, b.source, b.completed_at, b.completed_by, b.cancelled_at, b.cancelled_by, b.cancelled_by_admin,
       b.request_outcome, b.request_answered_at, b.request_answered_by, b.pay_requested_at, b.pay_requested_by, b.pay_request_bani,
       b.payment, b.paid_bani, b.pay_method, b.tip_bani, b.gift_bani FROM bookings b WHERE b.id = ?`,
  )
    .bind(cur.id)
    .first<Record<string, string | number | null>>())!;
  const [events, online, msgs, admins] = await Promise.all([
    c.env.DB.prepare('SELECT kind, detail, admin_id, created_at FROM booking_events WHERE booking_id = ? ORDER BY id').bind(cur.id).all<{ kind: string; detail: string; admin_id: string | null; created_at: string }>(),
    c.env.DB.prepare(`SELECT amount_bani, status, note, created_at, refunded_at FROM online_payments WHERE kind = 'booking' AND ref = ? ORDER BY created_at`)
      .bind(cur.id)
      .all<{ amount_bani: number; status: string; note: string; created_at: string; refunded_at: string | null }>(),
    c.env.DB.prepare('SELECT channel, kind, status, error, created_at FROM message_log WHERE booking_id = ? ORDER BY id').bind(cur.id).all<{ channel: string; kind: string; status: string; error: string | null; created_at: string }>(),
    c.env.DB.prepare('SELECT id, name, email FROM admins').all<{ id: string; name: string | null; email: string }>(),
  ]);
  const who = (id: unknown) => {
    if (!id) return null;
    const a = admins.results.find((x) => x.id === id);
    return a ? a.name || a.email : null;
  };
  const log: Array<{ at: string; kind: string; by: string | null; detail?: Record<string, unknown> }> = [];
  const add = (at: unknown, kind: string, by: unknown = null, detail?: Record<string, unknown>) => {
    if (at) log.push({ at: String(at), kind, by: who(by), ...(detail && { detail }) });
  };
  add(row.created_at, 'created', null, { source: row.source });
  if (row.request_outcome === 'accepted') add(row.request_answered_at, 'accepted', row.request_answered_by);
  if (row.request_outcome === 'expired') add(row.request_answered_at || row.cancelled_at, 'expired');
  for (const e of events.results) {
    let detail: Record<string, unknown> = {};
    try {
      detail = JSON.parse(e.detail);
    } catch {
      /* jurnal vechi fără detalii */
    }
    add(e.created_at, e.kind, e.admin_id, detail);
  }
  if (row.pay_requested_at) add(row.pay_requested_at, 'pay_requested', row.pay_requested_by, { amount: Number(row.pay_request_bani ?? 0) / 100 });
  if (row.completed_at) add(row.completed_at, 'completed', row.completed_by, { payment: row.payment });
  if (row.cancelled_at && row.request_outcome !== 'expired') {
    add(row.cancelled_at, row.request_outcome === 'refused' ? 'refused' : 'cancelled', row.cancelled_by_admin, { by: row.cancelled_by });
  }
  for (const m of msgs.results) if (m.kind === 'review' && m.status === 'sent') add(m.created_at, 'review_sent');
  log.sort((a, b) => a.at.localeCompare(b.at));

  const payments: Array<{ at: string; kind: string; amount: number | null; method?: string | null; tip?: number | null; gift?: number | null; status?: string; note?: string }> = [];
  if (row.payment === 'subscription') payments.push({ at: String(row.completed_at), kind: 'subscription', amount: null });
  else if (row.payment === 'paid' && row.pay_method !== 'app' && row.pay_method !== 'online') {
    payments.push({
      at: String(row.completed_at),
      kind: 'salon',
      amount: Number(row.paid_bani ?? 0) / 100,
      method: (row.pay_method as string | null) ?? 'cash',
      tip: row.tip_bani ? Number(row.tip_bani) / 100 : null,
      gift: row.gift_bani ? Number(row.gift_bani) / 100 : null,
    });
  }
  if (row.pay_requested_at) payments.push({ at: String(row.pay_requested_at), kind: 'request', amount: Number(row.pay_request_bani ?? 0) / 100 || null, status: cur.payDue ? 'open' : 'closed' });
  for (const p of online.results) {
    payments.push({ at: p.created_at, kind: 'online', amount: p.amount_bani / 100, status: p.status, note: p.note });
    if (p.refunded_at) payments.push({ at: p.refunded_at, kind: 'refund', amount: p.amount_bani / 100, note: p.note });
  }
  payments.sort((a, b) => a.at.localeCompare(b.at));
  return c.json({
    // Linkul programării pentru client (pagina /b/…): ce, când, cu cine și unde.
    link: `${publicBase(c.env, c.req.url)}/b/${cur.id}`,
    log,
    payments,
    messages: msgs.results.map((m) => ({ at: m.created_at, kind: m.kind, channel: m.channel, status: m.status, error: m.error })),
  });
});

/** Ce trebuie la confirmarea tunsorii: prețul, abonamentul care o poate acoperi și bonusurile active ale clientului. */
adminRoutes.get('/bookings/:id/checkout', async (c) => {
  const cur = await bookingForStaff(c);
  const bonuses = (await getBonuses(c.env, cur.clientId, false)).filter((b) => b.status === 'active');
  return c.json({
    booking: cur,
    subscription: await usableSubscription(c.env, cur.clientId, cur.serviceId, undefined, cur.barberId),
    bonuses,
  });
});

/** Cererile de programare care așteaptă răspuns (clopoțelul din panou). Frizerul le vede doar pe ale lui. */
adminRoutes.get('/bookings/requests', async (c) => {
  need(c, 'bookings_manage');
  const [pending, late] = await Promise.all([pendingRequests(c.env, ownBarber(c)), recentLate(c.env, ownBarber(c))]);
  const items = await localizeBookings(c.env, c.req.query('lang'), pending.filter((x) => inScope(c, x)));
  // „Întârzii”: clienții care au anunțat din aplicație că ajung mai târziu (mesaj și sunet în panou, ca la cereri).
  const lateItems = await localizeBookings(c.env, c.req.query('lang'), late.filter((x) => inScope(c, x)));
  return c.json({ count: items.length, items, late: lateItems });
});

/** Acceptă cererea: devine confirmată și clientul primește confirmarea. */
/** `{ payRequest: true }`: acceptă și îi cere clientului plata în aplicație (prețul programării). */
adminRoutes.post('/bookings/:id/accept', async (c) => {
  const cur = await bookingForStaff(c);
  const b = await c.req.json<{ payRequest?: boolean }>().catch(() => ({}) as { payRequest?: boolean });
  const accepted = await acceptRequest(c.env, cur.id, c.get('admin').adminId);
  if (!b.payRequest) return c.json(accepted);
  const r = await sendPayRequest(c.env, cur.id, c.get('admin').adminId, null, publicBase(c.env, c.req.url));
  return c.json({ ...r.booking, sent: r.sent });
});

/** Refuză cererea, cu un motiv opțional pe care îl primește clientul. */
adminRoutes.post('/bookings/:id/refuse', async (c) => {
  const cur = await bookingForStaff(c);
  const b = await c.req.json<{ reason?: string }>().catch(() => ({}) as { reason?: string });
  return c.json(await refuseRequest(c.env, cur.id, c.get('admin').adminId, String(b.reason ?? '')));
});

// --- Lista de așteptare ---

/** GET /waitlist?from=AAAA-LL-ZZ&to=…&all=1 — înscrierile pe zile; implicit doar cele deschise. Frizerul vede lista lui și „orice frizer”. */
adminRoutes.get('/waitlist', async (c) => {
  const q = c.req.query();
  return c.json(await adminWaitlist(c.env, { from: q.from, to: q.to, all: q.all === '1', barberId: ownBarber(c) }));
});

adminRoutes.delete('/waitlist/:id', async (c) => {
  need(c, 'bookings_manage');
  await removeWaitlist(c.env, c.req.param('id')!, 'staff', { barberId: ownBarber(c) });
  return c.json({ ok: true });
});

/** Programările trecute care n-au fost închise (încheiată / nu a venit / anulată). Frizerul le vede doar pe ale lui. */
adminRoutes.get('/bookings/unclosed', async (c) => {
  const scoped = ownBarber(c);
  const r = await c.env.DB.prepare(
    `${BOOKING_SELECT} WHERE b.status = 'confirmed' AND b.ends_at < ? AND b.starts_at > ? ${scoped ? 'AND b.barber_id = ?' : ''} ORDER BY b.starts_at DESC LIMIT 200`,
  )
    .bind(...(scoped ? [iso(new Date()), iso(new Date(Date.now() - 90 * 86_400_000)), scoped] : [iso(new Date()), iso(new Date(Date.now() - 90 * 86_400_000))]))
    .all<BookingRow>();
  return c.json(await localizeBookings(c.env, c.req.query('lang'), r.results.map(booking).filter((x) => inScope(c, x))));
});

/** Frizerul confirmă tunsoarea: `{ payment: 'paid', amount }` sau `{ payment: 'subscription' }`, opțional `bonusId`. */
adminRoutes.post('/bookings/:id/complete', async (c) => {
  const cur = await bookingForStaff(c);
  const b = await c.req.json<Parameters<typeof completeBooking>[2]>();
  await completeBooking(c.env, cur.id, b, c.get('admin').adminId);
  // „Cere plata în aplicație”: încheiată acum, iar clientul primește cererea de plată pentru suma rămasă.
  if (b.payMethod === 'app' && b.payment === 'paid') {
    const after = await c.env.DB.prepare('SELECT paid_bani FROM bookings WHERE id = ?').bind(cur.id).first<{ paid_bani: number | null }>();
    const r = await sendPayRequest(c.env, cur.id, c.get('admin').adminId, (after?.paid_bani ?? 0) / 100, publicBase(c.env, c.req.url));
    return c.json({ ...r.booking, sent: r.sent });
  }
  return c.json(await getBooking(c.env, cur.id));
});

/** Cere plata în aplicație: `{ amount? }` în lei (implicit suma de la încheiere sau prețul). Clientul primește mesajul și vede „Plătește acum”. */
adminRoutes.post('/bookings/:id/pay-request', async (c) => {
  const cur = await bookingForStaff(c);
  const b = await c.req.json<{ amount?: number | null }>().catch(() => ({}) as { amount?: number | null });
  const r = await sendPayRequest(c.env, cur.id, c.get('admin').adminId, b.amount, publicBase(c.env, c.req.url));
  return c.json({ ...r.booking, sent: r.sent });
});

/** Retrage cererea de plată; încheiată cu „plata în aplicație”, `payMethod` spune cum a plătit totuși la salon (numerar implicit). */
adminRoutes.delete('/bookings/:id/pay-request', async (c) => {
  const cur = await bookingForStaff(c);
  const b = await c.req.json<{ payMethod?: string }>().catch(() => ({}) as { payMethod?: string });
  return c.json(await cancelPayRequest(c.env, cur.id, payMethodOf(b.payMethod)));
});

/** Anulează confirmarea plății (doar proprietarul). */
adminRoutes.delete('/bookings/:id/complete', ownerOnly, async (c) => {
  await undoCompletion(c.env, c.req.param('id')!);
  await logBookingEvent(c.env, c.req.param('id')!, 'uncompleted', {}, c.get('admin').adminId);
  return c.json(await getBooking(c.env, c.req.param('id')!));
});

/**
 * Cerere de recenzie Google după o tunsoare încheiată: SMS (și push, dacă are aplicația) cu linkul recenziei.
 * O singură cerere pe programare, ca să nu deranjăm clientul.
 */
adminRoutes.post('/bookings/:id/review-request', async (c) => {
  const cur = await bookingForStaff(c);
  if (cur.status !== 'completed') throw new HttpError(409, 'review_not_completed');
  const { links } = await getAutomations(c.env);
  if (!links.googleReviewUrl) throw new HttpError(400, 'review_link_missing');
  // Un dublu-clic (sau doi oameni odată) nu trimite cererea de două ori: o singură trimitere odată pe programare.
  if (!(await tryLock(c.env, `review:${cur.id}`, 60_000))) throw new HttpError(409, 'review_in_progress');
  let r;
  try {
    const sent = await c.env.DB.prepare(`SELECT 1 FROM message_log WHERE kind = 'review' AND booking_id = ? AND status = 'sent' LIMIT 1`).bind(cur.id).first();
    if (sent) throw new HttpError(409, 'review_already_sent');
    r = await sendTemplate(c.env, 'review', cur.clientId, { servicename: cur.serviceName ?? '', barbername: cur.barberName ?? '', datetime: '', reviewlink: links.googleReviewUrl }, {
      bookingId: cur.id,
      data: { url: links.googleReviewUrl },
    });
  } finally {
    await unlock(c.env, `review:${cur.id}`);
  }
  if (r.off) throw new HttpError(400, 'review_off');
  if (!r.sms && !r.push && !r.email) throw new HttpError(500, 'send_failed');
  return c.json({ ok: true, sms: r.sms, push: r.push, email: r.email });
});

async function bookingForStaff(c: Context<AppEnv>) {
  need(c, 'bookings_manage');
  const cur = await getBooking(c.env, c.req.param('id')!);
  if (!cur || !inScope(c, cur)) throw new HttpError(404, 'not_found');
  return cur;
}

/** Programarea e în ce poate lucra contul: a frizerului lui (fără „bookings_all”) și din locația lui (administratorul de locație). */
function inScope(c: Context<AppEnv>, b: { barberId: string; locationId?: string | null }) {
  const barber = ownBarber(c);
  const loc = ownLocation(c);
  return (!barber || b.barberId === barber) && (!loc || b.locationId === loc);
}

// --- Abonamente ---

/** Planurile, cu câți clienți au reînnoirea automată pornită pe fiecare (`renewing`), ca la scoaterea de la vânzare să se poată alege ce se întâmplă cu ei. */
adminRoutes.get('/plans', async (c) => {
  const [plans, rec] = await Promise.all([
    withTranslations(c.env, await getPlans(c.env, true), ['name', 'description']),
    c.env.DB.prepare(`SELECT plan_id, count(*) AS n FROM recurring_subs WHERE status != 'ended' AND auto_renew = 1 GROUP BY plan_id`).all<{ plan_id: string; n: number }>(),
  ]);
  const n = new Map(rec.results.map((r) => [r.plan_id, r.n]));
  return c.json(plans.map((p) => ({ ...p, renewing: n.get(p.id) ?? 0 })));
});

adminRoutes.post('/plans', ownerOnly, async (c) => {
  const body = await c.req.json<PlanInput & { translations?: ManualTr }>();
  const v = planValues(body, false);
  const id = newId('pl');
  const keys = Object.keys(v);
  await c.env.DB.prepare(`INSERT INTO plans (id, ${keys.join(', ')}) VALUES (?, ${keys.map(() => '?').join(', ')})`)
    .bind(id, ...Object.values(v))
    .run();
  await saveTranslations(c.env, { name: { ro: v.name as string }, description: { ro: v.description as string } }, body.translations);
  return c.json({ id }, 201);
});

/**
 * Editează un plan. Scos de la vânzare (`active: false`), abonații cu reînnoire automată continuă să plătească și să primească perioade noi,
 * afară de cazul în care proprietarul trimite și `stopRenewals: true`: atunci reînnoirile se opresc (perioada plătită rămâne valabilă).
 */
adminRoutes.patch('/plans/:id', ownerOnly, async (c) => {
  const body = await c.req.json<PlanInput & { translations?: ManualTr; stopRenewals?: boolean }>();
  const prev = await c.env.DB.prepare('SELECT name, description FROM plans WHERE id = ?').bind(c.req.param('id')!).first<{ name: string; description: string }>();
  await update(c.env.DB, 'plans', c.req.param('id')!, planValues(body, true));
  const cur = await c.env.DB.prepare('SELECT name, description FROM plans WHERE id = ?').bind(c.req.param('id')!).first<{ name: string; description: string }>();
  if (cur) await saveTranslations(c.env, { name: { ro: cur.name, prev: prev?.name }, description: { ro: cur.description, prev: prev?.description } }, body.translations);
  const stoppedRenewals = body.stopRenewals === true && body.active === false ? await stopPlanRenewals(c.env, c.req.param('id')!, c.get('admin').adminId) : 0;
  return c.json({ ok: true, stoppedRenewals });
});

adminRoutes.delete('/plans/:id', ownerOnly, async (c) => {
  await c.env.DB.prepare('DELETE FROM plans WHERE id = ?').bind(c.req.param('id')!).run();
  return c.json({ ok: true });
});

/** Abonamentele vândute (cu dreptul „clients”); `?all=1` include și cele expirate sau anulate. */
adminRoutes.get('/subscriptions', async (c) => {
  need(c, 'clients');
  const all = c.req.query('all') === '1';
  const r = await c.env.DB.prepare(
    `SELECT s.*, a.name AS created_by_name, cl.name AS client_name, cl.phone AS client_phone, ${RENEWAL_COLS} FROM subscriptions s
     JOIN clients cl ON cl.id = s.client_id LEFT JOIN admins a ON a.id = s.created_by ${RENEWAL_JOIN}
     ${all ? '' : `WHERE s.status = 'active' AND s.ends_at > ?`} ORDER BY s.ends_at ${all ? 'DESC' : ''} LIMIT 500`,
  )
    .bind(...(all ? [] : [iso(new Date())]))
    .all<Parameters<typeof subscription>[0] & { client_name: string; client_phone: string }>();
  const used = await usedByService(c.env, r.results.filter((x) => x.items).map((x) => x.id));
  return c.json(r.results.map((x) => ({ ...subscription(x, used.get(x.id)), client: { id: x.client_id, name: x.client_name, phone: x.client_phone } })));
});

/** Activează un abonament plătit la salon (frizerul clientului sau adminul). */
adminRoutes.post('/clients/:id/subscriptions', async (c) => {
  const id = c.req.param('id')!;
  await needClient(c, id);
  const b = await c.req.json<{ planId?: string; note?: string; gift?: boolean; payMethod?: string }>();
  if (!b.planId) throw new HttpError(400, 'invalid_body');
  // Doar proprietarul oferă pachete cadou.
  if (b.gift && !c.get('admin').owner) throw new HttpError(403, 'owner_only');
  const note = String(b.note ?? '').trim() || (b.gift ? 'Cadou' : '');
  const sid = await activateSubscription(c.env, id, b.planId, c.get('admin').adminId, note, !!b.gift);
  if (!b.gift) await c.env.DB.prepare('UPDATE subscriptions SET pay_method = ? WHERE id = ?').bind(payMethodOf(b.payMethod), sid).run();
  return c.json({ id: sid }, 201);
});

/** Setările abonamentului personalizat (reduceri pe număr de vizite, limite, durată, servicii). */
adminRoutes.get('/custom-sub', async (c) => c.json(await getCustomSubSettings(c.env)));
// Campania de sezon (Crăciun, Paște...): banner + pop-up în aplicație și pe site, între două zile.
adminRoutes.get('/season-campaign', async (c) => c.json(await getSeasonCampaign(c.env)));
adminRoutes.put('/season-campaign', ownerOnly, async (c) => c.json(await saveSeasonCampaign(c.env, await c.req.json<Partial<SeasonCampaign>>())));

// Tombola săptămânală (Marketing → Tombola săptămânii): doar proprietarul extrage și schimbă setările.
adminRoutes.get('/raffle', ownerOnly, async (c) => c.json({ ...(await raffleWeek(c.env, c.req.query('week'))), rules: await raffleRules(c.env) }));
adminRoutes.put('/raffle', ownerOnly, async (c) => {
  const s = await saveRaffleSettings(c.env, await c.req.json<Partial<RaffleSettings>>());
  return c.json({ settings: s, rules: await raffleRules(c.env, s) });
});
adminRoutes.post('/raffle/draw', ownerOnly, async (c) => c.json(await drawWinner(c.env, c.get('admin').adminId, await c.req.json<{ week?: unknown; prize?: unknown }>()), 201));
adminRoutes.delete('/raffle/draws/:id', ownerOnly, async (c) => {
  await cancelDraw(c.env, c.req.param('id')!);
  return c.json({ ok: true });
});
adminRoutes.put('/custom-sub', ownerOnly, async (c) => c.json(await saveCustomSubSettings(c.env, await c.req.json<Partial<CustomSubSettings>>())));
/** Prețul unei combinații, pentru panou (merge și cu abonamentul personalizat oprit în aplicație). */
adminRoutes.post('/custom-sub/quote', async (c) => {
  const b = await c.req.json<{ items?: unknown; barberId?: string | null }>();
  const q = await quoteCustom(c.env, b.items, undefined, b.barberId);
  return c.json({ items: q.lines, visits: q.visits, discount: q.pct, fullPrice: q.fullBani / 100, price: q.priceBani / 100, periodDays: q.periodDays, name: q.name, barberId: q.barberId });
});

/** Activează un abonament personalizat plătit la salon: `{ items: [{ serviceId, qty }], payMethod, note }`. */
adminRoutes.post('/clients/:id/custom-sub', async (c) => {
  const id = c.req.param('id')!;
  await needClient(c, id);
  const b = await c.req.json<{ items?: unknown; note?: string; payMethod?: string; barberId?: string | null }>();
  const q = await quoteCustom(c.env, b.items, undefined, b.barberId);
  const planId = await ensureCustomPlan(c.env, q);
  const sid = await activateSubscription(c.env, id, planId, c.get('admin').adminId, String(b.note ?? '').trim(), false, { anyPlan: true });
  await c.env.DB.prepare('UPDATE subscriptions SET pay_method = ? WHERE id = ?').bind(payMethodOf(b.payMethod), sid).run();
  return c.json({ id: sid, price: q.priceBani / 100 }, 201);
});

/**
 * Oprește (`{ on: false }`) sau repornește (`{ on: true }`) reînnoirea automată cu cardul (doar proprietarul).
 * Repornirea merge cât abonamentul Stripe încă există; încheiat, doar clientul îl poate porni din nou din aplicație (cu cardul lui).
 */
adminRoutes.post('/subscriptions/:id/renewal', ownerOnly, async (c) => {
  const b = await c.req.json<{ on?: boolean }>();
  if (typeof b.on !== 'boolean') throw new HttpError(400, 'invalid_body');
  return c.json(await setRenewal(c.env, c.req.param('id')!, b.on, { adminId: c.get('admin').adminId }));
});

/** Anulează un abonament (doar proprietarul). Cu plată recurentă, se oprește și abonamentul din Stripe (fără alte plăți). */
adminRoutes.patch('/subscriptions/:id', ownerOnly, async (c) => {
  const b = await c.req.json<{ status?: string }>();
  if (b.status !== 'cancelled') throw new HttpError(400, 'invalid_status');
  const id = c.req.param('id')!;
  const r = await c.env.DB.prepare(`UPDATE subscriptions SET status = 'cancelled', cancelled_at = ? WHERE id = ? AND status = 'active'`)
    .bind(iso(new Date()), id)
    .run();
  // Cumpărat online: nefolosit, banii rămân sold în contul clientului; cu tunsori folosite, plata apare „de returnat” (decizi tu cât).
  if (r.meta.changes) {
    const sub = await c.env.DB.prepare('SELECT id, cuts_used, price_bani, items, barber_id FROM subscriptions WHERE id = ?')
      .bind(id)
      .first<{ id: string; cuts_used: number; price_bani: number; items: string | null; barber_id: string | null }>();
    const used = sub?.cuts_used ?? 0;
    // Nimic nu se returnează singur. Nefolosit: toată plata rămâne sold. Folosit: abonamentul fix nu lasă sold (banii rămân la salon);
    // cel personalizat lasă sold doar plătit minus vizitele folosite socotite la preț întreg (fără reducere).
    const left = !used ? 'all' : sub?.items ? await customRefundBani(c.env, sub) : 0;
    const why = !used ? 'Abonament anulat' : sub?.items ? `Abonament personalizat anulat după ${used} vizite (vizitele folosite socotite la preț întreg)` : `Abonament anulat după ${used} tunsori folosite`;
    await creditOrFlag(c.env, 'sub', id, why, left);
    await stopRecurringFor(c.env, id, c.get('admin').adminId);
  }
  return c.json({ ok: true });
});

// --- Clienți ---

// D1 (Cloudflare) refuză tiparele LIKE mai lungi de 50 de octeți („LIKE or GLOB pattern too complex”).
// Scoatem % și _ (ar fi caractere speciale) și tăiem textul ca tiparul `%...%` să rămână sub limită.
const LIKE_MAX_BYTES = 48;
function likePattern(s: string): string {
  let t = s.replace(/[%_\\]/g, '').trim();
  const enc = new TextEncoder();
  while (t && enc.encode(t).length > LIKE_MAX_BYTES) t = t.slice(0, -1);
  return `%${t}%`;
}

adminRoutes.get('/clients', async (c) => {
  need(c, 'clients');
  const q = (c.req.query('q') ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const like = likePattern(q);
  // Numele se caută pe cuvinte (oricare ordine): „Ion Popescu” găsește și „Popescu Ion”.
  const words = q
    .replace(/[%_\\]/g, '')
    .split(' ')
    .filter(Boolean)
    .slice(0, 4);
  const nameCond = words.length ? words.map(() => 'c.name LIKE ?').join(' AND ') : 'c.name LIKE ?';
  const nameArgs = words.length ? words.map(likePattern) : [like];
  // Fără dreptul „contacts” nu se vede lista clienților, doar potrivirile la ce scrii (de ex. la programare).
  if (!c.get('admin').perms.contacts && q.length < 2) return c.json([]);
  if (q && !c.get('admin').perms.contacts) {
    // Fără dreptul „contacts”: după nume, sau după numărul de telefon complet (nu după bucăți din el).
    const digits = q.replace(/[^\d+]/g, '');
    let phone: string | null = null;
    if (digits.length >= 9 && /^[\d+\s().-]+$/.test(q)) {
      try {
        phone = normalizePhone(q);
      } catch {
        phone = null;
      }
    }
    const r = await c.env.DB.prepare(
      `SELECT c.*,
         (SELECT count(*) FROM bookings WHERE client_id = c.id AND status IN ('confirmed','completed')) AS visits,
         (SELECT max(starts_at) FROM bookings WHERE client_id = c.id AND status IN ('confirmed','completed')) AS last_visit
       FROM clients c WHERE c.deleted_at IS NULL AND ${phone ? 'c.phone = ?' : `(${nameCond})`} ORDER BY c.created_at DESC LIMIT 100`,
    )
      .bind(...(phone ? [phone] : nameArgs))
      .all<ClientRow & { visits: number; last_visit: string | null }>();
    return c.json(r.results.map((x) => ({ ...client(x), visits: x.visits, lastVisit: x.last_visit, blocked: !!x.blocked_at })));
  }
  const r = await c.env.DB.prepare(
    `SELECT c.*,
       (SELECT count(*) FROM bookings WHERE client_id = c.id AND status IN ('confirmed','completed')) AS visits,
       (SELECT max(starts_at) FROM bookings WHERE client_id = c.id AND status IN ('confirmed','completed')) AS last_visit
     FROM clients c WHERE c.deleted_at IS NULL ${q ? `AND ((${nameCond}) OR c.phone LIKE ? OR replace(c.phone, '+40', '0') LIKE ? OR c.email LIKE ?)` : ''}
     ORDER BY c.created_at DESC LIMIT 500`,
  )
    .bind(
      ...(q
        ? [
            ...nameArgs,
            likePattern(q.replace(/[^\d+]/g, '') || q),
            likePattern(q.replace(/[^\d]/g, '') || q),
            like,
          ]
        : []),
    )
    .all<ClientRow & { visits: number; last_visit: string | null }>();
  return c.json(r.results.map((x) => ({ ...client(x), visits: x.visits, lastVisit: x.last_visit, blocked: !!x.blocked_at })));
});

// Lista de clienți ca în Barberly (clasament, etichete, statistici). Doar cu dreptul de a vedea datele de contact:
// fără el, frizerul caută clientul doar la programare.
adminRoutes.get('/clients/list', async (c) => {
  need(c, 'clients');
  need(c, 'contacts');
  const qs = (k: string) => c.req.query(k) ?? '';
  const segment = (SEGMENTS as readonly string[]).includes(qs('segment')) ? (qs('segment') as Segment) : 'all';
  const sort = (SORTS as readonly string[]).includes(qs('sort')) ? (qs('sort') as Sort) : 'rank';
  const now = new Date();
  const items = await clientStats(c.env, now, ownLocation(c));
  const res = filterClients(
    items,
    {
      segment,
      sort,
      barberId: qs('barber') || null,
      q: qs('q').trim().slice(0, 80),
      offset: Math.max(0, Math.floor(Number(qs('offset')) || 0)),
      limit: Math.min(200, Math.max(1, Math.floor(Number(qs('limit')) || 50))),
    },
    localDay(c.env.TIMEZONE || 'Europe/Bucharest', now),
  );
  return c.json(res);
});

// Client nou adăugat de mână din panou (butonul „+”). Ofertele rămân oprite până își dă singur acordul.
adminRoutes.post('/clients', async (c) => {
  need(c, 'clients');
  need(c, 'contacts');
  const b = await c.req.json<{ name?: unknown; phone?: unknown; email?: unknown; birthDate?: unknown; notes?: unknown }>();
  const phone = normalizePhone(String(b.phone ?? ''));
  const name = String(b.name ?? '').trim().slice(0, 80);
  if (!name) throw new HttpError(400, 'name_required');
  let email: string | null = String(b.email ?? '').trim().toLowerCase().slice(0, 120) || null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'invalid_email');
  const birth = b.birthDate ? parseBirthDate(String(b.birthDate)) : null;
  const ex = await c.env.DB.prepare('SELECT id, deleted_at FROM clients WHERE phone = ?').bind(phone).first<{ id: string; deleted_at: string | null }>();
  if (ex) throw new HttpError(409, ex.deleted_at ? 'client_deleted' : 'client_exists');
  // Numărul a fost îmbinat într-o fișă (Posibile duplicate): clientul există deja.
  if (await clientIdByPhone(c.env, phone)) throw new HttpError(409, 'client_exists');
  const id = newId('cl');
  await c.env.DB.prepare('INSERT INTO clients (id, phone, name, email, birth_date, notes, marketing_push, marketing_email, marketing_sms) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0)')
    .bind(id, phone, name, email, birth, String(b.notes ?? '').trim().slice(0, 2000))
    .run();
  return c.json({ id }, 201);
});

// Importul și exportul bazei de clienți: doar proprietarul (nici administratorul de locație).
adminRoutes.get('/clients.csv', ownerOnly, async (c) => {
  return c.body(await clientsCsv(c.env), 200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="clienti-tafbarbers-${iso(new Date()).slice(0, 10)}.csv"`,
  });
});

// Importul și exportul bazei de clienți: doar proprietarul (nici administratorul de locație).
adminRoutes.get('/clients.xlsx', ownerOnly, async (c) => {
  const name = `clienti-tafbarbers-${iso(new Date()).slice(0, 10)}`;
  return new Response(xlsx('Clienți', await clientsCells(c.env)), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${name}.xlsx"`,
    },
  });
});

/**
 * Import de clienți dintr-un tabel (Excel/CSV citit în panou). Telefonul e cheia: un număr care există deja
 * nu dublează clientul, doar completează ce lipsea (nume, e-mail, zi de naștere). Ofertele rămân oprite:
 * acordul de marketing îl dă doar clientul (GDPR).
 */
// Importul și exportul bazei de clienți: doar proprietarul (nici administratorul de locație).
adminRoutes.post('/clients/import', ownerOnly, async (c) => {
  const b = await c.req.json<{ rows?: Array<{ name?: unknown; phone?: unknown; email?: unknown; birthDate?: unknown; notes?: unknown; history?: Record<string, unknown> }>; offset?: unknown }>();
  const rows = Array.isArray(b.rows) ? b.rows : [];
  if (!rows.length) throw new HttpError(400, 'import_empty');
  // Panoul trimite fișierul pe bucăți (D1 are o limită de interogări pe cerere); `offset` = rândul de la care începe bucata.
  if (rows.length > 80) throw new HttpError(400, 'import_too_big');
  const offset = Math.max(0, Math.floor(Number(b.offset) || 0));
  const str = (v: unknown, max: number) => (v === null || v === undefined ? '' : String(v).trim().slice(0, max));
  const res = { created: 0, updated: 0, unchanged: 0, skipped: [] as Array<{ row: number; reason: string }> };
  const phoneOf = (v: unknown) => {
    try {
      return normalizePhone(str(v, 40));
    } catch {
      return null;
    }
  };
  // Clienții existenți cu telefoanele din bucată, dintr-o singură interogare.
  const phones = [...new Set(rows.map((r) => phoneOf(r?.phone)).filter((p): p is string => !!p))];
  type Existing = { id: string; phone: string; name: string; email: string | null; birth_date: string | null; notes: string; deleted_at: string | null };
  const existing = new Map<string, Existing>();
  if (phones.length) {
    const r = await c.env.DB.prepare(`SELECT id, phone, name, email, birth_date, notes, deleted_at FROM clients WHERE phone IN (${phones.map(() => '?').join(',')})`)
      .bind(...phones)
      .all<Existing>();
    for (const x of r.results) existing.set(x.phone, x);
  }
  // Numere îmbinate în altă fișă (Posibile duplicate): nu se mai face fișă nouă, iar istoricul fișei păstrate nu se suprascrie.
  const merged = new Set<string>();
  const loose = phones.filter((p) => !existing.has(p));
  if (loose.length) {
    const r = await c.env.DB.prepare(`SELECT phone FROM client_phones WHERE phone IN (${loose.map(() => '?').join(',')})`).bind(...loose).all<{ phone: string }>();
    for (const x of r.results) merged.add(x.phone);
  }
  const seen = new Set<string>();
  const stmts: D1PreparedStatement[] = [];
  // Istoricul din Barberly (vizite, sume, anulări...): se scrie peste cel importat înainte, ca reimportul să-l actualizeze.
  const barbers = (await c.env.DB.prepare('SELECT id, name FROM barbers').all<{ id: string; name: string }>()).results;
  const num = (v: unknown) => {
    const n = Number(String(v ?? '').replace(/\s/g, '').replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };
  const day = (v: unknown) => {
    const t = str(v, 30).replace(/[/.]/g, '-');
    const dmy = /^(\d{1,2})-(\d{1,2})-(\d{4})/.exec(t);
    const ymd = dmy ? `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}` : /^\d{4}-\d{2}-\d{2}/.exec(t)?.[0];
    return ymd && !Number.isNaN(Date.parse(ymd)) ? `${ymd}T10:00:00Z` : null;
  };
  const history = (h: Record<string, unknown> | undefined) => {
    if (!h || typeof h !== 'object') return null;
    const bn = str(h.barber, 80).toLowerCase();
    const barber = bn ? barbers.find((x) => x.name.toLowerCase() === bn || x.name.toLowerCase().split(' ')[0] === bn) : undefined;
    return {
      hist_visits: Math.round(num(h.visits)),
      hist_spent_bani: Math.round(num(h.spent) * 100),
      hist_cancelled: Math.round(num(h.cancelled)),
      hist_cancelled_bani: Math.round(num(h.cancelledAmount) * 100),
      hist_noshows: Math.round(num(h.noShows)),
      hist_noshow_bani: Math.round(num(h.noShowAmount) * 100),
      hist_first_visit: day(h.firstVisit),
      hist_last_visit: day(h.lastVisit),
      ...(barber && { preferred_barber_id: barber.id }),
    };
  };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] ?? {};
    const row = offset + i + 1;
    const phone = phoneOf(r.phone);
    if (!phone) {
      res.skipped.push({ row, reason: str(r.phone, 40) ? 'telefon invalid' : 'fără telefon' });
      continue;
    }
    if (seen.has(phone)) {
      res.skipped.push({ row, reason: 'telefon repetat în fișier' });
      continue;
    }
    seen.add(phone);
    let email: string | null = str(r.email, 120).toLowerCase() || null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) email = null;
    let birth: string | null = null;
    const rawBirth = str(r.birthDate, 20).replace(/[/.]/g, '-');
    const dmy = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(rawBirth);
    try {
      birth = rawBirth ? parseBirthDate(dmy ? `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}` : rawBirth) : null;
    } catch {
      birth = null;
    }
    const name = str(r.name, 80);
    const notes = str(r.notes, 2000);
    const ex = existing.get(phone);
    if (!ex && merged.has(phone)) {
      res.skipped.push({ row, reason: 'numărul a fost îmbinat în altă fișă (Posibile duplicate)' });
      continue;
    }
    const hist = history(r.history);
    if (!ex) {
      const extra = { ...hist } as Record<string, unknown>;
      const ek = Object.keys(extra);
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO clients (id, phone, name, email, birth_date, notes, marketing_push, marketing_email, marketing_sms${ek.map((k) => `, ${k}`).join('')}) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0${ek.map(() => ', ?').join('')})`,
        ).bind(newId('cl'), phone, name, email, birth, notes, ...ek.map((k) => extra[k] ?? null)),
      );
      res.created++;
      continue;
    }
    if (ex.deleted_at) {
      res.skipped.push({ row, reason: 'clientul și-a șters contul' });
      continue;
    }
    const v: Record<string, unknown> = {};
    if (!ex.name && name) v.name = name;
    if (!ex.email && email) v.email = email;
    if (!ex.birth_date && birth) v.birth_date = birth;
    if (!ex.notes && notes) v.notes = notes;
    if (hist) Object.assign(v, hist);
    if (!Object.keys(v).length) {
      res.unchanged++;
      continue;
    }
    const keys = Object.keys(v);
    stmts.push(c.env.DB.prepare(`UPDATE clients SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => v[k]), ex.id));
    res.updated++;
  }
  if (stmts.length) await c.env.DB.batch(stmts);
  return c.json({ ...res, skipped: res.skipped.slice(0, 200), skippedCount: res.skipped.length });
});

// Curățenie conturi: previzualizarea clienților care îndeplinesc criteriile, apoi ștergerea celor confirmați (în tranșe).
adminRoutes.post('/clients/cleanup/preview', ownerOnly, async (c) => {
  const { items, kept } = await cleanupMatches(c.env, await c.req.json().catch(() => ({})));
  return c.json({ count: items.length, kept, items: items.slice(0, 2000) });
});

adminRoutes.post('/clients/cleanup/delete', ownerOnly, async (c) => {
  const b = await c.req.json<{ criteria?: unknown; ids?: unknown; confirm?: unknown }>().catch(() => ({}) as { criteria?: unknown; ids?: unknown; confirm?: unknown });
  if (b.confirm !== 'STERGE') throw new HttpError(400, 'confirm_required');
  return c.json(await cleanupDelete(c.env, b.criteria, b.ids));
});

// Blocare: clientul nu mai intră în cont și nu se mai programează din aplicație sau de pe site.
adminRoutes.post('/clients/:id/block', ownerOnly, async (c) => {
  const b = await c.req.json<{ reason?: unknown }>().catch(() => ({}) as { reason?: unknown });
  await blockClient(c.env, c.req.param('id')!, b.reason, c.get('admin').adminId);
  return c.json({ ok: true });
});

adminRoutes.delete('/clients/:id/block', ownerOnly, async (c) => {
  await unblockClient(c.env, c.req.param('id')!);
  return c.json({ ok: true });
});

// --- Clienți dublați (Clienți → Posibile duplicate), doar proprietarul ---
adminRoutes.get('/clients/duplicates', ownerOnly, async (c) => c.json(await scanDuplicates(c.env)));
adminRoutes.get('/clients/duplicates/summary', ownerOnly, async (c) => c.json(await duplicateSummary(c.env)));
adminRoutes.post('/clients/duplicates/not-same', ownerOnly, async (c) => {
  const b = await c.req.json<{ ids?: unknown }>().catch(() => ({}) as { ids?: unknown });
  return c.json(await markNotDuplicates(c.env, b.ids, c.get('admin').adminId));
});
// Clienți → Verificare conturi aplicație: clienții cu cont care nu își văd programările (stau pe altă fișă a lor), doar proprietarul.
adminRoutes.get('/clients/app-check', ownerOnly, async (c) => c.json(await appAccountsCheck(c.env)));
adminRoutes.get('/clients/app-check/lookup', ownerOnly, async (c) => c.json(await lookupClient(c.env, c.req.query('q') ?? '')));
adminRoutes.post('/clients/app-check/fix-safe', ownerOnly, async (c) => c.json(await autoFixAppAccounts(c.env)));
// Cele două fișe alăturate, înainte de îmbinare (și din fișa clientului: „Îmbină cu alt client”).
adminRoutes.get('/clients/merge/preview', ownerOnly, async (c) => {
  const keep = c.req.query('keep') ?? '';
  const remove = c.req.query('remove') ?? '';
  const list = await mergeProfiles(c.env, [keep, remove]);
  if (list.length !== 2) throw new HttpError(404, 'client_not_found');
  const raw = await c.env.DB.prepare('SELECT id, name, email, birth_date FROM clients WHERE id IN (?, ?)').bind(keep, remove).all<{ id: string; name: string; email: string | null; birth_date: string | null }>();
  const fields = Object.fromEntries(raw.results.map((r) => [r.id, { name: r.name, email: r.email, birthDate: r.birth_date }]));
  const both = list.filter((p) => p.app).length >= 2 ? 'both_have_app' : list.filter((p) => p.activeSubs > 0).length >= 2 ? 'both_active_subs' : null;
  return c.json({ profiles: list, fields, suggestedKeep: pickKeep(list), blocked: both });
});
adminRoutes.post('/clients/merge', ownerOnly, async (c) => {
  type Body = { keepId?: string; removeId?: string; pick?: Record<string, 'keep' | 'remove'> };
  const b = await c.req.json<Body>().catch((): Body => ({}));
  return c.json(await mergeClients(c.env, String(b.keepId ?? ''), String(b.removeId ?? ''), b.pick ?? {}, c.get('admin').adminId));
});

adminRoutes.delete('/clients/:id', ownerOnly, async (c) => {
  await deleteClient(c.env, c.req.param('id')!);
  return c.json({ ok: true });
});

/**
 * Fișa unui client: cu dreptul „clients”, oricare client; fără el, frizerul vede fișa (TAF Identity
 * și notițele) doar pentru clienții care au programare la el.
 */
async function needClient(c: Context<AppEnv>, clientId: string) {
  const a = c.get('admin');
  if (a.perms.clients) return;
  const mine = a.barberId
    ? await c.env.DB.prepare('SELECT 1 FROM bookings WHERE client_id = ? AND barber_id = ? LIMIT 1').bind(clientId, a.barberId).first()
    : null;
  if (!mine) throw new HttpError(403, 'no_permission');
}

/**
 * Cardurile cadou ale clientului: cumpărate de el sau primite pe numărul lui de telefon (fără cele anulate).
 * Codul îl vede doar cine poate încasa (dreptul „bookings_manage”), ca să-l poată folosi la plată.
 */
async function clientGiftCards(c: Context<AppEnv>, clientId: string, phone: string | null) {
  const r = await c.env.DB.prepare(
    `${GIFT_SELECT} WHERE (g.buyer_client_id = ?1 OR (?2 IS NOT NULL AND g.recipient_phone = ?2)) AND g.status != 'cancelled'
     ORDER BY CASE g.status WHEN 'active' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, g.created_at DESC LIMIT 30`,
  )
    .bind(clientId, phone)
    .all<GiftCardRow>();
  const showCode = !!c.get('admin').perms.bookings_manage;
  return r.results.map((g) => ({
    ...giftCard(g, showCode),
    recipientPhone: undefined,
    // „received” = i l-a făcut cadou altcineva; „bought” = l-a cumpărat el (pentru el sau pentru altcineva).
    role: (g.buyer_client_id === clientId ? 'bought' : 'received') as 'bought' | 'received',
    forSelf: g.buyer_client_id === clientId && (!g.recipient_phone || g.recipient_phone === phone),
  }));
}

/**
 * Pe scurt, pentru panoul programării din calendar: abonamentele în vigoare (câte ședințe mai are, până când)
 * și cardurile cadou cu bani pe ele, pe care le poate folosi clientul.
 */
adminRoutes.get('/clients/:id/wallet', async (c) => {
  const id = c.req.param('id')!;
  await needClient(c, id);
  const r = await c.env.DB.prepare('SELECT phone FROM clients WHERE id = ?').bind(id).first<{ phone: string | null }>();
  if (!r) throw new HttpError(404, 'not_found');
  const subs = (await getSubscriptions(c.env, id, true)).filter((s) => s.state === 'active' || s.state === 'upcoming');
  const now = new Date().toISOString();
  const gifts = (await clientGiftCards(c, id, r.phone)).filter(
    (g) => g.status === 'active' && g.balance > 0 && (g.role === 'received' || g.forSelf) && (!g.expiresAt || g.expiresAt > now),
  );
  return c.json({ subscriptions: subs, giftCards: gifts, debts: await clientDebts(c.env, id, true), credit: (await clientCredit(c.env, id)) / 100 });
});

/**
 * Serviciile primite gratuit: oferite cadou în plus la închidere (ex. Spălat) sau programări închise cu un bonus „serviciu gratuit”.
 * Data, serviciul, frizerul și cine l-a dat. Frizerul fără „toate programările” vede doar ale lui.
 */
async function freeServices(c: Context<AppEnv>, clientId: string) {
  const own = ownBarber(c);
  const r = await c.env.DB.prepare(
    `SELECT * FROM (
       SELECT g.id AS id, b.id AS booking_id, b.starts_at, g.value_bani AS price_bani, s.name AS service_name, br.name AS barber_name,
         coalesce(nullif(a.name, ''), a.email) AS given_by, NULL AS bonus_title
       FROM booking_gifts g JOIN bookings b ON b.id = g.booking_id JOIN services s ON s.id = g.service_id JOIN barbers br ON br.id = b.barber_id
       LEFT JOIN admins a ON a.id = g.created_by
       WHERE b.client_id = ?1 AND b.status = 'completed' ${own ? 'AND b.barber_id = ?2' : ''}
       UNION ALL
       SELECT b.id, b.id, b.starts_at, b.price_bani, s.name, br.name, coalesce(nullif(a.name, ''), a.email), bn.title
       FROM bookings b JOIN services s ON s.id = b.service_id JOIN barbers br ON br.id = b.barber_id
       JOIN bonuses bn ON bn.id = b.bonus_id AND bn.kind = 'free' LEFT JOIN admins a ON a.id = b.completed_by
       WHERE b.client_id = ?1 AND b.status = 'completed' ${own ? 'AND b.barber_id = ?2' : ''}
     ) ORDER BY starts_at DESC LIMIT 50`,
  )
    .bind(...(own ? [clientId, own] : [clientId]))
    .all<{ id: string; booking_id: string; starts_at: string; price_bani: number; service_name: string; barber_name: string; given_by: string | null; bonus_title: string | null }>();
  return r.results.map((x) => ({
    id: x.id,
    bookingId: x.booking_id,
    at: x.starts_at,
    serviceName: x.service_name,
    barberName: x.barber_name,
    /** Cât ar fi costat. */
    value: x.price_bani / 100,
    givenByName: x.given_by,
    /** Prin bonus („Tunsoare gratuită” etc.); null = oferit cadou la închidere. */
    bonusTitle: x.bonus_title,
  }));
}

/** Încasează resturi de plată ale clientului fără o programare nouă: `{ ids, payMethod }` (numerar implicit). */
adminRoutes.post('/clients/:id/debts/settle', async (c) => {
  need(c, 'bookings_manage');
  const id = c.req.param('id')!;
  await needClient(c, id);
  const b = await c.req.json<{ ids?: string[]; payMethod?: string }>().catch(() => ({}) as { ids?: string[]; payMethod?: string });
  if (!Array.isArray(b.ids) || !b.ids.length) throw new HttpError(400, 'invalid_body');
  const total = await settleDebts(c.env, id, b.ids, c.get('admin').adminId, b.payMethod);
  return c.json({ ok: true, amount: total / 100, debts: await clientDebts(c.env, id) });
});

/** Proprietarul iartă un rest de plată (sau îl șterge, trecut din greșeală). */
adminRoutes.post('/debts/:id/cancel', ownerOnly, async (c) => {
  await cancelDebt(c.env, c.req.param('id')!, c.get('admin').adminId);
  return c.json({ ok: true });
});

adminRoutes.get('/clients/:id', async (c) => {
  const id = c.req.param('id')!;
  await needClient(c, id);
  const r = await c.env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(id).first<ClientRow>();
  if (!r) throw new HttpError(404, 'not_found');
  const own = ownBarber(c);
  const bk = await c.env.DB.prepare(`${BOOKING_SELECT} WHERE b.client_id = ? ${own ? 'AND b.barber_id = ?' : ''} ORDER BY b.starts_at DESC LIMIT 200`)
    .bind(...(own ? [id, own] : [id]))
    .all<BookingRow>();
  const ref = r.referred_by ? await c.env.DB.prepare('SELECT id, name FROM clients WHERE id = ?').bind(r.referred_by).first<{ id: string; name: string }>() : null;
  const referred = await c.env.DB.prepare('SELECT count(*) AS n FROM clients WHERE referred_by = ? AND deleted_at IS NULL').bind(id).first<{ n: number }>();
  return c.json({
    ...client(r),
    bookings: bk.results.map(booking),
    identity: await getIdentity(c.env, id, true),
    bonuses: await getBonuses(c.env, id, true),
    subscriptions: await getSubscriptions(c.env, id, true),
    giftCards: await clientGiftCards(c, id, r.phone),
    debts: await clientDebts(c.env, id),
    freeServices: await freeServices(c, id),
    // TAF Club: membru prin abonament activ sau marcat de mână (bifa din fișă).
    clubMember: await isClubMember(c.env, id),
    clubManual: !!r.club_member,
    blocked: r.blocked_at ? { at: r.blocked_at, reason: r.blocked_reason ?? '' } : null,
    referredBy: ref,
    referredCount: referred?.n ?? 0,
    beforeAfter: await beforeAfterOf(c.env, id),
  });
});

/**
 * Dovada acordurilor clientului (termeni, confidențialitate, oferte), cu adresa IP și dispozitivul:
 * o vede proprietarul și conturile cu dreptul „contacts” (datele de contact ale clienților).
 */
adminRoutes.get('/clients/:id/consents', async (c) => {
  need(c, 'contacts');
  const id = c.req.param('id')!;
  await needClient(c, id);
  const r = await c.env.DB.prepare('SELECT id FROM clients WHERE id = ?').bind(id).first();
  if (!r) throw new HttpError(404, 'not_found');
  return c.json(await listConsents(c.env, id));
});

// --- Poze înainte / după ---

async function beforeAfterOf(env: AppEnv['Bindings'], clientId: string) {
  const r = await env.DB.prepare(
    `SELECT x.id, x.before_media, x.after_media, x.created_at, x.service_id, x.show_example, x.example_consent_at, x.example_withdrawn_at, br.name AS barber_name, a.name AS consent_by_name
     FROM before_after x LEFT JOIN barbers br ON br.id = x.barber_id LEFT JOIN admins a ON a.id = x.example_consent_by
     WHERE x.client_id = ? ORDER BY x.created_at DESC LIMIT 50`,
  )
    .bind(clientId)
    .all<{
      id: string;
      before_media: string;
      after_media: string;
      created_at: string;
      service_id: string | null;
      show_example: number;
      example_consent_at: string | null;
      example_withdrawn_at: string | null;
      barber_name: string | null;
      consent_by_name: string | null;
    }>();
  return r.results.map((x) => ({
    id: x.id,
    before: mediaUrl(x.before_media),
    after: mediaUrl(x.after_media),
    barberName: x.barber_name,
    createdAt: x.created_at,
    serviceId: x.service_id,
    showExample: !!x.show_example,
    // Dovada acordului: când și cine a bifat; dacă clientul l-a retras din aplicație, când.
    exampleConsentAt: x.example_consent_at,
    exampleConsentBy: x.consent_by_name,
    exampleWithdrawnAt: x.example_withdrawn_at,
  }));
}

/** Urcă o poză (înainte sau după); întoarce id-ul ei, folosit apoi la salvarea perechii. */
adminRoutes.post('/clients/:id/before-after/upload', async (c) => {
  await needClient(c, c.req.param('id')!);
  const mime = (c.req.header('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
  const mediaId = await saveMedia(c.env, mime, await c.req.arrayBuffer(), null);
  return c.json({ mediaId }, 201);
});

adminRoutes.post('/clients/:id/before-after', async (c) => {
  const id = c.req.param('id')!;
  await needClient(c, id);
  const b = await c.req.json<{ before?: string; after?: string; serviceId?: string | null }>();
  const ok = await c.env.DB.prepare(`SELECT count(*) AS n FROM media WHERE id IN (?, ?) AND client_id IS NULL`).bind(b.before ?? '', b.after ?? '').first<{ n: number }>();
  if (!b.before || !b.after || b.before === b.after || ok?.n !== 2) throw new HttpError(400, 'invalid_body');
  // Serviciul perechii (pentru exemplele din consilierul AI): cel ales sau al ultimei programări a clientului de până acum.
  const barberId = c.get('admin').barberId;
  const svc = b.serviceId
    ? await c.env.DB.prepare('SELECT id FROM services WHERE id = ?').bind(b.serviceId).first<{ id: string }>()
    : await c.env.DB.prepare(
        `SELECT service_id AS id FROM bookings WHERE client_id = ? AND status IN ('confirmed', 'completed') AND starts_at <= ?
         ORDER BY (barber_id = ?) DESC, starts_at DESC LIMIT 1`,
      )
        .bind(id, iso(new Date()), barberId ?? '')
        .first<{ id: string }>();
  if (b.serviceId && !svc) throw new HttpError(400, 'invalid_service');
  const pid = newId('ba');
  await c.env.DB.prepare('INSERT INTO before_after (id, client_id, before_media, after_media, barber_id, created_by, service_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(pid, id, b.before, b.after, barberId, c.get('admin').adminId, svc?.id ?? null)
    .run();
  return c.json({ id: pid, serviceId: svc?.id ?? null }, 201);
});

/**
 * Serviciul perechii și bifa „arată ca exemplu în consilierul AI”. Bifa se pune doar cu acordul clientului:
 * atunci și alți clienți văd perechea la sugestiile pentru acel serviciu.
 */
adminRoutes.patch('/before-after/:id', async (c) => {
  const x = await c.env.DB.prepare('SELECT client_id FROM before_after WHERE id = ?').bind(c.req.param('id')!).first<{ client_id: string }>();
  if (!x) throw new HttpError(404, 'not_found');
  await needClient(c, x.client_id);
  const b = await c.req.json<{ serviceId?: string | null; showExample?: boolean }>().catch(() => ({}) as { serviceId?: string | null; showExample?: boolean });
  if (b.serviceId !== undefined && b.serviceId !== null && !(await c.env.DB.prepare('SELECT 1 FROM services WHERE id = ?').bind(b.serviceId).first()))
    throw new HttpError(400, 'invalid_service');
  if (b.serviceId !== undefined) await c.env.DB.prepare('UPDATE before_after SET service_id = ? WHERE id = ?').bind(b.serviceId, c.req.param('id')!).run();
  if (b.showExample !== undefined) {
    // Pozele (fața clientului) ajung la toți clienții: bifează doar proprietarul, după ce clientul a fost de acord.
    // Se păstrează dovada: când și cine a bifat (la scoaterea bifei, când s-a retras).
    if (!c.get('admin').owner) throw new HttpError(403, 'owner_only');
    const now = iso(new Date());
    if (b.showExample)
      await c.env.DB.prepare('UPDATE before_after SET show_example = 1, example_consent_at = ?, example_consent_by = ?, example_withdrawn_at = NULL WHERE id = ? AND show_example = 0')
        .bind(now, c.get('admin').adminId, c.req.param('id')!)
        .run();
    else await c.env.DB.prepare('UPDATE before_after SET show_example = 0, example_withdrawn_at = ? WHERE id = ? AND show_example = 1').bind(now, c.req.param('id')!).run();
  }
  return c.json({ ok: true });
});

// --- Consilierul AI de tunsori (Setări) ---

/** Pornit sau oprit, plus câte analize s-au făcut (doar numărul). */
adminRoutes.get('/advisor', ownerOnly, async (c) => c.json({ ...(await getAdvisor(c.env)), aiReady: !!aiOf(c.env), ...(await advisorStats(c.env)) }));

adminRoutes.put('/advisor', ownerOnly, async (c) => {
  const b = await c.req.json<{ on?: unknown }>().catch(() => ({}) as { on?: unknown });
  if (typeof b.on !== 'boolean') throw new HttpError(400, 'invalid_body');
  await setAdvisor(c.env, { on: b.on });
  return c.json({ ...(await getAdvisor(c.env)), aiReady: !!aiOf(c.env), ...(await advisorStats(c.env)) });
});

/** Pozele tunsorilor din consilier și din cardul TAF Identity: făcute cu AI sau puse din panou. */
const stylesList = async (env: Env) => {
  const sp = await getStylePhotos(env);
  return {
    v: styleVersion(sp),
    styles: HAIRSTYLES.map((h) => ({ key: h.key, name: h.name.ro, photo: sp.photos[h.key] ?? null, onHome: HOME_STYLES.includes(h.key), bundled: BUNDLED_STYLES.includes(h.key) })),
  };
};
/** Ultimele erori din aplicația de pe telefon (pentru depanare). */
adminRoutes.get('/app-errors', ownerOnly, async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT e.created_at AS at, e.platform, e.version, e.fatal, e.message, e.stack, cl.name AS client
     FROM app_errors e LEFT JOIN clients cl ON cl.id = e.client_id ORDER BY e.created_at DESC LIMIT 50`,
  ).all<{ at: string; platform: string; version: string; fatal: number; message: string; stack: string; client: string | null }>();
  return c.json(r.results.map((e) => ({ ...e, fatal: !!e.fatal })));
});

adminRoutes.get('/advisor/styles', ownerOnly, async (c) => c.json(await stylesList(c.env)));

/** „Refă cu AI”: se șterg pozele făcute până acum (color și alb-negru); la următoarea cerere se fac altele. */
adminRoutes.post('/advisor/styles/:key/regenerate', ownerOnly, async (c) => {
  const h = hairstyle(c.req.param('key') ?? '');
  if (!h) throw new HttpError(404, 'not_found');
  await c.env.DB.prepare('DELETE FROM media WHERE id IN (?, ?)').bind(`style-${h.key}`, `style-bw-${h.key}`).run();
  const sp = await getStylePhotos(c.env);
  await setStylePhotos(c.env, { ...sp, v: sp.v + 1 });
  return c.json(await stylesList(c.env));
});

/** Poza proprie a unei tunsori (urcată înainte prin /media), sau null ca să revină poza făcută cu AI. */
adminRoutes.put('/advisor/styles/:key', ownerOnly, async (c) => {
  const h = hairstyle(c.req.param('key') ?? '');
  if (!h) throw new HttpError(404, 'not_found');
  const b = await c.req.json<{ photo?: unknown }>().catch(() => ({}) as { photo?: unknown });
  const photo = b.photo === null ? null : typeof b.photo === 'string' && /^\/v1\/media\/[\w-]+$/.test(b.photo) ? b.photo : undefined;
  if (photo === undefined) throw new HttpError(400, 'invalid_body');
  const sp = await getStylePhotos(c.env);
  const old = sp.photos[h.key] ?? null;
  const photos = { ...sp.photos };
  if (photo) photos[h.key] = photo;
  else delete photos[h.key];
  await setStylePhotos(c.env, { photos, v: sp.v + 1 });
  if (old && old !== photo) await deleteMediaUrl(c.env, old);
  return c.json(await stylesList(c.env));
});

adminRoutes.delete('/before-after/:id', async (c) => {
  const x = await c.env.DB.prepare('SELECT client_id, before_media, after_media, created_by FROM before_after WHERE id = ?')
    .bind(c.req.param('id')!)
    .first<{ client_id: string; before_media: string; after_media: string; created_by: string | null }>();
  if (!x) throw new HttpError(404, 'not_found');
  if (!c.get('admin').owner && x.created_by !== c.get('admin').adminId) throw new HttpError(403, 'no_permission');
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM before_after WHERE id = ?').bind(c.req.param('id')!),
    c.env.DB.prepare('DELETE FROM media WHERE id IN (?, ?)').bind(x.before_media, x.after_media),
  ]);
  return c.json({ ok: true });
});

// --- Mesaje automate (Setări → Notificări) ---

/** Șabloanele mesajelor automate (SMS, push, e-mail), cu variabilele ##...## pe care le acceptă fiecare. */
adminRoutes.get('/templates', ownerOnly, async (c) => c.json({ templates: await listTemplates(c.env), wildcards: WILDCARDS }));
adminRoutes.put('/templates/:event', ownerOnly, async (c) => {
  const event = c.req.param('event') as TplEvent;
  if (!TEMPLATE_EVENTS.includes(event)) throw new HttpError(404, 'not_found');
  const b = await c.req.json<{ fields?: Partial<Record<TplField, string | null>> }>();
  await saveTemplate(c.env, event, b.fields ?? {});
  return c.json((await listTemplates(c.env)).find((t) => t.event === event));
});
adminRoutes.get('/automations', async (c) => c.json(await getAutomations(c.env)));
adminRoutes.put('/automations', ownerOnly, async (c) => c.json(await saveAutomations(c.env, await c.req.json())));
// Comutatoarele „Mesaje automate” de pe tabloul de bord: un singur mesaj, salvat pe loc.
adminRoutes.put('/automations/switch', ownerOnly, async (c) => {
  const b = await c.req.json<{ key?: unknown; enabled?: unknown }>();
  return c.json(await switchMessage(c.env, b.key, b.enabled));
});
/** Ce ore libere ar anunța acum mesajul de ultim moment. */
adminRoutes.get('/automations/free-slots', ownerOnly, async (c) => {
  const s = (await getAutomations(c.env)).lastMinute;
  return c.json(await freeSlotsSoon(c.env, new Date(), Number(c.req.query('hours')) || s.window));
});
/** Câți au apăsat linkul „Programează”, pe surse, în ultimele 30 de zile. */
adminRoutes.get('/link-stats', ownerOnly, async (c) => {
  const since = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
  const r = await c.env.DB.prepare('SELECT src, sum(n) AS n FROM link_clicks WHERE day >= ? GROUP BY src ORDER BY n DESC').bind(since).all<{ src: string; n: number }>();
  return c.json(r.results);
});

// --- Carduri cadou ---

const GIFT_SELECT = `SELECT g.*, coalesce(b.name, g.web_buyer_name || ' (site, ' || coalesce(g.web_buyer_phone, '') || ')') AS buyer_name, coalesce(nullif(a.name, ''), a.email) AS paid_by_name, pc.code AS promo_code FROM gift_cards g
  LEFT JOIN clients b ON b.id = g.buyer_client_id LEFT JOIN admins a ON a.id = g.paid_by LEFT JOIN gift_promo_codes pc ON pc.id = g.promo_code_id`;

adminRoutes.get('/gift-cards', async (c) => {
  need(c, 'bookings_manage');
  const st = c.req.query('status');
  // `paid` = registrul voucherelor vândute (active și folosite).
  const where = st === 'paid' ? `WHERE g.status IN ('active','used')` : st ? 'WHERE g.status = ?' : '';
  const r = await c.env.DB.prepare(`${GIFT_SELECT} ${where} ORDER BY g.created_at DESC LIMIT 1000`)
    .bind(...(st && st !== 'paid' ? [st] : []))
    .all<GiftCardRow>();
  return c.json(r.results.map((g) => giftCard(g, true)));
});

/** Card vândut direct la salon: se creează și se activează pe loc. */
adminRoutes.post('/gift-cards', async (c) => {
  need(c, 'bookings_manage');
  const b = await c.req.json<{ amount?: number; recipientName?: string; recipientPhone?: string; message?: string; payMethod?: string; promoCode?: string }>();
  const phone = b.recipientPhone?.trim() ? normalizePhone(b.recipientPhone) : null;
  const id = await createGiftCard(c.env, null, { ...b, recipientPhone: phone });
  await activateGiftCard(c.env, id, c.get('admin').adminId);
  await c.env.DB.prepare('UPDATE gift_cards SET pay_method = ? WHERE id = ?').bind(payMethodOf(b.payMethod), id).run();
  const g = await c.env.DB.prepare(`${GIFT_SELECT} WHERE g.id = ?`).bind(id).first<GiftCardRow>();
  return c.json(giftCard(g!, true), 201);
});

/** `{ status: 'active' }` = încasat la salon (trimite codul); `{ status: 'cancelled' }` = anulat (doar proprietarul). */
adminRoutes.patch('/gift-cards/:id', async (c) => {
  need(c, 'bookings_manage');
  const b = await c.req.json<{ status?: string; payMethod?: string }>();
  const id = c.req.param('id')!;
  if (b.status === 'active') {
    await activateGiftCard(c.env, id, c.get('admin').adminId);
    await c.env.DB.prepare('UPDATE gift_cards SET pay_method = ? WHERE id = ?').bind(payMethodOf(b.payMethod), id).run();
  }
  else if (b.status === 'cancelled') {
    if (!c.get('admin').owner) throw new HttpError(403, 'owner_only');
    const r = await c.env.DB.prepare(`UPDATE gift_cards SET status = 'cancelled' WHERE id = ? AND status IN ('pending','active')`).bind(id).run();
    if (!r.meta.changes) throw new HttpError(409, 'not_cancellable');
    // Plătit online: nefolosit, toată plata rămâne sold în contul cumpărătorului; folosit parțial, rămâne sold doar cât era încă pe card (nimic pe card).
    const g = await c.env.DB.prepare('SELECT amount_bani, balance_bani FROM gift_cards WHERE id = ?').bind(id).first<{ amount_bani: number; balance_bani: number }>();
    const unused = !!g && g.balance_bani >= g.amount_bani;
    await creditOrFlag(c.env, 'gift', id, unused ? 'Card cadou anulat' : 'Card cadou anulat după ce a fost folosit', unused ? 'all' : (g?.balance_bani ?? 0));
  } else throw new HttpError(400, 'invalid_status');
  const g = await c.env.DB.prepare(`${GIFT_SELECT} WHERE g.id = ?`).bind(id).first<GiftCardRow>();
  return c.json(giftCard(g!, true));
});

/** Verificare la casă: soldul unui cod. */
adminRoutes.get('/gift-cards/check', async (c) => {
  need(c, 'bookings_manage');
  const code = String(c.req.query('code') ?? '').trim().toUpperCase().replace(/\s+/g, '');
  const norm = code.startsWith('TAF-') ? code : code.length === 8 ? `TAF-${code.slice(0, 4)}-${code.slice(4)}` : code;
  const g = await c.env.DB.prepare(`${GIFT_SELECT} WHERE g.code = ?`).bind(norm).first<GiftCardRow>();
  if (!g || g.status === 'pending' || g.status === 'cancelled') throw new HttpError(404, 'gift_card_not_found');
  return c.json(giftCard(g, true));
});

// --- Coduri de reducere pentru cardurile cadou ---
adminRoutes.get('/gift-promos', ownerOnly, async (c) => c.json(await listPromos(c.env)));
adminRoutes.post('/gift-promos', ownerOnly, async (c) => c.json(await generatePromos(c.env, c.get('admin').adminId, await c.req.json()), 201));
adminRoutes.patch('/gift-promos', ownerOnly, async (c) => c.json(await setPromoActive(c.env, await c.req.json())));
// Prețul cu cod la vânzarea din salon (casa).
adminRoutes.post('/gift-promos/quote', async (c) => {
  const b = await c.req.json<{ code?: string; amount?: number }>();
  const amount = Math.round(Number(b.amount));
  return c.json(await quotePromo(c.env, b.code, amount, (await giftBase(c.env, amount)).priceBani));
});

// --- Promo „Urmărește-ne pe rețele” ---

const socialPromoView = async (env: Parameters<typeof getSocialPromoSettings>[0]) => {
  const [s, stats, biz] = await Promise.all([getSocialPromoSettings(env), socialPromoStats(env), getBusiness(env)]);
  return { ...s, stats, links: socialLinks(biz) };
};
adminRoutes.get('/social-promo', async (c) => c.json(await socialPromoView(c.env)));
adminRoutes.put('/social-promo', ownerOnly, async (c) => {
  const s = await saveSocialPromoSettings(c.env, await c.req.json());
  // Titlul bonusului apare clientului în aplicație (la Recompense), și în engleză / franceză.
  await ensureTranslated(c.env, [promoTitle(s.percent)]);
  return c.json(await socialPromoView(c.env));
});

// --- Ziua de naștere ---

adminRoutes.get('/birthday-settings', async (c) => c.json(await getBirthdaySettings(c.env)));
adminRoutes.put('/birthday-settings', ownerOnly, async (c) => {
  const s = await saveBirthdaySettings(c.env, await c.req.json());
  // Titlul bonusului de ziua clientului apare în aplicație, la Bonusuri.
  await ensureTranslated(c.env, [s.reward.title]);
  return c.json(s);
});

/** Clienții care își serbează ziua în următoarele `days` zile (implicit 7), pentru panou. */
adminRoutes.get('/birthdays', async (c) => {
  need(c, 'clients');
  const days = Math.min(31, Math.max(1, Number(c.req.query('days')) || 7));
  const tz = c.env.TIMEZONE || 'Europe/Bucharest';
  const list: Array<{ day: string; clients: Array<{ id: string; name: string; phone: string; birthDate: string }> }> = [];
  const r = await c.env.DB.prepare('SELECT id, name, phone, birth_date FROM clients WHERE deleted_at IS NULL AND birth_date IS NOT NULL').all<{ id: string; name: string; phone: string; birth_date: string }>();
  for (let i = 0; i < days; i++) {
    const day = localDay(tz, new Date(Date.now() + i * 86_400_000));
    const cl = r.results.filter((x) => isBirthdayOn(x.birth_date, day)).map((x) => ({ id: x.id, name: x.name, phone: x.phone, birthDate: x.birth_date }));
    if (cl.length) list.push({ day, clients: cl });
  }
  return c.json(list);
});

// --- Bonusuri și recomandări ---

adminRoutes.get('/referral-settings', async (c) => c.json(await getReferralSettings(c.env)));
adminRoutes.put('/referral-settings', ownerOnly, async (c) => {
  const s = await saveReferralSettings(c.env, await c.req.json());
  await ensureTranslated(c.env, [s.standard.title, s.welcome.title]);
  return c.json(s);
});

/** Bonusurile din recomandări încă nefolosite primesc beneficiul salvat acum (al celor care au recomandat sau al clienților noi). */
adminRoutes.post('/referral-settings/refresh', ownerOnly, async (c) => {
  const b = await c.req.json<{ side?: string }>().catch(() => ({}) as { side?: string });
  const side = b.side === 'new' ? 'new' : 'referrer';
  const s = await getReferralSettings(c.env);
  return c.json({ updated: await refreshReferralBonuses(c.env, side, side === 'new' ? s.welcome : s.standard) });
});

/** Conturile create prin recomandare, cu cine i-a adus și dacă s-a dat deja beneficiul. */
adminRoutes.get('/referrals', async (c) => {
  need(c, 'clients');
  const r = await c.env.DB.prepare(
    `SELECT n.id AS new_id, n.name AS new_name, n.phone AS new_phone, n.created_at, p.id AS ref_id, p.name AS ref_name, p.phone AS ref_phone,
       (SELECT b.id || '|' || b.status || '|' || b.title FROM bonuses b WHERE b.referral_of = n.id AND b.client_id = p.id AND b.status != 'cancelled' ORDER BY b.created_at DESC LIMIT 1) AS ref_bonus,
       (SELECT b.id || '|' || b.status || '|' || b.title FROM bonuses b WHERE b.referral_of = p.id AND b.client_id = n.id AND b.status != 'cancelled' ORDER BY b.created_at DESC LIMIT 1) AS new_bonus
     FROM clients n JOIN clients p ON p.id = n.referred_by
     WHERE n.deleted_at IS NULL ORDER BY n.created_at DESC LIMIT 300`,
  ).all<{ new_id: string; new_name: string; new_phone: string; created_at: string; ref_id: string; ref_name: string; ref_phone: string; ref_bonus: string | null; new_bonus: string | null }>();
  // „id|status|titlu” → bonusul (folosit sau activ), ca să poată fi șters din listă.
  const parse = (v: string | null) => {
    if (!v) return null;
    const [id, status, ...t] = v.split('|');
    return { id, used: status === 'used', title: t.join('|') };
  };
  return c.json(
    r.results.map((x) => {
      const refBonus = parse(x.ref_bonus);
      return {
        newClient: { id: x.new_id, name: x.new_name, phone: x.new_phone },
        referrer: { id: x.ref_id, name: x.ref_name, phone: x.ref_phone },
        createdAt: x.created_at,
        bonusTitle: refBonus?.title ?? null,
        referrerBonus: refBonus,
        newBonus: parse(x.new_bonus),
      };
    }),
  );
});

/** Structura recomandărilor: fiecare client care a adus oameni, cu lista lor (vizite, cât au cheltuit) și bonusurile primite. */
adminRoutes.get('/referrals/tree', async (c) => {
  need(c, 'clients');
  const now = iso(new Date());
  const r = await c.env.DB.prepare(
    `SELECT n.id, n.name, n.created_at, n.referred_by,
       (SELECT count(*) FROM bookings b WHERE b.client_id = n.id AND b.status IN ('completed','confirmed') AND b.starts_at <= ?) AS visits,
       (SELECT coalesce(sum(CASE WHEN b.payment = 'paid' THEN b.paid_bani ELSE 0 END), 0) FROM bookings b WHERE b.client_id = n.id AND b.status = 'completed')
         + (SELECT coalesce(sum(price_bani), 0) FROM subscriptions s WHERE s.client_id = n.id AND s.status != 'cancelled') AS spent,
       (SELECT b.title FROM bonuses b WHERE b.referral_of = n.id AND b.client_id = n.referred_by AND b.status != 'cancelled' LIMIT 1) AS bonus_title
     FROM clients n WHERE n.referred_by IS NOT NULL AND n.deleted_at IS NULL ORDER BY n.created_at`,
  )
    .bind(now)
    .all<{ id: string; name: string; created_at: string; referred_by: string; visits: number; spent: number; bonus_title: string | null }>();
  const refIds = [...new Set(r.results.map((x) => x.referred_by))];
  if (!refIds.length) return c.json([]);
  const refs = await c.env.DB.prepare(
    `SELECT c.id, c.name, (SELECT count(*) FROM bonuses b WHERE b.client_id = c.id AND b.status != 'cancelled') AS bonuses
     FROM clients c WHERE c.id IN (${refIds.map(() => '?').join(',')})`,
  )
    .bind(...refIds)
    .all<{ id: string; name: string; bonuses: number }>();
  const showMoney = c.get('admin').perms.stats;
  const tree = refs.results.map((p) => {
    const people = r.results.filter((x) => x.referred_by === p.id);
    return {
      referrer: { id: p.id, name: p.name },
      count: people.length,
      // Câți dintre cei aduși au venit măcar o dată.
      active: people.filter((x) => x.visits > 0).length,
      spent: showMoney ? people.reduce((n, x) => n + x.spent, 0) / 100 : null,
      bonuses: p.bonuses,
      people: people.map((x) => ({ id: x.id, name: x.name, createdAt: x.created_at, visits: x.visits, spent: showMoney ? x.spent / 100 : null, bonusTitle: x.bonus_title })),
    };
  });
  tree.sort((a, b) => b.count - a.count || b.active - a.active);
  return c.json(tree);
});

/** Beneficiu dat de admin: standard (`standard: true`) sau personalizat; opțional legat de o recomandare. */
adminRoutes.post('/clients/:id/bonuses', ownerOnly, async (c) => {
  const id = c.req.param('id')!;
  const b = await c.req.json<Partial<Reward> & { standard?: boolean; welcome?: boolean; referralOf?: string }>();
  const exists = await c.env.DB.prepare('SELECT 1 FROM clients WHERE id = ? AND deleted_at IS NULL').bind(id).first();
  if (!exists) throw new HttpError(404, 'not_found');
  const reward = b.standard ? (await getReferralSettings(c.env)).standard : b.welcome ? (await getReferralSettings(c.env)).welcome : parseReward(b);
  // Legat de o recomandare: fie clientul a adus-o pe `referralOf`, fie el a venit adus de `referralOf`.
  const referralOf = b.referralOf
    ? ((
        await c.env.DB.prepare('SELECT id FROM clients WHERE id = ? AND (referred_by = ? OR id = (SELECT referred_by FROM clients WHERE id = ?))')
          .bind(b.referralOf, id, id)
          .first<{ id: string }>()
      )?.id ?? null)
    : null;
  const bid = await giveBonus(c.env, id, reward, referralOf ? 'referral' : 'manual', referralOf);
  await ensureTranslated(c.env, [reward.title]);
  return c.json({ id: bid }, 201);
});

/** Marchează un bonus folosit (la tuns) sau îl anulează. */
adminRoutes.patch('/bonuses/:id', async (c) => {
  const b = await c.req.json<{ status?: string }>();
  const a = c.get('admin');
  const row = await c.env.DB.prepare('SELECT client_id, status FROM bonuses WHERE id = ?').bind(c.req.param('id')!).first<{ client_id: string; status: string }>();
  if (!row) throw new HttpError(404, 'not_found');
  if (b.status === 'used') {
    await needClient(c, row.client_id);
    if (row.status !== 'active') throw new HttpError(409, 'bonus_not_active');
    await c.env.DB.prepare(`UPDATE bonuses SET status = 'used', used_at = ?, used_by = ? WHERE id = ?`).bind(iso(new Date()), a.adminId, c.req.param('id')!).run();
  } else if (b.status === 'active' || b.status === 'cancelled') {
    if (!a.owner) throw new HttpError(403, 'no_permission');
    await c.env.DB.prepare(`UPDATE bonuses SET status = ?, used_at = NULL, used_by = NULL WHERE id = ?`).bind(b.status, c.req.param('id')!).run();
  } else throw new HttpError(400, 'invalid_status');
  return c.json({ ok: true });
});

// Poze despre client urcate de echipă: le vede doar echipa.
adminRoutes.post('/clients/:id/photos', async (c) => {
  const id = c.req.param('id')!;
  await needClient(c, id);
  const mime = (c.req.header('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
  const p = await addPhoto(c.env, id, mime, await c.req.arrayBuffer(), { adminId: c.get('admin').adminId }, (c.req.query('caption') ?? '').trim());
  return c.json(p, 201);
});

adminRoutes.delete('/clients/:id/photos/:pid', async (c) => {
  const id = c.req.param('id')!;
  await needClient(c, id);
  await deletePhoto(c.env, id, c.req.param('pid')!, true);
  return c.json({ ok: true });
});

adminRoutes.patch('/clients/:id', async (c) => {
  await needClient(c, c.req.param('id')!);
  const b = await c.req.json<{ name?: string; email?: string | null; notes?: string; birthDate?: string | null; clubMember?: boolean }>();
  // Fără dreptul „clients”, frizerul poate doar să scrie notițe despre clienții lui.
  if (!c.get('admin').perms.clients && (b.name !== undefined || b.email !== undefined || b.birthDate !== undefined)) throw new HttpError(403, 'no_permission');
  // E-mailul îl schimbă doar cine îl și vede (dreptul „contacts”).
  if (b.email !== undefined && !c.get('admin').perms.contacts) throw new HttpError(403, 'no_permission');
  // Membru TAF Club pus de mână: dă acces la orele „doar membri”, deci îl schimbă doar proprietarul.
  if (b.clubMember !== undefined && !c.get('admin').owner) throw new HttpError(403, 'owner_only');
  const v: Record<string, unknown> = {};
  if (b.name !== undefined) v.name = String(b.name).slice(0, 80);
  if (b.email !== undefined) v.email = b.email || null;
  if (b.notes !== undefined) v.notes = String(b.notes).slice(0, 2000);
  if (b.birthDate !== undefined) v.birth_date = parseBirthDate(b.birthDate);
  if (b.clubMember !== undefined) v.club_member = b.clubMember ? 1 : 0;
  await update(c.env.DB, 'clients', c.req.param('id')!, v);
  // A devenit membru: poate primi acum și orele „doar membri” de pe lista de așteptare.
  if (b.clubMember) await waitlistNow(c.env);
  return c.json({ ok: true });
});

// --- Regulamente (termeni, confidențialitate) ---

adminRoutes.get('/legal', async (c) => {
  const store = await getLegal(c.env);
  const out: Record<string, unknown> = {};
  for (const d of DOCS) {
    const ro = await legalDoc(c.env, d, 'ro');
    // Engleza și franceza: traducerea automată (sau corectura de mână) a textului românesc salvat.
    const base = await legalBase(c.env, d, store);
    const all = await lookupAll(c.env, [base.title, base.body]);
    const tr = (m: Map<string, string>) => (m.get(base.body) ? { title: m.get(base.title) ?? '', body: m.get(base.body)! } : null);
    out[d] = { updatedAt: store[d]?.updatedAt ?? null, isDefault: ro.isDefault, versions: { ro: store[d]?.versions?.ro ?? { title: ro.title, body: ro.body }, en: tr(all.en), fr: tr(all.fr), ar: tr(all.ar) } };
  }
  return c.json(out);
});

adminRoutes.put('/legal/:doc', ownerOnly, async (c) => {
  const doc = c.req.param('doc') as (typeof DOCS)[number];
  if (!DOCS.includes(doc)) throw new HttpError(404, 'not_found');
  const b = await c.req.json<{ versions?: Record<string, { title?: string; body?: string } | null> }>();
  const store = await getLegal(c.env);
  const prev = await legalBase(c.env, doc, store);
  // Se salvează doar româna; engleza și franceza trimise din panou sunt corecturi ale traducerii automate.
  const v = b.versions?.ro;
  if (!v?.title?.trim() || !v.body?.trim()) throw new HttpError(400, 'ro_required');
  const ro = { title: v.title.trim().slice(0, 120), body: v.body.slice(0, 50_000) };
  store[doc] = { updatedAt: iso(new Date()), versions: { ro } };
  await saveLegal(c.env, store);
  const manual: ManualTr = {};
  for (const l of TR_LANGS) {
    const t = b.versions?.[l];
    if (t && typeof t === 'object') manual[l] = { title: t.title ?? '', body: t.body ?? '' };
  }
  // Textul lung se traduce pe bucăți: ce nu încape acum termină cron-ul (sau butonul „Tradu tot conținutul acum”).
  const tr = await saveTranslations(c.env, { title: { ro: ro.title, prev: prev.title }, body: { ro: ro.body, prev: prev.body } }, manual);
  return c.json({ ok: true, updatedAt: store[doc].updatedAt, translationPending: tr.remaining > 0 });
});

/** Renunță la textul editat și revine la modelul standard (cu datele firmei completate automat). */
adminRoutes.delete('/legal/:doc', ownerOnly, async (c) => {
  const doc = c.req.param('doc') as (typeof DOCS)[number];
  if (!DOCS.includes(doc)) throw new HttpError(404, 'not_found');
  const store = await getLegal(c.env);
  store[doc] = { updatedAt: null, versions: {} };
  await saveLegal(c.env, store);
  return c.json({ ok: true });
});

// --- Bannere de marketing ---

adminRoutes.get('/promos', async (c) => {
  const r = await c.env.DB.prepare('SELECT * FROM promos ORDER BY sort').all<PromoRow>();
  return c.json(r.results.map((p) => promo(p)));
});

type PromoInput = {
  kicker?: string;
  title?: string;
  text?: string;
  cta?: string;
  icon?: string;
  imageUrl?: string | null;
  color?: string | null;
  action?: { type: 'service'; serviceId: string } | { type: 'url'; url: string } | { type: 'shop'; productId?: string | null } | { type: 'book' } | { type: 'custom_sub' };
  translations?: Record<string, Record<string, string>>;
  startsAt?: string | null;
  endsAt?: string | null;
  sort?: number;
  active?: boolean;
  discountPercent?: number | null;
};
function promoValues(b: PromoInput, create: boolean) {
  const v: Record<string, unknown> = {};
  for (const k of ['kicker', 'title', 'cta'] as const) {
    if (b[k] !== undefined || create) {
      if (!b[k]?.trim()) throw new HttpError(400, `${k}_required`);
      v[k] = b[k]!.trim().slice(0, 160);
    }
  }
  if (b.text !== undefined) v.text = String(b.text).slice(0, 400);
  if (b.imageUrl !== undefined) {
    if (b.imageUrl && !isImageUrl(b.imageUrl)) throw new HttpError(400, 'invalid_url');
    v.image_url = b.imageUrl || null;
  }
  if (b.color !== undefined) {
    if (b.color && !/^#[0-9a-fA-F]{6}$/.test(b.color)) throw new HttpError(400, 'invalid_color');
    v.color = b.color ? b.color.toUpperCase() : null;
  }
  if (b.icon !== undefined) v.icon = PROMO_ICONS.includes(b.icon) ? b.icon : 'pricetag';
  if (b.action !== undefined || create) {
    const a = b.action ?? { type: 'book' };
    if (!['service', 'url', 'shop', 'book', 'custom_sub'].includes(a.type)) throw new HttpError(400, 'invalid_action');
    v.action_type = a.type;
    v.action_value = a.type === 'service' ? a.serviceId : a.type === 'url' ? a.url : a.type === 'shop' ? a.productId || null : null;
  }
  if (b.discountPercent !== undefined) {
    const n = b.discountPercent === null || (b.discountPercent as unknown) === '' ? 0 : Math.round(Number(b.discountPercent));
    if (!(n >= 0 && n <= 90)) throw new HttpError(400, 'invalid_discount');
    v.discount_percent = n || null;
  }
  // Reducerea are sens doar la un banner cu serviciu.
  if (v.action_type !== undefined && v.action_type !== 'service') v.discount_percent = null;
  if (b.translations !== undefined) v.translations = JSON.stringify(b.translations ?? {});
  if (b.startsAt !== undefined) v.starts_at = b.startsAt;
  if (b.endsAt !== undefined) v.ends_at = b.endsAt;
  if (b.sort !== undefined) v.sort = Number(b.sort) || 0;
  if (b.active !== undefined) v.active = b.active ? 1 : 0;
  return v;
}

/** Engleza, franceza și araba bannerului se completează singure din română (cele corectate de mână rămân). */
async function translatePromo(env: Env, v: Record<string, unknown>, prev: PromoRow | null) {
  type Tr = Partial<Record<TrLang, Record<string, string>>>;
  const prevTr = JSON.parse(prev?.translations || '{}') as Tr;
  const nextTr = (v.translations !== undefined ? JSON.parse(v.translations as string) : prevTr) as Tr;
  const out = { en: { ...nextTr.en }, fr: { ...nextTr.fr }, ar: { ...nextTr.ar } };
  for (const k of ['kicker', 'title', 'text', 'cta'] as const) {
    const ro = (v[k] as string | undefined) ?? prev?.[k] ?? '';
    const r = await autoTranslate(
      env,
      { ro: prev?.[k] ?? '', en: prevTr.en?.[k] ?? '', fr: prevTr.fr?.[k] ?? '', ar: prevTr.ar?.[k] ?? '' },
      { ro, en: out.en[k] ?? '', fr: out.fr[k] ?? '', ar: out.ar[k] ?? '' },
    );
    for (const l of TR_LANGS) if (r[l]) out[l][k] = r[l]!;
  }
  v.translations = JSON.stringify(out);
}

adminRoutes.post('/promos', ownerOnly, async (c) => {
  const v = promoValues(await c.req.json<PromoInput>(), true);
  await translatePromo(c.env, v, null);
  const id = newId('pr');
  const cols = ['id', ...Object.keys(v)];
  await c.env.DB.prepare(`INSERT INTO promos (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .bind(id, ...Object.values(v))
    .run();
  return c.json({ id }, 201);
});

adminRoutes.patch('/promos/:id', ownerOnly, async (c) => {
  const v = promoValues(await c.req.json<PromoInput>(), false);
  const prev = await c.env.DB.prepare('SELECT * FROM promos WHERE id = ?').bind(c.req.param('id')!).first<PromoRow>();
  if (prev) await translatePromo(c.env, v, prev);
  await update(c.env.DB, 'promos', c.req.param('id')!, v);
  return c.json({ ok: true });
});

adminRoutes.delete('/promos/:id', ownerOnly, async (c) => {
  await c.env.DB.prepare('DELETE FROM promos WHERE id = ?').bind(c.req.param('id')!).run();
  return c.json({ ok: true });
});

// --- Campanii (push / e-mail / SMS) ---

adminRoutes.get('/campaigns', ownerOnly, async (c) => {
  const r = await c.env.DB.prepare('SELECT * FROM campaigns ORDER BY created_at DESC LIMIT 100').all<{ title: string; body: string }>();
  return c.json(await withTranslations(c.env, r.results, ['title', 'body']));
});

/** Numărul de clienți care ar primi campania (au acceptat canalul și au contact). */
adminRoutes.get('/campaigns/audience', ownerOnly, async (c) => {
  const db = c.env.DB;
  const [push, email, sms, pushAll] = await Promise.all([
    db.prepare('SELECT count(DISTINCT p.client_id) AS n FROM push_tokens p JOIN clients c ON c.id = p.client_id WHERE c.marketing_push = 1 AND c.deleted_at IS NULL').first<{ n: number }>(),
    db.prepare(`SELECT count(*) AS n FROM clients WHERE marketing_email = 1 AND email IS NOT NULL AND email != ''`).first<{ n: number }>(),
    db.prepare('SELECT count(*) AS n FROM clients WHERE marketing_sms = 1').first<{ n: number }>(),
    // Toți clienții cu aplicația (pentru anunțurile informative, ex. programul de sărbători).
    db.prepare('SELECT count(DISTINCT p.client_id) AS n FROM push_tokens p JOIN clients c ON c.id = p.client_id WHERE c.deleted_at IS NULL').first<{ n: number }>(),
  ]);
  return c.json({ push: push?.n ?? 0, email: email?.n ?? 0, sms: sms?.n ?? 0, pushAll: pushAll?.n ?? 0 });
});

adminRoutes.post('/campaigns', ownerOnly, async (c) => {
  const b = await c.req.json<{ channel?: string; title?: string; body?: string; scheduledAt?: string | null; sendNow?: boolean; translations?: ManualTr; audience?: string; filter?: unknown }>();
  if (!['push', 'email', 'sms'].includes(b.channel ?? '')) throw new HttpError(400, 'invalid_channel');
  // „Toți” doar pentru notificări în aplicație (anunț informativ); e-mailul și SMS-ul rămân doar pentru cei care au acceptat.
  const audience = b.audience === 'all' && b.channel === 'push' ? 'all' : 'marketing';
  const filter = cleanFilter(b.filter);
  if (b.scheduledAt && !(Date.parse(b.scheduledAt) > Date.now() - 60_000)) throw new HttpError(400, 'schedule_in_past');
  if (!b.title?.trim() || !b.body?.trim()) throw new HttpError(400, 'title_and_body_required');
  // SMS: cel mult 320 de caractere (2 mesaje), ca în panou.
  if (b.channel === 'sms' && b.body.trim().length > 320) throw new HttpError(400, 'sms_too_long');
  const id = newId('cmp');
  const status = b.sendNow ? 'sending' : b.scheduledAt ? 'scheduled' : 'draft';
  await c.env.DB.prepare('INSERT INTO campaigns (id, channel, title, body, status, scheduled_at, audience, filter) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, b.channel, b.title.trim().slice(0, 120), b.body.trim().slice(0, 5000), status, b.scheduledAt ?? null, audience, filter.kind === 'all' ? null : JSON.stringify(filter))
    .run();
  // Fiecare client primește campania în limba aplicației lui: se traduce înainte de trimitere.
  await saveTranslations(c.env, { title: { ro: b.title.trim().slice(0, 120) }, body: { ro: b.body.trim().slice(0, 5000) } }, b.translations);
  if (b.sendNow) c.executionCtx.waitUntil(runCampaign(c.env, id));
  return c.json({ id, status }, 201);
});

/** Câți clienți primesc campania și de ce sunt omiși ceilalți (se recalculează la fiecare schimbare din panou). */
adminRoutes.post('/campaigns/preview', ownerOnly, async (c) => {
  const b = await c.req.json<{ channel?: string; audience?: string; filter?: unknown }>();
  const channel = b.channel === 'email' || b.channel === 'sms' ? b.channel : 'push';
  return c.json(await audiencePreview(c.env, channel, !(channel === 'push' && b.audience === 'all'), cleanFilter(b.filter)));
});

/** Raportul de livrare: cine a primit campania și cine nu (cu motivul). */
adminRoutes.get('/campaigns/:id/report', ownerOnly, async (c) => {
  const id = c.req.param('id')!;
  const cmp = await c.env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(id).first<{ id: string; channel: string; title: string; status: string; recipients: number; sent_at: string | null; scheduled_at: string | null; filter: string | null; audience: string }>();
  if (!cmp) throw new HttpError(404, 'not_found');
  const match = cmp.channel === 'push' ? 'c.id = (SELECT p.client_id FROM push_tokens p WHERE p.token = m.recipient)' : cmp.channel === 'email' ? 'c.email = m.recipient' : 'c.phone = m.recipient';
  const r = await c.env.DB.prepare(
    `SELECT m.recipient, m.status, m.error, m.created_at, (SELECT c.name FROM clients c WHERE ${match} LIMIT 1) AS name, (SELECT c.phone FROM clients c WHERE ${match} LIMIT 1) AS phone
     FROM message_log m WHERE m.campaign_id = ? ORDER BY m.id DESC LIMIT 2000`,
  )
    .bind(id)
    .all<{ recipient: string; status: string; error: string | null; created_at: string; name: string | null; phone: string | null }>();
  return c.json({ campaign: cmp, rows: r.results });
});

/** Șabloane de text pentru campanii („Alegeți un șablon” / „Salvați ca șablon”). */
adminRoutes.get('/campaign-templates', ownerOnly, async (c) => c.json((await getSetting<{ list: CampaignTemplate[] }>(c.env, 'campaign_templates', { list: [] })).list ?? []));
adminRoutes.put('/campaign-templates', ownerOnly, async (c) => {
  const b = await c.req.json<{ templates?: CampaignTemplate[] }>();
  const list = (Array.isArray(b.templates) ? b.templates : [])
    .filter((t) => t && typeof t.body === 'string' && t.body.trim())
    .slice(0, 50)
    .map((t) => ({ name: String(t.name ?? '').slice(0, 60) || String(t.title ?? '').slice(0, 60) || 'Șablon', title: String(t.title ?? '').slice(0, 120), body: String(t.body).slice(0, 2000) }));
  await setSetting(c.env, 'campaign_templates', { list });
  return c.json(list);
});

/** Șterge o campanie care nu a plecat încă (ciornă sau programată). */
adminRoutes.delete('/campaigns/:id', ownerOnly, async (c) => {
  const r = await c.env.DB.prepare(`DELETE FROM campaigns WHERE id = ? AND status IN ('draft','scheduled')`).bind(c.req.param('id')!).run();
  if (!r.meta.changes) throw new HttpError(409, 'already_sent');
  return c.json({ ok: true });
});

adminRoutes.post('/campaigns/:id/send', ownerOnly, async (c) => {
  // Una eșuată se poate relua: primesc doar cei la care nu a ajuns încă.
  const r = await c.env.DB.prepare(`UPDATE campaigns SET status = 'sending' WHERE id = ? AND status IN ('draft','scheduled','failed')`)
    .bind(c.req.param('id')!)
    .run();
  if (!r.meta.changes) throw new HttpError(409, 'not_sendable');
  c.executionCtx.waitUntil(runCampaign(c.env, c.req.param('id')!));
  return c.json({ ok: true });
});

// --- Tablou de bord ---

adminRoutes.get('/stats', async (c) => {
  const scoped = ownBarber(c);
  const loc = ownLocation(c);
  const showMoney = c.get('admin').perms.stats;
  const f = `${scoped ? 'AND barber_id = ?' : ''} ${loc ? 'AND location_id = ?' : ''}`;
  const args = (...a: unknown[]) => [...a, ...(scoped ? [scoped] : []), ...(loc ? [loc] : [])];
  const now = new Date();
  const dayAgo30 = iso(new Date(now.getTime() - 30 * 86_400_000));
  const db = c.env.DB;
  const [upcoming, month, clients, messages, subs] = await Promise.all([
    db.prepare(`SELECT count(*) AS n FROM bookings WHERE status = 'confirmed' AND starts_at > ? ${f}`).bind(...args(iso(now))).first<{ n: number }>(),
    db
      .prepare(
        `SELECT count(*) AS n,
           coalesce(sum(CASE WHEN status = 'cancelled' THEN 0 WHEN payment = 'paid' AND coalesce(pay_method, '') != 'app' THEN paid_bani WHEN payment = 'subscription' THEN 0 ELSE 0 END), 0) AS revenue,
           sum(status = 'cancelled') AS cancelled, sum(status = 'no_show') AS no_show
         FROM bookings WHERE starts_at >= ? AND starts_at < ? ${f}`,
      )
      .bind(...args(dayAgo30, iso(now)))
      .first<{ n: number; revenue: number; cancelled: number; no_show: number }>(),
    db.prepare('SELECT count(*) AS n FROM clients WHERE created_at >= ?').bind(dayAgo30).first<{ n: number }>(),
    db.prepare(`SELECT channel, count(*) AS n FROM message_log WHERE created_at >= ? AND status = 'sent' GROUP BY channel`).bind(dayAgo30).all<{ channel: string; n: number }>(),
    // Abonamentele vândute în perioadă (frizerul vede doar ce a activat el).
    db
      .prepare(`SELECT count(*) AS n, coalesce(sum(price_bani), 0) AS revenue FROM subscriptions WHERE status != 'cancelled' AND created_at >= ? ${scoped ? 'AND created_by = ?' : ''}`)
      .bind(...(scoped ? [dayAgo30, c.get('admin').adminId] : [dayAgo30]))
      .first<{ n: number; revenue: number }>(),
  ]);
  return c.json({
    upcoming: upcoming?.n ?? 0,
    last30: {
      bookings: month?.n ?? 0,
      // Încasări: tunsorile plătite (suma confirmată de frizer) plus abonamentele vândute; tunsorile pe abonament nu se mai numără o dată.
      revenue: showMoney ? ((month?.revenue ?? 0) + (subs?.revenue ?? 0)) / 100 : null,
      subscriptionsSold: subs?.n ?? 0,
      cancelled: month?.cancelled ?? 0,
      noShow: month?.no_show ?? 0,
      newClients: c.get('admin').perms.clients ? (clients?.n ?? 0) : null,
      messages: Object.fromEntries(messages.results.map((m) => [m.channel, m.n])),
    },
  });
});

// --- Tablou de bord și rapoarte (dreptul „Rapoarte”; banii doar cu „Încasări”) ---

const reportScope = (c: Context<AppEnv>, kind?: string) => {
  // Stocul ține de gestiune: cere dreptul „Magazin”, nu „Rapoarte”.
  if (kind === 'stock' || kind === 'stock-moves') {
    need(c, 'shop');
    return { session: c.get('admin'), barberId: null, locationId: ownLocation(c) };
  }
  // Registrul de încasări: fiecare frizer îl vede pe al lui, și fără dreptul „Rapoarte”.
  if (kind === 'register' && !c.get('admin').perms.reports) {
    const barberId = c.get('admin').barberId;
    if (!barberId) throw new HttpError(403, 'no_permission');
    return { session: c.get('admin'), barberId, locationId: ownLocation(c) };
  }
  need(c, 'reports');
  return { session: c.get('admin'), barberId: ownBarber(c), locationId: ownLocation(c) };
};

adminRoutes.get('/dashboard', async (c) => {
  const d = await buildDashboard(c.env, reportScope(c));
  // Aplicația echipei cere limba ei: „Fără nume” se traduce (numele rămân cum sunt).
  const lang = langOf(c.req.query('lang'));
  const nm = <T extends { name: string }>(x: T) => ({ ...x, name: reportText(x.name, lang) });
  return c.json({ ...d, todayClients: d.todayClients.map(nm), atRisk: d.atRisk.map(nm), topClients: d.topClients.map(nm) });
});

adminRoutes.get('/reports', async (c) => {
  const lang = langOf(c.req.query('lang'));
  const tr = (r: (typeof REPORTS)[number]) => ({ ...r, title: reportText(r.title, lang) });
  const a = c.get('admin');
  const p = a.perms;
  if (!p.reports) {
    if (!a.barberId) throw new HttpError(403, 'no_permission');
    return c.json(REPORTS.filter((r) => r.kind === 'register').map(tr));
  }
  return c.json(REPORTS.filter((r) => (!('clients' in r && r.clients) || p.clients) && (!('shop' in r && r.shop) || p.shop)).map(tr));
});

/** GET /reports/:kind?from=YYYY-MM-DD&to=…&barberId=…&serviceId=…&status=…&format=xlsx */
adminRoutes.get('/reports/:kind', async (c) => {
  const q = c.req.query();
  const r = await buildReport(c.env, reportScope(c, c.req.param('kind')), c.req.param('kind') as ReportKind, q);
  if (q.format !== 'xlsx') return c.json(localizeReport(r, langOf(q.lang)));
  const name = `${r.title} ${r.from === r.to ? r.from : `${r.from} - ${r.to}`}`;
  const ascii = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 ._-]/g, '').replace(/\s+/g, '-');
  return new Response(xlsx(r.title, reportCells(r)), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${ascii}.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}.xlsx`,
      'Cache-Control': 'no-store',
    },
  });
});

// --- Plăți online (Stripe) ---

/** Starea plății online pentru Setări: ce secrete lipsesc (doar da/nu), test sau live, adresa webhook-ului și ultimul webhook primit. */
adminRoutes.get('/payments/status', ownerOnly, async (c) => c.json(await paymentsStatus(c.env, c.req.url)));

/** Anunțul la fiecare plată cu cardul (push, e-mail, SMS către proprietar): setările. */
adminRoutes.get('/payments/alert', ownerOnly, async (c) => c.json(await getPaymentAlert(c.env)));
adminRoutes.put('/payments/alert', ownerOnly, async (c) => c.json(await savePaymentAlert(c.env, await c.req.json().catch(() => ({})))));

/** GET /payments?from=AAAA-LL-ZZ&to=…&status=paid|refunded|to_refund&kind=booking|order|gift|sub — plățile online, cu totaluri. */
adminRoutes.get('/payments', async (c) => {
  const a = c.get('admin');
  if (!a.owner && !a.perms.stats) throw new HttpError(403, 'no_permission');
  const q = c.req.query();
  const tz = c.env.TIMEZONE || 'Europe/Bucharest';
  const today = localDay(tz, new Date());
  const from = isDay(q.from) ? q.from : addDays(today, -30);
  const to = isDay(q.to) ? q.to : today;
  if (to < from) throw new HttpError(400, 'invalid_range');
  const r = await listPayments(c.env, {
    start: iso(localToUtc(tz, from, 0)),
    end: iso(localToUtc(tz, addDays(to, 1), 0)),
    status: q.status,
    kind: q.kind,
    contacts: a.perms.contacts,
  });
  return c.json({ from, to, ...r });
});

/** O plată „de returnat” a fost returnată de mână (din contul Stripe). */
adminRoutes.post('/payments/:id/refunded', ownerOnly, async (c) => {
  await markRefunded(c.env, c.req.param('id')!, c.get('admin').adminId);
  return c.json({ ok: true });
});

/** Doar proprietarul: returnează pe card soldul rămas din plată (după o anulare). Banii nu se mai returnează singuri. */
adminRoutes.post('/payments/:id/refund-credit', ownerOnly, async (c) => c.json(await refundCredit(c.env, c.req.param('id')!, c.get('admin').adminId)));

/** Încearcă din nou returnarea automată (ex. după ce s-a pus cheia Stripe sau Stripe a fost indisponibil). */
adminRoutes.post('/payments/:id/retry', ownerOnly, async (c) => c.json({ refunded: await retryRefund(c.env, c.req.param('id')!) }));

adminRoutes.get('/messages', ownerOnly, async (c) => {
  const r = await c.env.DB.prepare('SELECT * FROM message_log ORDER BY id DESC LIMIT 200').all();
  return c.json(r.results);
});

// --- Utilitare ---

function validEmail(e: unknown): string {
  const s = String(e ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new HttpError(400, 'invalid_email');
  return s;
}
function validPassword(p: unknown) {
  if (typeof p !== 'string' || p.length < 10) throw new HttpError(400, 'password_too_short');
}

const TABLES = new Set(['services', 'barbers', 'bookings', 'clients', 'promos', 'products', 'plans']);
async function update(db: D1Database, table: string, id: string, v: Record<string, unknown>) {
  if (!TABLES.has(table)) throw new Error('bad table');
  const keys = Object.keys(v);
  if (!keys.length) return;
  for (const k of keys) if (!/^[a-z_]+$/.test(k)) throw new Error('bad column');
  await db.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...Object.values(v), id).run();
}
