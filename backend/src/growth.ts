// Mesajele automate care aduc clienții înapoi și umplu programul: „Ne e dor de tine”, ore libere de ultim moment,
// textul cardului cadou și linkurile „Programează” (Google Maps, Instagram). Textele se editează din panou, Setări → Notificări.
import { autoTranslate, pick3, type Texts3 } from './translate';
import { LANGS, langOf, localizeText } from './contentI18n';
import { availability } from './availability';
import { EMAIL_WORDS, langKey, publicBase, sendBrandEmail } from './emailLayout';
import { getBusiness, getSetting, setSetting } from './db';
import { sha256 } from './auth';
import { giftBase, quotePromo } from './giftPromo';
import { getSeasonCampaign, packageValidity } from './seasonCampaign';
import { HttpError, type Env } from './env';
import { sendPush, sendSms } from './notify';
import { giveBonus, parseReward, type Reward } from './referrals';
import { addDays, iso, localDay, localMinutes, localToUtc, QUIET_FROM, roLocal } from './time';

type Texts = Texts3;

export type WinbackSettings = {
  enabled: boolean;
  weeks: number; // după câte săptămâni fără vizită
  hour: number;
  push: boolean;
  email: boolean;
  sms: boolean;
  title: Texts;
  message: Texts; // {nume}, {salon}, {saptamani}
  bonus: boolean;
  reward: Reward;
};
export type LastMinuteSettings = {
  enabled: boolean;
  hours: number[]; // la ce ore (locale) se verifică golurile
  window: number; // golurile din următoarele N ore
  maxPerWeek: number; // de câte ori pe săptămână primește un client
  push: boolean;
  email: boolean;
  sms: boolean;
  title: Texts;
  message: Texts; // {nume}, {salon}, {ore}
};
/**
 * „Ești lângă salon”: clientul care a pornit opțiunea în aplicație trece prin zona din jurul unei locații, iar dacă
 * acolo sunt ore libere în curând primește un push. Cel mult de N ori pe săptămână, niciodată cine are deja programare.
 */
export type NearbySettings = {
  enabled: boolean;
  radius: number; // metri în jurul locației
  window: number; // golurile din următoarele N ore
  maxPerWeek: number;
  title: Texts;
  message: Texts; // {nume}, {salon}, {locatie}, {ore}
};
export type GiftCardSettings = {
  enabled: boolean;
  amounts: number[]; // sumele propuse în aplicație (lei)
  validMonths: number;
  title: Texts;
  message: Texts; // {nume}, {de_la}, {suma}, {cod}, {mesaj}, {salon}
};
/** Cererea automată de recenzie Google după o tunsoare încheiată. */
export type ReviewAutoSettings = { enabled: boolean; delayHours: number; everyDays: number };
export type LinkSettings = { appStoreUrl: string; playStoreUrl: string; googleReviewUrl: string };
/** Notificările despre programări, comenzi și carduri cadou: adminul alege dacă pleacă și pe ce canale. */
export type ChannelEvent = 'confirm' | 'cancel' | 'client_cancel' | 'booking_moved' | 'booking_request' | 'booking_request_refused' | 'booking_request_expired' | 'waitlist_slot' | 'reminder_24h' | 'reminder_2h' | 'review' | 'order_created' | 'order_ready' | 'order_cancelled' | 'gift_card' | 'sub_started' | 'sub_renewed' | 'sub_payment_failed' | 'pay_request';
export type Channel = { enabled: boolean; push: boolean; sms: boolean; email: boolean };
export const CHANNEL_EVENTS: ChannelEvent[] = ['confirm', 'cancel', 'client_cancel', 'booking_moved', 'booking_request', 'booking_request_refused', 'booking_request_expired', 'waitlist_slot', 'reminder_24h', 'reminder_2h', 'review', 'order_created', 'order_ready', 'order_cancelled', 'gift_card', 'sub_started', 'sub_renewed', 'sub_payment_failed', 'pay_request'];
export type Automations = {
  winback: WinbackSettings;
  lastMinute: LastMinuteSettings;
  nearby: NearbySettings;
  giftCard: GiftCardSettings;
  links: LinkSettings;
  reviewAuto: ReviewAutoSettings;
  channels: Record<ChannelEvent, Channel>;
  /** Codul de intrare poate fi cerut și prin SMS (varianta de rezervă când nu vine e-mailul). */
  otpSms: boolean;
};

