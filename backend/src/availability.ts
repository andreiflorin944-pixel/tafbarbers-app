import { packageWindowFor } from './giftPackage';
import type { Env } from './env';
import { HttpError } from './env';
import { getBusiness } from './db';
import { iso, localToUtc } from './time';
import { blocksForDay, blocksTime } from './blocks';
import { isClubMember } from './subscriptions';
import { hoursOnDay } from './dayHours';
import { busyHints } from './barberlyBusy';

/** `membersOnly`: ora cade în intervalul „Doar membri TAF Club” (o văd doar membrii și echipa). */
export type Slot = { start: string; end: string; barberId: string; membersOnly?: boolean };

/**
 * Cine cere orele: `public` (fără cont sau client fără abonament) nu vede orele „doar membri”,
 * `member` le vede marcate, `staff` (panoul) le vede pe toate, marcate.
 */
export type Access = 'public' | 'member' | 'staff';
export const accessFor = async (env: Env, clientId: string | null | undefined): Promise<Access> =>
  (await isClubMember(env, clientId)) ? 'member' : 'public';

type Interval = { s: number; e: number }; // ms UTC

function overlaps(a: Interval, b: Interval) {
  return a.s < b.e && b.s < a.e;
}

/**
 * Frizerii activi care fac serviciul (opțional doar unul anume, sau doar cei dintr-o locație).
 * Frizerii dintr-o locație dezactivată nu mai primesc programări.
 */