export const DEFAULT_AUTOMATIONS: Automations = {
  winback: {
    enabled: false,
    weeks: 6,
    hour: 11,
    push: true,
    email: true,
    sms: false,
    title: { ro: 'Ne e dor de tine, {nume}!', en: 'We miss you, {nume}!', fr: 'Vous nous manquez, {nume} !' },
    message: {
      ro: 'Au trecut {saptamani} săptămâni de la ultima tunsoare la {salon}. Hai să te aranjăm din nou!',
      en: "It's been {saptamani} weeks since your last cut at {salon}. Come get a fresh one!",
      fr: 'Cela fait {saptamani} semaines depuis votre dernière coupe chez {salon}. Revenez nous voir !',
    },
    bonus: true,
    reward: { title: '10% reducere la revenire', kind: 'percent', value: 10, validDays: 21 },
  },
  lastMinute: {
    enabled: false,
    hours: [10, 14],
    window: 4,
    maxPerWeek: 1,
    push: true,
    email: false,
    sms: false,
    title: { ro: 'Avem locuri libere azi', en: 'Free spots today', fr: 'Places libres aujourd’hui' },
    message: {
      ro: '{nume}, s-au eliberat ore azi la {salon}: {ore}. Rezervă din aplicație până nu le ia altcineva.',
      en: '{nume}, spots opened up today at {salon}: {ore}. Book in the app before they’re gone.',
      fr: '{nume}, des créneaux se sont libérés aujourd’hui chez {salon} : {ore}. Réservez dans l’application.',
    },
  },
  nearby: {
    enabled: false,
    radius: 200,
    window: 3,
    maxPerWeek: 1,
    title: { ro: 'Ești aproape de {salon}', en: "You're near {salon}", fr: 'Vous êtes près de {salon}' },
    message: {
      ro: '{nume}, avem loc liber azi: {ore}. Rezervă din aplicație și treci pe la noi.',
      en: '{nume}, we have free spots today: {ore}. Book in the app and drop by.',
      fr: '{nume}, nous avons des créneaux libres aujourd’hui : {ore}. Réservez dans l’application.',
    },
  },
  giftCard: {
    enabled: true,
    amounts: [50, 100, 150, 200],
    validMonths: 12,
    title: { ro: 'Ai primit un card cadou de {suma} lei', en: 'You received a {suma} lei gift card', fr: 'Vous avez reçu une carte cadeau de {suma} lei' },
    message: {
      ro: '{nume}, {de_la} ți-a făcut cadou o tunsoare la {salon}. Codul tău: {cod}. {mesaj}',
      en: '{nume}, {de_la} gave you a gift at {salon}. Your code: {cod}. {mesaj}',
      fr: '{nume}, {de_la} vous offre un cadeau chez {salon}. Votre code : {cod}. {mesaj}',
    },
  },
  links: { appStoreUrl: '', playStoreUrl: '', googleReviewUrl: '' },
  // Oprită până o pornește proprietarul (mesajele către clienți sunt pe pauză până la plecarea din Barberly).
  reviewAuto: { enabled: false, delayHours: 2, everyDays: 60 },
  // Cum funcționa până acum: SMS la toate, plus push la reminder-e, comenzi și carduri cadou.
  channels: {
    confirm: { enabled: true, push: false, sms: true, email: false },
    cancel: { enabled: true, push: false, sms: true, email: false },
    // Confirmarea anulării făcute de client: nouă, deci pornește OPRITĂ (mesajele către clienți sunt pe pauză până la plecarea din Barberly).
    // Fără SMS: clientul tocmai a anulat din aplicație, ajunge notificarea și e-mailul.
    client_cancel: { enabled: false, push: true, sms: false, email: true },
    // Mutată de salon (altă oră sau alt frizer): ca la anulare, prin SMS, ca să afle sigur.
    booking_moved: { enabled: true, push: true, sms: true, email: false },
    booking_request: { enabled: true, push: true, sms: true, email: false },
    booking_request_refused: { enabled: true, push: true, sms: true, email: false },
    booking_request_expired: { enabled: true, push: true, sms: true, email: false },
    waitlist_slot: { enabled: true, push: true, sms: true, email: false },
    reminder_24h: { enabled: true, push: true, sms: true, email: false },
    reminder_2h: { enabled: true, push: true, sms: true, email: false },
    review: { enabled: true, push: true, sms: true, email: false },
    order_created: { enabled: true, push: true, sms: false, email: false },
    order_ready: { enabled: true, push: true, sms: true, email: false },
    order_cancelled: { enabled: true, push: true, sms: false, email: false },
    gift_card: { enabled: true, push: true, sms: true, email: false },
    sub_started: { enabled: true, push: true, sms: false, email: false },
    sub_renewed: { enabled: true, push: true, sms: false, email: true },
    // Plata automată căzută: pe toate canalele, ca clientul să afle și să-și schimbe cardul înainte să rămână fără abonament.
    sub_payment_failed: { enabled: true, push: true, sms: true, email: true },
    // Cererea de plată pleacă doar când o trimite echipa; pe toate canalele, ca să ajungă și la cine n-are notificările pornite.
    pay_request: { enabled: true, push: true, sms: true, email: true },
  },
  otpSms: true,
};

export async function getAutomations(env: Env): Promise<Automations> {
  const s = await getSetting<Partial<Automations>>(env, 'automations', {});
  const d = DEFAULT_AUTOMATIONS;
  const merge = <T extends { title?: Texts; message?: Texts }>(def: T, v: Partial<T> | undefined): T => ({
    ...def,
    ...v,
    ...(def.title && { title: { ...def.title, ...v?.title } }),
    ...(def.message && { message: { ...def.message, ...v?.message } }),
  });
  return {
    winback: { ...merge(d.winback, s.winback), reward: { ...d.winback.reward, ...s.winback?.reward } },
    lastMinute: merge(d.lastMinute, s.lastMinute),
    nearby: merge(d.nearby, s.nearby),
    giftCard: merge(d.giftCard, s.giftCard),
    links: { ...d.links, ...s.links },
    reviewAuto: { ...d.reviewAuto, ...s.reviewAuto },
    channels: Object.fromEntries(CHANNEL_EVENTS.map((k) => [k, { ...d.channels[k], ...s.channels?.[k] }])) as Automations['channels'],
    otpSms: typeof s.otpSms === 'boolean' ? s.otpSms : d.otpSms,
  };
}

/**
 * Pe ce canale pleacă o notificare. null = nu pleacă nimic: oprită (din Tablou de bord → Mesaje automate sau din Notificări),
 * ori pornită dar fără niciun canal bifat. Canalele rămân salvate cât e oprită, ca la repornire să plece pe aceleași.
 */
export async function channelsFor(env: Env, kind: ChannelEvent): Promise<Channel | null> {
  const ch = (await getAutomations(env)).channels[kind];
  return ch.enabled && (ch.sms || ch.push || ch.email) ? ch : null;
}

/** Mesajele care se pornesc și se opresc din Tablou de bord → Mesaje automate („otpSms” = codul de intrare prin SMS). */
export const MESSAGE_SWITCHES = ['confirm', 'reminder_24h', 'reminder_2h', 'cancel', 'review', 'otpSms'] as const;
export type MessageSwitch = (typeof MESSAGE_SWITCHES)[number];

/**
 * Pornește sau oprește un singur mesaj automat, fără să atingă restul setărilor (canalele bifate rămân cum erau).
 * Se salvează pe loc, din comutatorul de pe tabloul de bord.
 */
export async function switchMessage(env: Env, key: unknown, enabled: unknown) {
  if (!MESSAGE_SWITCHES.includes(key as MessageSwitch)) throw new HttpError(400, 'invalid_message');
  if (typeof enabled !== 'boolean') throw new HttpError(400, 'invalid_enabled');
  const next = await getAutomations(env);
  if (key === 'otpSms') next.otpSms = enabled;
  else next.channels[key as ChannelEvent] = { ...next.channels[key as ChannelEvent], enabled };
  await setSetting(env, 'automations', next);
  return next;
}

export async function saveAutomations(env: Env, b: Partial<Automations>) {
  const cur = await getAutomations(env);
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  const int = (v: unknown, d: number, min: number, max: number, code: string) => {
    if (v === undefined) return d;
    const n = Math.round(Number(v));
    if (!(n >= min && n <= max)) throw new HttpError(400, code);
    return n;
  };
  const texts = (v: Partial<Texts> | undefined, d: Texts, max: number): Texts => {
    const out = { ...d };
    for (const l of LANGS) if (typeof v?.[l] === 'string') out[l] = v[l]!.trim().slice(0, max);
    if (!out.ro) throw new HttpError(400, 'ro_required');
    return out;
  };
  const url = (v: unknown, d: string) => {
    if (v === undefined) return d;
    const s = String(v).trim();
    if (s && !/^https:\/\/[^\s]+$/.test(s)) throw new HttpError(400, 'invalid_url');
    return s.slice(0, 300);
  };
  const w: Partial<WinbackSettings> = b.winback ?? {};
  const l: Partial<LastMinuteSettings> = b.lastMinute ?? {};
  const g: Partial<GiftCardSettings> = b.giftCard ?? {};
  const nb: Partial<NearbySettings> = b.nearby ?? {};
  const hours = l.hours === undefined ? cur.lastMinute.hours : [...new Set((Array.isArray(l.hours) ? l.hours : []).map(Number))].sort((x, y) => x - y);
  if (!hours.length || hours.length > 4 || hours.some((h) => !(Number.isInteger(h) && h >= 7 && h <= 20))) throw new HttpError(400, 'invalid_hour');
  const amounts =
    g.amounts === undefined ? cur.giftCard.amounts : [...new Set((Array.isArray(g.amounts) ? g.amounts : []).map(Number))].filter((n) => n > 0).sort((x, y) => x - y);
  if (!amounts.length || amounts.length > 6 || amounts.some((n) => !(Number.isInteger(n) && n >= 10 && n <= 5000))) throw new HttpError(400, 'invalid_amount');
  const next: Automations = {
    winback: {
      enabled: bool(w.enabled, cur.winback.enabled),
      weeks: int(w.weeks, cur.winback.weeks, 2, 52, 'invalid_weeks'),
      hour: int(w.hour, cur.winback.hour, 7, 21, 'invalid_hour'),
      push: bool(w.push, cur.winback.push),
      email: bool(w.email, cur.winback.email),
      sms: bool(w.sms, cur.winback.sms),
      title: texts(w.title, cur.winback.title, 80),
      message: texts(w.message, cur.winback.message, 300),
      bonus: bool(w.bonus, cur.winback.bonus),
      reward: w.reward ? parseReward(w.reward) : cur.winback.reward,
    },
    lastMinute: {
      enabled: bool(l.enabled, cur.lastMinute.enabled),
      hours,
      window: int(l.window, cur.lastMinute.window, 1, 10, 'invalid_window'),
      maxPerWeek: int(l.maxPerWeek, cur.lastMinute.maxPerWeek, 1, 7, 'invalid_max'),
      push: bool(l.push, cur.lastMinute.push),
      email: bool(l.email, cur.lastMinute.email),
      sms: bool(l.sms, cur.lastMinute.sms),
      title: texts(l.title, cur.lastMinute.title, 80),
      message: texts(l.message, cur.lastMinute.message, 300),
    },
    nearby: {
      enabled: bool(nb.enabled, cur.nearby.enabled),
      radius: int(nb.radius, cur.nearby.radius, 100, 1000, 'invalid_radius'),
      window: int(nb.window, cur.nearby.window, 1, 10, 'invalid_window'),
      maxPerWeek: int(nb.maxPerWeek, cur.nearby.maxPerWeek, 1, 7, 'invalid_max'),
      title: texts(nb.title, cur.nearby.title, 80),
      message: texts(nb.message, cur.nearby.message, 300),
    },
    giftCard: {
      enabled: bool(g.enabled, cur.giftCard.enabled),
      amounts,
      validMonths: int(g.validMonths, cur.giftCard.validMonths, 1, 36, 'invalid_months'),
      title: texts(g.title, cur.giftCard.title, 80),
      message: texts(g.message, cur.giftCard.message, 300),
    },
    links: {
      appStoreUrl: url(b.links?.appStoreUrl, cur.links.appStoreUrl),
      playStoreUrl: url(b.links?.playStoreUrl, cur.links.playStoreUrl),
      googleReviewUrl: url(b.links?.googleReviewUrl, cur.links.googleReviewUrl),
    },
    reviewAuto: {
      enabled: bool(b.reviewAuto?.enabled, cur.reviewAuto.enabled),
      delayHours: int(b.reviewAuto?.delayHours, cur.reviewAuto.delayHours, 1, 48, 'invalid_hours'),
      everyDays: int(b.reviewAuto?.everyDays, cur.reviewAuto.everyDays, 1, 365, 'invalid_days'),
    },
    channels: Object.fromEntries(
      CHANNEL_EVENTS.map((k) => {
        const v: Partial<Channel> = b.channels?.[k] ?? {};
        const d = cur.channels[k];
        return [k, { enabled: bool(v.enabled, d.enabled), push: bool(v.push, d.push), sms: bool(v.sms, d.sms), email: bool(v.email, d.email) }];
      }),
    ) as Automations['channels'],
    otpSms: bool(b.otpSms, cur.otpSms),
  };
  // Engleza și franceza se completează singure din română.
  for (const k of ['winback', 'lastMinute', 'nearby', 'giftCard'] as const) {
    next[k].title = await autoTranslate(env, cur[k].title, next[k].title);
    next[k].message = await autoTranslate(env, cur[k].message, next[k].message);
  }
  await setSetting(env, 'automations', next);
  return next;
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? '';
export function fillText(t: string, vars: Record<string, string>) {
  let s = t;
  for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, v);
  // „{nume}, …” fără nume: scoatem virgula rămasă la început și spațiile duble.
  return s.replace(/^\s*,\s*/, '').replace(/\s+([!,.?])/g, '$1').replace(/\s{2,}/g, ' ').trim();
}
async function pushTokens(env: Env, clientId: string) {
  const t = await env.DB.prepare('SELECT token FROM push_tokens WHERE client_id = ?').bind(clientId).all<{ token: string }>();
  return t.results.map((x) => x.token);
}