export async function eligibleBarbers(env: Env, serviceId: string, barberId: string | null, locationId: string | null = null): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT b.id FROM barbers b JOIN barber_services bs ON bs.barber_id = b.id LEFT JOIN locations l ON l.id = b.location_id
     WHERE b.active = 1 AND bs.service_id = ? AND (b.location_id IS NULL OR l.active = 1)
     ${barberId ? 'AND b.id = ?' : ''} ${locationId ? 'AND b.location_id = ?' : ''} ORDER BY b.sort`,
  )
    .bind(serviceId, ...(barberId ? [barberId] : []), ...(locationId ? [locationId] : []))
    .all<{ id: string }>();
  return rows.results.map((r) => r.id);
}

/**
 * Orele libere dintr-o zi locală (fără `anyTime`, doar cele de după acum + timpul minim de anunț). Pentru „orice frizer”, fiecare oră apare o singură dată,
 * atribuită primului frizer liber (în ordinea din panou). Cu `locationId`, „orice frizer” înseamnă orice frizer din acea locație.
 */
export async function availability(
  env: Env,
  opts: {
    serviceId: string;
    barberId: string | null;
    locationId?: string | null;
    day: string;
    excludeBookingId?: string;
    access?: Access;
    anyTime?: boolean;
    /** Clientul care se programează: pentru serviciul pachetului de sezon contează dacă are voucherul. */
    clientId?: string | null;
    /** Servicii adăugate la aceeași programare: durata lor se adună, iar frizerul trebuie să le facă pe toate. */
    extraServiceIds?: string[];
  },
): Promise<Slot[]> {
  const access = opts.access ?? 'public';
  const biz = await getBusiness(env);
  const tz = env.TIMEZONE;
  const service = await env.DB.prepare('SELECT duration_min, members_only, addon, gift_package FROM services WHERE id = ? AND active = 1')
    .bind(opts.serviceId)
    .first<{ duration_min: number; members_only: number; addon: number; gift_package: number }>();
  if (!service) throw new HttpError(404, 'service_not_found');
  // „Extra fără timp” (ex. Spălat) nu se programează singur, doar se adaugă la o programare.
  if (service.addon) return [];
  // Serviciu „doar membri”: fără TAF Club nu are ore (și nu se poate programa nici trimițând ora direct).
  if (service.members_only && access === 'public') return [];
  // Pachetul de sezon (ex. Experiența TAF): doar cu voucherul pachetului și doar în zilele permise (ex. de pe 4 ianuarie).
  if (service.gift_package && access !== 'staff') {
    const w = await packageWindowFor(env, opts.clientId);
    if (!w || opts.day < w.from || (w.until && opts.day > w.until)) return [];
  }

  let barbers = await eligibleBarbers(env, opts.serviceId, opts.barberId, opts.locationId ?? null);
  // Serviciile adăugate: doar frizerii care le fac pe toate; fiecare cu durata lui (sau cea standard).
  // Extra-urile fără timp (ex. Spălat) nu schimbă orele libere: le face orice frizer și nu adaugă minute.
  let extras = [...new Set(opts.extraServiceIds ?? [])].filter((x) => x && x !== opts.serviceId);
  const extraMs = new Map<string, number>();
  if (extras.length && barbers.length) {
    const svc0 = await env.DB.prepare(`SELECT id, duration_min, addon FROM services WHERE active = 1 AND id IN (${extras.map(() => '?').join(',')})`)
      .bind(...extras)
      .all<{ id: string; duration_min: number; addon: number }>();
    if (svc0.results.length !== extras.length) throw new HttpError(404, 'service_not_found');
    extras = extras.filter((x) => !svc0.results.find((r) => r.id === x)?.addon);
  }
  if (extras.length && barbers.length) {
    const xph = extras.map(() => '?').join(',');
    const svc = await env.DB.prepare(`SELECT id, duration_min FROM services WHERE active = 1 AND id IN (${xph})`)
      .bind(...extras)
      .all<{ id: string; duration_min: number }>();
    const bph = barbers.map(() => '?').join(',');
    const rows = await env.DB.prepare(`SELECT barber_id, service_id, duration_min FROM barber_services WHERE service_id IN (${xph}) AND barber_id IN (${bph})`)
      .bind(...extras, ...barbers)
      .all<{ barber_id: string; service_id: string; duration_min: number | null }>();
    barbers = barbers.filter((b) => extras.every((x) => rows.results.some((r) => r.barber_id === b && r.service_id === x)));
    for (const b of barbers) {
      const min = extras.reduce((a, x) => a + (rows.results.find((r) => r.barber_id === b && r.service_id === x)?.duration_min ?? svc.results.find((s) => s.id === x)!.duration_min), 0);
      extraMs.set(b, min * 60_000);
    }
  }
  if (!barbers.length) return [];

  const dayStart = localToUtc(tz, opts.day, 0);
  const dayEnd = localToUtc(tz, opts.day, 24 * 60);
  const step = (biz.slotStepMin ?? 15) * 60_000;
  // Clienții nu pot lua ore trecute sau prea apropiate; panoul (`anyTime`) poate programa și acum, și în trecut.
  const earliest = opts.anyTime ? -Infinity : Date.now() + (biz.minLeadMin ?? 0) * 60_000;

  const ph = barbers.map(() => '?').join(',');
  const [own, hours, busy, off, blocks] = await Promise.all([
    env.DB.prepare(`SELECT barber_id, duration_min FROM barber_services WHERE service_id = ? AND duration_min IS NOT NULL AND barber_id IN (${ph})`)
      .bind(opts.serviceId, ...barbers)
      .all<{ barber_id: string; duration_min: number }>(),
    // Programul zilei: cel special pus pe data asta (ex. o duminică lucrătoare), altfel cel săptămânal.
    hoursOnDay(env, opts.day, barbers).then((results) => ({ results })),
    env.DB.prepare(
      `SELECT id, barber_id, starts_at, ends_at FROM bookings
       WHERE status IN ('confirmed','requested') AND barber_id IN (${ph}) AND starts_at < ? AND ends_at > ?`,
    )
      .bind(...barbers, iso(dayEnd), iso(dayStart))
      .all<{ id: string; barber_id: string; starts_at: string; ends_at: string }>(),
    env.DB.prepare(
      `SELECT barber_id, starts_at, ends_at FROM time_off
       WHERE (barber_id IS NULL OR barber_id IN (${ph})) AND starts_at < ? AND ends_at > ?`,
    )
      .bind(...barbers, iso(dayEnd), iso(dayStart))
      .all<{ barber_id: string | null; starts_at: string; ends_at: string }>(),
    blocksForDay(env, opts.day, barbers),
  ]);

  const blocked = new Map<string, Interval[]>(barbers.map((b) => [b, []]));
  for (const b of busy.results) {
    if (b.id === opts.excludeBookingId) continue;
    blocked.get(b.barber_id)!.push({ s: Date.parse(b.starts_at), e: Date.parse(b.ends_at) });
  }
  for (const t of off.results) {
    const iv = { s: Date.parse(t.starts_at), e: Date.parse(t.ends_at) };
    for (const b of t.barber_id ? [t.barber_id] : barbers) blocked.get(b)?.push(iv);
  }
  // Ore refuzate de Barberly cu puțin timp în urmă (acolo e ocupat, la noi nu se vede): clienții nu le mai văd ca libere.
  if (access !== 'staff' && !opts.anyTime) {
    for (const h of await busyHints(env, barbers)) blocked.get(h.barberId)?.push({ s: h.s, e: h.e });
  }
  // Blocurile din program: pauza, liberul, cursul etc. scot orele; „doar membri” le lasă doar pentru membri.
  const members = new Map<string, Interval[]>(barbers.map((b) => [b, []]));
  for (const k of blocks) {
    const iv = { s: k.s, e: k.e };
    for (const b of k.barberId ? [k.barberId] : barbers) (blocksTime(k.kind) ? blocked : members).get(b)?.push(iv);
  }

  const byStart = new Map<number, Slot>();
  for (const barber of barbers) {
    // Fiecare frizer cu durata lui pentru serviciu, dacă are una; altfel durata standard.
    const durMs = (own.results.find((o) => o.barber_id === barber)?.duration_min ?? service.duration_min) * 60_000 + (extraMs.get(barber) ?? 0);
    for (const h of hours.results.filter((x) => x.barber_id === barber)) {
      const winS = localToUtc(tz, opts.day, h.start_min).getTime();
      const winE = localToUtc(tz, opts.day, h.end_min).getTime();
      for (let s = winS; s + durMs <= winE; s += step) {
        const prev = byStart.get(s);
        // Ora e deja luată de un frizer liber pentru toți; una „doar membri” se poate înlocui cu una obișnuită.
        if (s < earliest || (prev && !prev.membersOnly)) continue;
        const slot = { s, e: s + durMs };
        if (blocked.get(barber)!.some((iv) => overlaps(iv, slot))) continue;
        const membersOnly = members.get(barber)!.some((iv) => overlaps(iv, slot));
        if (membersOnly && (access === 'public' || prev)) continue;
        byStart.set(s, { start: iso(new Date(s)), end: iso(new Date(s + durMs)), barberId: barber, ...(membersOnly && { membersOnly: true }) });
      }
    }
  }
  return [...byStart.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}