// --- „Ne e dor de tine” ---

/** Câți clienți primesc „Ne e dor de tine” la o rulare (la 5 minute): pornirea lui nu trimite sute de mesaje odată. */
const WINBACK_PER_RUN = 20;

/**
 * Clienții care nu au mai venit de N săptămâni și nu au nimic programat primesc o dată (pe fiecare absență) mesajul,
 * opțional cu un bonus. Push oricui are aplicația; e-mail și SMS doar cu acordul pentru oferte.
 */
export async function sendWinback(env: Env, now = new Date()) {
  const { winback: s } = await getAutomations(env);
  if (!s.enabled) return 0;
  const tz = env.TIMEZONE || 'Europe/Bucharest';
  // Doar de la ora aleasă până la 22:00: noaptea nu trimitem oferte (cine n-a primit azi primește mâine).
  const min = localMinutes(tz, now);
  if (min < s.hour * 60 || min >= QUIET_FROM) return 0;
  const nowIso = iso(now);
  const cutoff = iso(new Date(now.getTime() - s.weeks * 7 * 86_400_000));
  const oldest = iso(new Date(now.getTime() - 400 * 86_400_000)); // după peste un an nu mai insistăm
  const rows = await env.DB.prepare(
    `SELECT c.id, c.name, c.phone, c.email, c.lang, c.marketing_sms, c.marketing_email, v.last FROM clients c
     JOIN (SELECT client_id, max(starts_at) AS last FROM bookings WHERE status IN ('completed','confirmed') AND starts_at <= ? GROUP BY client_id) v ON v.client_id = c.id
     WHERE c.deleted_at IS NULL AND v.last < ? AND v.last > ? AND (c.winback_at IS NULL OR c.winback_at < v.last)
       AND NOT EXISTS (SELECT 1 FROM bookings f WHERE f.client_id = c.id AND f.status IN ('confirmed','requested') AND f.starts_at > ?)
     LIMIT ${WINBACK_PER_RUN}`,
  )
    .bind(nowIso, cutoff, oldest, nowIso)
    .all<{ id: string; name: string; phone: string; email: string | null; lang: string; marketing_sms: number; marketing_email: number; last: string }>();
  if (!rows.results.length) return 0;
  const shop = (await getBusiness(env)).name;
  let n = 0;
  for (const c of rows.results) {
    const claimed = await env.DB.prepare('UPDATE clients SET winback_at = ? WHERE id = ? AND (winback_at IS NULL OR winback_at < ?)').bind(nowIso, c.id, c.last).run();
    if (!claimed.meta.changes) continue;
    n++;
    const lang = langOf(c.lang);
    const weeks = String(Math.floor((now.getTime() - Date.parse(c.last)) / (7 * 86_400_000)));
    const vars = { nume: firstName(c.name), salon: shop, saptamani: weeks };
    const title = fillText(pick3(s.title, lang), vars);
    let body = fillText(pick3(s.message, lang), vars);
    if (s.bonus) {
      await giveBonus(env, c.id, s.reward, 'manual');
      const gift = await localizeText(env, lang, s.reward.title);
      body += { ro: ` Cadou: ${gift}.`, en: ` Gift: ${gift}.`, fr: ` Cadeau : ${gift}.`, ar: ` هديتك: ${gift}.` }[lang];
    }
    if (s.push) {
      const tokens = await pushTokens(env, c.id);
      if (tokens.length) await sendPush(env, { kind: 'winback' }, tokens, title, body, { screen: s.bonus ? 'rewards' : 'book' });
    }
    if (s.email && c.marketing_email && c.email) await sendBrandEmail(env, { kind: 'winback', recipient: c.email }, title, { lang, title, body, transactional: false, button: publicBase(env) ? { label: EMAIL_WORDS[langKey(lang)].book, url: publicBase(env) } : undefined });
    if (s.sms && c.marketing_sms) await sendSms(env, { kind: 'winback', recipient: c.phone }, `${title} ${body}`);
  }
  return n;
}

// --- Ore libere de ultim moment ---

/** Orele libere de azi din următoarele `window` ore, la toți frizerii (pentru serviciul cel mai des rezervat). */
export async function freeSlotsSoon(env: Env, now: Date, windowHours: number) {
  const tz = env.TIMEZONE || 'Europe/Bucharest';
  const day = localDay(tz, now);
  const svc = await env.DB.prepare(
    `SELECT s.id FROM services s LEFT JOIN bookings b ON b.service_id = s.id AND b.created_at > ?
     WHERE s.active = 1 AND s.addon = 0 AND s.gift_package = 0 GROUP BY s.id ORDER BY count(b.id) DESC, s.sort LIMIT 1`,
  )
    .bind(iso(new Date(now.getTime() - 90 * 86_400_000)))
    .first<{ id: string }>();
  if (!svc) return [];
  const until = now.getTime() + windowHours * 3_600_000;
  const slots = await availability(env, { serviceId: svc.id, barberId: null, day });
  const rows = (
    await env.DB.prepare('SELECT b.id, b.name, l.name AS location FROM barbers b LEFT JOIN locations l ON l.id = b.location_id').all<{ id: string; name: string; location: string | null }>()
  ).results;
  const names = new Map(rows.map((b) => [b.id, b]));
  // Cu mai multe locații, fiecare oră spune și locația (altfel clientul nu știe unde e golul).
  const many = ((await env.DB.prepare('SELECT count(*) AS n FROM locations WHERE active = 1').first<{ n: number }>())?.n ?? 0) > 1;
  return slots
    .filter((s) => Date.parse(s.start) > now.getTime() + 30 * 60_000 && Date.parse(s.start) <= until)
    .map((s) => ({ ...s, barberName: names.get(s.barberId)?.name ?? '', locationName: many ? (names.get(s.barberId)?.location ?? '') : '' }));
}

/** Câți clienți primesc anunțul la o oră aleasă: fiecare înseamnă câteva cereri, iar un Worker are o limită de cereri pe rulare. */
const LAST_MINUTE_PER_RUN = 100;

/**
 * La orele alese, dacă azi mai sunt goluri în următoarele ore, clienții cu notificările pentru oferte pornite
 * primesc un push (cel mult de N ori pe săptămână, niciodată cei care au deja programare azi).
 */
export async function sendLastMinute(env: Env, now = new Date()) {
  const { lastMinute: s } = await getAutomations(env);
  if (!s.enabled) return 0;
  const tz = env.TIMEZONE || 'Europe/Bucharest';
  const min = localMinutes(tz, now);
  const hour = s.hours.find((h) => min >= h * 60 && min < h * 60 + 30);
  if (hour === undefined) return 0;
  const day = localDay(tz, now);
  const key = `${day}-${hour}`;
  const state = await getSetting<{ lastMinute?: string }>(env, 'automation_state', {});
  if (state.lastMinute === key) return 0;
  await setSetting(env, 'automation_state', { ...state, lastMinute: key });

  const free = await freeSlotsSoon(env, now, s.window);
  if (!free.length) return 0;
  const ore = free
    .slice(0, 4)
    .map((x) => {
      const who = [x.barberName, x.locationName].filter(Boolean).join(', ');
      return `${roLocal(x.start).hm}${who ? ` (${who})` : ''}`;
    })
    .join(', ');
  const nowIso = iso(now);
  const dayStart = iso(localToUtc(tz, day, 0));
  // Cel mult `maxPerWeek` mesaje pe săptămână: între două mesaje trec cel puțin 7 / maxPerWeek zile.
  const since = iso(new Date(Math.min(Date.parse(dayStart), now.getTime() - (7 / s.maxPerWeek) * 86_400_000 + 3_600_000)));
  const reach = [
    ...(s.push ? ['(c.marketing_push = 1 AND EXISTS (SELECT 1 FROM push_tokens p WHERE p.client_id = c.id))'] : []),
    ...(s.email ? ["(c.marketing_email = 1 AND coalesce(c.email, '') != '')"] : []),
    ...(s.sms ? ['c.marketing_sms = 1'] : []),
  ];
  if (!reach.length) return 0;
  const rows = await env.DB.prepare(
    `SELECT c.id, c.name, c.phone, c.email, c.lang, c.marketing_sms, c.marketing_email, c.marketing_push FROM clients c
     WHERE c.deleted_at IS NULL
       AND (c.lastminute_at IS NULL OR c.lastminute_at < ?)
       AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.client_id = c.id AND b.status IN ('confirmed','requested') AND b.starts_at > ?)
       AND (${reach.join(' OR ')})
     LIMIT ${LAST_MINUTE_PER_RUN}`,
  )
    .bind(since, dayStart)
    .all<{ id: string; name: string; phone: string; email: string | null; lang: string; marketing_sms: number; marketing_email: number; marketing_push: number }>();
  const shop = (await getBusiness(env)).name;
  let n = 0;
  for (const c of rows.results) {
    const claimed = await env.DB.prepare('UPDATE clients SET lastminute_at = ? WHERE id = ? AND (lastminute_at IS NULL OR lastminute_at < ?)').bind(nowIso, c.id, since).run();
    if (!claimed.meta.changes) continue;
    const lang = langOf(c.lang);
    const vars = { nume: firstName(c.name), salon: shop, ore };
    const title = fillText(pick3(s.title, lang), vars);
    const body = fillText(pick3(s.message, lang), vars);
    if (s.push && c.marketing_push) await sendPush(env, { kind: 'last_minute' }, await pushTokens(env, c.id), title, body, { screen: 'book' });
    if (s.email && c.marketing_email && c.email) await sendBrandEmail(env, { kind: 'last_minute', recipient: c.email }, title, { lang, title, body, transactional: false, details: [[EMAIL_WORDS[langKey(lang)].times, ore]], button: publicBase(env) ? { label: EMAIL_WORDS[langKey(lang)].book, url: publicBase(env) } : undefined });
    if (s.sms && c.marketing_sms) await sendSms(env, { kind: 'last_minute', recipient: c.phone }, `${title}: ${body}`);
    n++;
  }
  return n;
}

// --- „Ești lângă salon” ---

/** Ce are nevoie aplicația ca să urmărească zonele (doar locațiile active cu coordonate). Nimic, cât e oprit. */
export async function nearbyConfig(env: Env) {
  const { nearby: s } = await getAutomations(env);
  if (!s.enabled) return { enabled: false, radius: s.radius, locations: [] as Array<{ id: string; lat: number; lng: number }> };
  const r = await env.DB.prepare('SELECT * FROM locations WHERE active = 1').all<{ id: string; lat?: number | null; lng?: number | null }>();
  const locations = r.results.filter((l) => typeof l.lat === 'number' && typeof l.lng === 'number').map((l) => ({ id: l.id, lat: l.lat!, lng: l.lng! }));
  return { enabled: locations.length > 0, radius: s.radius, locations };
}

/**
 * Telefonul clientului a intrat în zona unei locații. Pleacă un push doar dacă: e pornit, clientul vrea oferte și are
 * aplicația cu notificări, n-a mai primit mesajul de curând, n-are nimic programat și locația are ore libere în curând
 * (deci e și deschisă). Răspunsul spune doar dacă a plecat, nu de ce nu.
 */
export async function sendNearby(env: Env, clientId: string, locationId: unknown, now = new Date()) {
  const { nearby: s } = await getAutomations(env);
  if (!s.enabled || typeof locationId !== 'string') return false;
  const loc = await env.DB.prepare('SELECT id, name FROM locations WHERE id = ? AND active = 1').bind(locationId).first<{ id: string; name: string }>();
  if (!loc) return false;
  const nowIso = iso(now);
  const since = iso(new Date(now.getTime() - (7 / s.maxPerWeek) * 86_400_000 + 3_600_000));
  const c = await env.DB.prepare(
    `SELECT c.id, c.name, c.lang FROM clients c
     WHERE c.id = ? AND c.deleted_at IS NULL AND c.marketing_push = 1
       AND (c.nearby_at IS NULL OR c.nearby_at < ?)
       AND EXISTS (SELECT 1 FROM push_tokens p WHERE p.client_id = c.id)
       AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.client_id = c.id AND b.status IN ('confirmed','requested') AND b.starts_at > ?)`,
  )
    .bind(clientId, since, nowIso)
    .first<{ id: string; name: string; lang: string }>();
  if (!c) return false;
  const barbers = new Set(
    (await env.DB.prepare('SELECT id FROM barbers WHERE location_id = ? AND active = 1').bind(loc.id).all<{ id: string }>()).results.map((b) => b.id),
  );
  const free = (await freeSlotsSoon(env, now, s.window)).filter((x) => barbers.has(x.barberId));
  if (!free.length) return false;
  const claimed = await env.DB.prepare('UPDATE clients SET nearby_at = ? WHERE id = ? AND (nearby_at IS NULL OR nearby_at < ?)').bind(nowIso, c.id, since).run();
  if (!claimed.meta.changes) return false;
  const lang = langOf(c.lang);
  const ore = free
    .slice(0, 3)
    .map((x) => `${roLocal(x.start).hm}${x.barberName ? ` (${x.barberName})` : ''}`)
    .join(', ');
  const vars = { nume: firstName(c.name), salon: (await getBusiness(env)).name, locatie: loc.name, ore };
  await sendPush(env, { kind: 'nearby' }, await pushTokens(env, c.id), fillText(pick3(s.title, lang), vars), fillText(pick3(s.message, lang), vars), {
    screen: 'book',
  });
  return true;
}

// --- Carduri cadou ---

export type GiftCardRow = {
  id: string;
  code: string;
  amount_bani: number;
  balance_bani: number;
  buyer_client_id: string | null;
  recipient_name: string;
  recipient_phone: string | null;
  message: string;
  status: string;
  paid_by: string | null;
  paid_at: string | null;
  expires_at: string | null;
  created_at: string;
  pay_method?: string | null;
  price_bani?: number | null;
  promo_code?: string | null;
  package_name?: string | null;
  package_items?: string | null;
  valid_from?: string | null;
  booking_id?: string | null;
  web_buyer_name?: string | null;
  buyer_name?: string | null;
  web_buyer_phone?: string | null;
  web_buyer_email?: string | null;
  paid_by_name?: string | null;
};
export const giftCard = (r: GiftCardRow, showCode: boolean) => {
  const expired = r.status === 'active' && !!r.expires_at && r.expires_at < iso(new Date());
  return {
    id: r.id,
    // Codul se vede doar când cardul e plătit (altfel ar putea fi folosit înainte de plată).
    code: showCode && r.status !== 'pending' ? r.code : null,
    amount: r.amount_bani / 100,
    // Cât s-a plătit (mai puțin decât valoarea, cu un cod de reducere) și codul folosit.
    price: (r.price_bani ?? r.amount_bani) / 100,
    ...(r.promo_code !== undefined && { promoCode: r.promo_code }),
    ...(r.package_name !== undefined && { packageName: r.package_name, packageItems: r.package_items ?? null }),
    ...(r.valid_from !== undefined && { validFrom: r.valid_from ?? null }),
    balance: r.balance_bani / 100,
    recipientName: r.recipient_name,
    recipientPhone: r.recipient_phone,
    message: r.message,
    status: (expired ? 'expired' : r.status) as 'pending' | 'active' | 'used' | 'cancelled' | 'expired',
    paidAt: r.paid_at,
    payMethod: r.pay_method ?? null,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    ...(r.buyer_name !== undefined && { buyerName: r.buyer_name }),
    ...(r.paid_by_name !== undefined && { paidByName: r.paid_by_name }),
    ...(r.web_buyer_phone !== undefined && { buyerPhone: r.web_buyer_phone ?? null, buyerEmail: r.web_buyer_email ?? null }),
  };
};

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(8));
  const s = [...b].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
  return `TAF-${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Clientul cumpără din aplicație un card cadou: rămâne „de plătit” până îl încasează echipa (sau, mai târziu, plata cu cardul). */
export async function createGiftCard(env: Env, buyerId: string | null, b: { amount?: number; recipientName?: string; recipientPhone?: string | null; message?: string; promoCode?: unknown }) {
  const s = (await getAutomations(env)).giftCard;
  if (buyerId && !s.enabled) throw new HttpError(409, 'gift_cards_off');
  const amount = Math.round(Number(b.amount));
  if (!(amount >= 10 && amount <= 5000)) throw new HttpError(400, 'invalid_amount');
  if (buyerId) {
    const pending = await env.DB.prepare(`SELECT count(*) AS n FROM gift_cards WHERE buyer_client_id = ? AND status = 'pending'`).bind(buyerId).first<{ n: number }>();
    if ((pending?.n ?? 0) >= 5) throw new HttpError(429, 'too_many_gift_cards');
  }
  // Cod de reducere (Marketing → Coduri reducere card cadou): cardul are valoarea întreagă, cumpărătorul plătește mai puțin.
  // Pachetul de sezon (ex. Experiența TAF, valoare 180 lei, la ofertă 149,99): cardul valorează 180, se plătește prețul ofertei.
  const base = await giftBase(env, amount);
  // Pachetul se programează din contul celui care îl primește, găsit după telefon: fără număr, n-ar avea cu ce să intre.
  if (base.pkg && !b.recipientPhone) throw new HttpError(400, 'recipient_phone_required');
  const promo = b.promoCode ? await quotePromo(env, b.promoCode, amount, base.priceBani) : null;
  const priceBani = promo ? promo.priceBani : base.priceBani !== amount * 100 ? base.priceBani : null;
  const id = 'gc_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  for (let i = 0; i < 5; i++) {
    const r = await env.DB.prepare(
      `INSERT OR IGNORE INTO gift_cards (id, code, amount_bani, balance_bani, buyer_client_id, recipient_name, recipient_phone, message, price_bani, promo_code_id, package_name, package_items) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, newCode(), amount * 100, amount * 100, buyerId, String(b.recipientName ?? '').trim().slice(0, 80), b.recipientPhone ?? null, String(b.message ?? '').trim().slice(0, 200), priceBani, promo?.id ?? null, base.pkg?.name ?? null, base.pkg?.items ?? null)
      .run();
    if (r.meta.changes) return id;
  }
  throw new HttpError(500, 'server_error');
}

/** Echipa încasează cardul la salon: devine activ, iar destinatarul primește codul (SMS și push, dacă are aplicația). */
export async function activateGiftCard(env: Env, id: string, adminId: string | null, pay?: { method: string; ref: string }) {
  const s = (await getAutomations(env)).giftCard;
  const now = new Date();
  // Valabil până la sfârșitul ultimei zile, ora României (vara și iarna), socotit de la ziua locală de azi.
  const tz = env.TIMEZONE || 'Europe/Bucharest';
  let expires = iso(new Date(localToUtc(tz, addDays(localDay(tz, now), Math.round(s.validMonths * 30.5)), 1440).getTime() - 1000));
  // Voucherul pachetului de sezon: valabil de la ziua din campanie (ex. 1 ianuarie), atâtea zile (ex. 60).
  let validFrom: string | null = null;
  const pk = await env.DB.prepare('SELECT package_name FROM gift_cards WHERE id = ?').bind(id).first<{ package_name: string | null }>();
  if (pk?.package_name) {
    const v = packageValidity(env, await getSeasonCampaign(env));
    if (v) {
      expires = v.expiresAt;
      validFrom = v.validFrom;
    }
  }
  const r = await env.DB.prepare(
    `UPDATE gift_cards SET status = 'active', paid_by = ?, paid_at = ?, expires_at = ?, valid_from = ?, pay_method = coalesce(?, pay_method), payment_ref = coalesce(?, payment_ref)
     WHERE id = ? AND status = 'pending'`,
  )
    .bind(adminId, iso(now), expires, validFrom, pay?.method ?? null, pay?.ref ?? null, id)
    .run();
  if (!r.meta.changes) throw new HttpError(409, 'not_pending');
  const g = (await env.DB.prepare(
    `SELECT g.*, coalesce(b.name, g.web_buyer_name) AS buyer_name FROM gift_cards g LEFT JOIN clients b ON b.id = g.buyer_client_id WHERE g.id = ?`,
  )
    .bind(id)
    .first<GiftCardRow>())!;
  // Pachetul de sezon (ex. Experiența TAF) e o surpriză: cel care îl primește nu află nimic la cumpărare (fără SMS, push sau e-mail).
  // Îl găsește în aplicație când intră cu numărul lui; cumpărătorul primește cadoul pe e-mail, gata de printat.
  if (g.recipient_phone && !g.package_name) {
    const shop = (await getBusiness(env)).name;
    // Push și e-mail doar pe un cont cu numărul dovedit (SMS-ul pleacă oricum pe număr, la cine îl are).
    const rc = await env.DB.prepare('SELECT id, name, lang FROM clients WHERE phone = ? AND deleted_at IS NULL AND coalesce(phone_unverified, 0) = 0').bind(g.recipient_phone).first<{ id: string; name: string; lang: string }>();
    const lang = langOf(rc?.lang ?? 'ro');
    const vars = {
      nume: firstName(g.recipient_name || rc?.name || ''),
      de_la: firstName(g.buyer_name ?? '') || { ro: 'un prieten', en: 'a friend', fr: 'un ami', ar: 'صديق' }[lang],
      suma: String(g.amount_bani / 100),
      cod: g.code,
      mesaj: g.message,
      salon: shop,
    };
    const title = fillText(pick3(s.title, lang), vars);
    const body = fillText(pick3(s.message, lang), vars);
    const ch = await channelsFor(env, 'gift_card');
    if (rc && ch?.push) {
      const tokens = await pushTokens(env, rc.id);
      if (tokens.length) await sendPush(env, { kind: 'gift_card' }, tokens, title, body, { screen: 'rewards' });
    }
    if (rc && ch?.email) {
      const em = await env.DB.prepare('SELECT email FROM clients WHERE id = ?').bind(rc.id).first<{ email: string | null }>();
      if (em?.email) {
        // Codul și suma apar pe cardul desenat în e-mail; propoziția cu codul din text nu se mai repetă.
        const text = body.replace(new RegExp(`[^.!?]*${g.code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^.!?]*[.!?]?\\s*`), '').trim() || body;
        await sendBrandEmail(env, { kind: 'gift_card', recipient: em.email }, title, {
          lang,
          title,
          body: text,
          transactional: true,
          gift: { amount: `${vars.suma} lei`, code: g.code },
          button: publicBase(env) ? { label: EMAIL_WORDS[langKey(lang)].useGift, url: publicBase(env) } : undefined,
        });
      }
    }
    // Cardul cadou e o tranzacție, nu o reclamă: SMS-ul pleacă și fără acord pentru oferte.
    if (ch?.sms) await sendSms(env, { kind: 'gift_card', recipient: g.recipient_phone }, `${title}. ${body}`);
  }
  if (g.package_name && publicBase(env)) {
    // Cumpărătorul (de pe site sau din aplicație) primește cadoul în PDF, față și spate, de printat și pus sub brad.
    const to = g.web_buyer_email || (g.buyer_client_id ? (await env.DB.prepare('SELECT email FROM clients WHERE id = ?').bind(g.buyer_client_id).first<{ email: string | null }>())?.email : null);
    if (to) {
      const shop = (await getBusiness(env)).name;
      const pdf = await giftPdfUrl(env, publicBase(env), g.id);
      await sendBrandEmail(
        env,
        { kind: 'gift_card', recipient: to },
        `Cadoul tău ${g.package_name} e gata 🎁`,
        {
          lang: 'ro',
          title: 'Mulțumim! Cadoul e gata',
          body: `${g.package_name}${g.recipient_name ? ` pentru ${g.recipient_name}` : ''} e plătit. Cadoul e atașat în PDF, cu fața și spatele: îl poți printa și pune sub brad. ${g.recipient_name ? firstName(g.recipient_name) : 'Cel care îl primește'} nu primește niciun mesaj de la noi, ca să rămână surpriză. Scanează codul de pe spate, instalează aplicația ${shop}, intră cu numărul lui de telefon și găsește cadoul în cont.`,
          transactional: true,
          button: { label: 'Descarcă cadoul (PDF)', url: pdf },
        },
        [{ filename: `Cadou ${g.package_name}.pdf`, path: pdf }],
      ).catch((e) => console.error('gift package email', e));
    }
  } else if (g.web_buyer_email && publicBase(env)) {
    // Cumpărat de pe site (fără cont): cumpărătorul primește voucherul pe e-mail, cu linkul de printat. E chitanța lui, deci pleacă mereu.
    const shop = (await getBusiness(env)).name;
    const subject = `Voucherul tău cadou ${shop} · ${g.amount_bani / 100} lei`;
    await sendBrandEmail(env, { kind: 'gift_card', recipient: g.web_buyer_email }, subject, {
      lang: 'ro',
      title: 'Mulțumim! Voucherul e gata',
      body: `Cardul cadou${g.recipient_name ? ` pentru ${g.recipient_name}` : ''} e plătit și activ. Îl poți printa sau trimite de la linkul de mai jos.${g.recipient_phone ? ' Cel care îl primește are codul și prin SMS.' : ''}`,
      transactional: true,
      gift: { amount: `${g.amount_bani / 100} lei`, code: g.code },
      button: { label: 'Deschide voucherul', url: await voucherUrl(env, publicBase(env), g.id) },
    }).catch((e) => console.error('gift web email', e));
  }
  return g;
}

/** Cheia din linkul voucherului cumpărat de pe site: fără ea, nimeni nu vede codul unui card doar ghicind id-ul. */
export const voucherKey = async (env: Env, id: string) => (await sha256(`gift-web:${env.SOCIAL_KEY ?? env.ADMIN_SETUP_KEY ?? ''}:${id}`)).slice(0, 24);
/** Linkul PDF-ului de printat al cadoului (pachetul de sezon), cu aceeași cheie ca voucherul. */
export const giftPdfUrl = async (env: Env, base: string, id: string) => `${base}/cadou/pdf?id=${encodeURIComponent(id)}&k=${await voucherKey(env, id)}`;
export const voucherUrl = async (env: Env, base: string, id: string) => `${base}/cadou/gata?id=${encodeURIComponent(id)}&k=${await voucherKey(env, id)}`;

/** Folosește (o parte din) card la plata unei tunsori. Întoarce suma scăzută, în bani. */
export async function redeemGiftCard(env: Env, code: string, wantBani: number) {
  const c = String(code ?? '').trim().toUpperCase().replace(/\s+/g, '');
  const norm = c.startsWith('TAF-') ? c : c.length === 8 ? `TAF-${c.slice(0, 4)}-${c.slice(4)}` : c;
  const g = await env.DB.prepare('SELECT * FROM gift_cards WHERE code = ?').bind(norm).first<GiftCardRow>();
  if (!g || g.status !== 'active') throw new HttpError(404, 'gift_card_not_found');
  if (g.expires_at && g.expires_at < iso(new Date())) throw new HttpError(409, 'gift_card_expired');
  if (g.valid_from && localDay(env.TIMEZONE || 'Europe/Bucharest', new Date()) < g.valid_from) throw new HttpError(409, 'gift_card_not_yet');
  const take = Math.min(g.balance_bani, Math.max(0, Math.round(wantBani)));
  if (!take) throw new HttpError(409, 'gift_card_empty');
  const r = await env.DB.prepare(
    `UPDATE gift_cards SET balance_bani = balance_bani - ?, status = CASE WHEN balance_bani - ? <= 0 THEN 'used' ELSE status END
     WHERE id = ? AND status = 'active' AND balance_bani >= ?`,
  )
    .bind(take, take, g.id, take)
    .run();
  if (!r.meta.changes) throw new HttpError(409, 'gift_card_empty');
  return { id: g.id, take };
}

export async function refundGiftCard(env: Env, id: string, bani: number) {
  await env.DB.prepare(`UPDATE gift_cards SET balance_bani = min(amount_bani, balance_bani + ?), status = CASE WHEN status = 'used' THEN 'active' ELSE status END WHERE id = ?`)
    .bind(bani, id)
    .run();
}
