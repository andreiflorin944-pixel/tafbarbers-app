import { Hono, type Context, type Next } from 'hono';
import { normalizePhone } from './auth';
import { HOLDS_SLOT } from './bookings';
import { getBusiness, getSetting, setSetting } from './db';
import { HttpError, type AppEnv, type Env } from './env';
import { seal, unseal } from './social';
import { blockOccurrences } from './blocks';
import { dayOverrides, type DayHours } from './dayHours';
import { addDays, iso, localDay, localToUtc, roLocal, weekdayOf } from './time';
import { WALKIN_ID, WALKIN_LABEL, WALKIN_NAME_SQL } from './walkin';

// Calendarul invers, cât timp se lucrează pe ambele: fiecare programare făcută la noi (aplicație, site, panou) se pune și
// în calendarul Barberly, prin API-ul lor de programări (X-Api-Key), ca ora să fie ocupată și acolo. Mutarea la noi o mută
// și acolo, anularea la noi o anulează și acolo. Programările venite din Barberly (barberly_ref) nu se trimit înapoi.
// În Barberly „clientul” e numărul salonului (setat în panou), ca Barberly să nu-i trimită clientului SMS-uri în plus;
// numele clientului real stă în notiță. E-mailul pe care Barberly îl trimite apoi pentru ea e ignorat la import.

export type PushSettings = {
  enabled: boolean;
  keySealed: string | null;
  keyHint: string;
  locationId: string;
  phone: string; // „clientul” din Barberly pentru programările trimise de noi (numărul salonului)
  // Saloanele care cer clienți înregistrați: contul de client Barberly sub care se pun programările (doar id-ul și numele; parola nu se păstrează).
  customerId: string;
  customerName: string;
  barbers: Record<string, string>; // frizerul nostru → membrul echipei din Barberly
  services: Record<string, string>; // serviciul nostru → serviciul din Barberly
};
const KEY = 'barberly_push';
const EMPTY: PushSettings = { enabled: false, keySealed: null, keyHint: '', locationId: '', phone: '', customerId: '', customerName: '', barbers: {}, services: {} };
export const getPushSettings = async (env: Env) => ({ ...EMPTY, ...(await getSetting<Partial<PushSettings>>(env, KEY, {})) });

/** Numărul folosit ca „client” în Barberly: e-mailurile Barberly pentru el sunt programările trimise de noi. */
export async function pushedPhone(env: Env): Promise<string | null> {
  const s = await getPushSettings(env);
  return s.keySealed && s.phone ? s.phone : null;
}

const apiBase = (env: Env) => (env.BARBERLY_API_BASE || 'https://booking-api.barberly.com').replace(/\/+$/, '');

async function bapi<T>(env: Env, apiKey: string, method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(apiBase(env) + path, {
    method,
    headers: { 'X-Api-Key': apiKey, Accept: 'application/json', ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let j: unknown = null;
  try {
    j = text ? JSON.parse(text) : null;
  } catch {
    j = null;
  }
  if (!r.ok) {
    const p = (j ?? {}) as { title?: string; detail?: string; errors?: Record<string, string[]> };
    const errs = p.errors ? Object.values(p.errors).flat().join(' ') : '';
    const why = [p.detail || p.title, errs].filter(Boolean).join(' ') || text.slice(0, 200);
    const account = path.startsWith('/v1/accounts');
    throw new Error(
      (r.status === 401 || r.status === 403) && !account
        ? 'Barberly nu acceptă cheia (verific-o în Barberly → API de rezervare).'
        : account && r.status === 401
          ? 'Parola sau codul nu sunt bune.'
          : `Barberly ${r.status}: ${why}`.slice(0, 300),
    );
  }
  return j as T;
}

type BLocation = { id: string; name: string };
type BTeam = { id: string; firstName: string; lastName?: string | null };
type BService = { id: string; name: string; duration: number };
type BBooking = { id: string; status?: string };

export async function barberlyCatalog(env: Env, apiKey: string, locationId?: string) {
  const locations = await bapi<BLocation[]>(env, apiKey, 'GET', '/v1/locations');
  const loc = locationId && locations.some((l) => l.id === locationId) ? locationId : (locations[0]?.id ?? '');
  if (!loc) return { locations: [], locationId: '', teamMembers: [], services: [] };
  const [team, cats] = await Promise.all([
    bapi<BTeam[]>(env, apiKey, 'POST', `/v1/locations/${loc}/team-members`, {}),
    bapi<Array<{ services?: BService[] | null }>>(env, apiKey, 'POST', `/v1/locations/${loc}/services`, {}),
  ]);
  return {
    locations: locations.map((l) => ({ id: l.id, name: l.name })),
    locationId: loc,
    teamMembers: team.map((t) => ({ id: t.id, name: [t.firstName, t.lastName].filter(Boolean).join(' ') })),
    services: cats.flatMap((c) => c.services ?? []).map((s) => ({ id: s.id, name: s.name, duration: s.duration })),
  };
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Leagă singur frizerii și serviciile cu același nume (după prenume, la frizeri); restul se aleg în panou. */
function autoMatch(ours: Array<{ id: string; name: string }>, theirs: Array<{ id: string; name: string }>, cur: Record<string, string>, firstWord = false) {
  const out = { ...cur };
  for (const o of ours) {
    if (out[o.id] && theirs.some((t) => t.id === out[o.id])) continue;
    const f = fold(o.name);
    const hit =
      theirs.find((t) => fold(t.name) === f) ??
      (firstWord ? theirs.find((t) => fold(t.name).split(' ')[0] === f.split(' ')[0]) : theirs.find((t) => fold(t.name).includes(f) || f.includes(fold(t.name))));
    if (hit) out[o.id] = hit.id;
  }
  return out;
}

type Row = {
  id: string;
  starts_at: string;
  ends_at: string;
  barber_id: string;
  service_id: string;
  client_name: string;
  barberly_id: string | null;
  o_state: string | null;
  tries: number | null;
  old_start: string | null;
  old_end: string | null;
  extras: string | null;
  source: string;
  barberly_ref: string | null;
};
/** Ora din Barberly (UTC) a unei programări venite de acolo; null pentru ale noastre. */
const refStart = (r: Row) => (r.barberly_ref ? (r.barberly_ref.split('|')[1] ?? null) : null);
const ROW_SELECT = `SELECT b.id, b.starts_at, b.ends_at, b.barber_id, b.service_id, b.source, b.barberly_ref, ${WALKIN_NAME_SQL} AS client_name, o.barberly_id, o.state AS o_state, o.tries, o.starts_at AS old_start, o.ends_at AS old_end,
       (SELECT group_concat(x.service_id) FROM booking_extras x WHERE x.booking_id = b.id) AS extras
     FROM bookings b JOIN clients c ON c.id = b.client_id LEFT JOIN barberly_outbox o ON o.booking_id = b.id`;

/**
 * Programare venită DIN Barberly, dar mutată la noi (altă oră sau alt frizer decât în Barberly). `barberly_ref` = „telefon|ora din Barberly|frizer”.
 * Pe aceea n-o putem muta noi în Barberly (e a clientului acolo), dar putem ține ocupată ora nouă cu o programare de-a noastră,
 * ca acolo să nu se programeze nimeni peste ea; ora veche rămâne de anulat de mână (lista din panou).
 */
export const MOVED_FROM_BARBERLY = `(b.barberly_ref IS NOT NULL AND b.barberly_ref != substr(b.barberly_ref, 1, instr(b.barberly_ref, '|')) || b.starts_at || '|' || b.barber_id)`;
/** Ora din Barberly a unei programări venite de acolo (din `barberly_ref`). */
const REF_START = `substr(b.barberly_ref, instr(b.barberly_ref, '|') + 1, 20)`;

const fmt = (t: string) => {
  const { day, hm } = roLocal(t);
  return `${+day.slice(8, 10)}.${day.slice(5, 7)} ora ${hm}`;
};
/** Barberly refuză schimbările cu mai puțin de X ore înainte (regula salonului, valabilă și pentru noi). */
const TOO_LATE = /no longer be changed|no longer be cancel|notice/i;
/** Mesajele Barberly, pe înțelesul tuturor. */
function explain(msg: string) {
  if (/already taken/i.test(msg)) return 'Ora e deja ocupată în Barberly de altă programare. Dacă ai pus-o intenționat peste alta, e în regulă; altfel verifică să nu fie o programare dublă.';
  if (TOO_LATE.test(msg)) return 'Barberly nu mai permite schimbări atât de aproape de oră. Fă schimbarea de mână în Barberly.';
  return msg;
}

const MAX_TRIES = 5;
const errMsg = (e: unknown) => String(e instanceof Error ? e.message : e);

/**
 * Barberly a refuzat ora pentru că acolo nu e liberă: pauză, alt client, în afara programului sau zi închisă.
 * (API-ul lor e cel pentru clienți: nu are „pune oricum”, deci ce e ocupat acolo nu se poate suprapune.)
 * Nu și: prea aproape de oră, cheie greșită, client neînregistrat, serviciu sau frizer greșit.
 */
export function isBusyError(m: string) {
  if (TOO_LATE.test(m) || /Barberly nu acceptă cheia|registered|customer|password|parola/i.test(m)) return false;
  if (/taken|availab|outside|working|closed|slot|hours|busy|break|occupied/i.test(m)) return true;
  return /^Barberly 4(00|09|22):/.test(m) && !/service|location|team ?member|phone|email|invalid|required|must/i.test(m);
}

const STEP = 15 * 60_000;
const MAX_CALLS = 16;
type Placed = { ids: string[]; coveredMin: number; unconfirmed: boolean };

/**
 * Pune intervalul [s, e) în Barberly. Dacă Barberly zice că ora nu e liberă (ex. 15 minute peste pauza de masă),
 * îl împarte în bucăți (la 15 minute) și pune doar bucățile libere acolo. Bucățile ocupate în Barberly nu mai trebuie
 * blocate: acolo deja nu se poate programa nimeni. La o eroare de alt fel se anulează ce s-a pus și se aruncă eroarea.
 */
async function place(env: Env, apiKey: string, mk: (startMs: number, endMs: number) => unknown, s: number, e: number): Promise<Placed> {
  const out: Placed = { ids: [], coveredMin: 0, unconfirmed: false };
  let calls = 0;
  const go = async (a: number, b: number): Promise<void> => {
    if (b - a < 5 * 60_000) return;
    if (++calls > MAX_CALLS) {
      out.coveredMin += Math.round((b - a) / 60_000);
      return;
    }
    try {
      const r = await bapi<BBooking>(env, apiKey, 'POST', '/v1/bookings', mk(a, b));
      if (r?.id) out.ids.push(r.id);
      if (r?.status === 'Unconfirmed') out.unconfirmed = true;
    } catch (err) {
      if (!isBusyError(errMsg(err))) throw err;
      if (b - a <= STEP) {
        out.coveredMin += Math.round((b - a) / 60_000);
        return;
      }
      let mid = a + Math.floor((b - a) / 2 / STEP) * STEP;
      if (mid <= a) mid = a + STEP;
      await go(a, mid);
      await go(mid, b);
    }
  };
  try {
    await go(s, e);
  } catch (err) {
    for (const id of out.ids) await bapi(env, apiKey, 'POST', `/v1/bookings/${id}/cancel`, { reason: 'Anulata in aplicatia TAF' }).catch(() => null);
    throw err;
  }
  return out;
}

/** Anulează în Barberly; întoarce id-urile care n-au mai putut fi anulate (prea aproape de oră sau altă eroare). */
async function cancelIds(env: Env, apiKey: string, ids: string[]) {
  const stuck: string[] = [];
  let why = '';
  for (const id of ids) {
    try {
      await bapi(env, apiKey, 'POST', `/v1/bookings/${id}/cancel`, { reason: 'Anulata in aplicatia TAF' });
    } catch (e) {
      stuck.push(id);
      why = errMsg(e);
    }
  }
  return { stuck, why };
}

const idList = (v: string | null) => (v ?? '').split(',').filter(Boolean);

/** Ce scriem în panou după o trimitere reușită. */
function placedNote(p: Placed) {
  if (!p.ids.length)
    return 'În Barberly ora era deja ocupată (pauză, alt client sau în afara programului), deci acolo nimeni nu se poate programa peste ea. Nu e nevoie de nimic.';
  const parts = [];
  if (p.coveredMin) parts.push(`${p.coveredMin} min din ea erau deja ocupate în Barberly (pauză, alt client sau în afara programului); restul e pus acolo, deci toată ora e acoperită.`);
  if (p.unconfirmed) parts.push('În Barberly apare neconfirmată.');
  return parts.join(' ');
}

async function mark(env: Env, bookingId: string, v: { barberlyId?: string | null; replaceIds?: boolean; state: 'synced' | 'error' | 'cancelled'; row?: Row; fail?: boolean; detail: string }) {
  await env.DB.prepare(
    `INSERT INTO barberly_outbox (booking_id, barberly_id, state, starts_at, ends_at, barber_id, tries, detail, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
     ON CONFLICT(booking_id) DO UPDATE SET barberly_id = CASE WHEN ?11 THEN ?2 ELSE coalesce(?2, barberly_id) END, state = ?3,
       starts_at = coalesce(?4, starts_at), ends_at = coalesce(?5, ends_at), barber_id = coalesce(?6, barber_id),
       tries = CASE WHEN ?10 THEN tries + 1 ELSE 0 END, detail = ?8, updated_at = ?9`,
  )
    .bind(
      bookingId,
      v.barberlyId || null,
      v.state,
      v.fail ? null : (v.row?.starts_at ?? null),
      v.fail ? null : (v.row?.ends_at ?? null),
      v.fail ? null : (v.row?.barber_id ?? null),
      v.fail ? 1 : 0,
      v.detail.slice(0, 300),
      iso(new Date()),
      v.fail ? 1 : 0,
      v.replaceIds ? 1 : 0,
    )
    .run();
}

function slotBody(s: PushSettings, tm: string, svc: string | string[], startMs: number, endMs: number, note: string) {
  const { day, hm } = roLocal(new Date(startMs).toISOString());
  return {
    locationId: s.locationId,
    teamMemberId: tm,
    serviceIds: Array.isArray(svc) ? svc : [svc],
    timeSlot: { date: day, startMinutesOfDay: +hm.slice(0, 2) * 60 + +hm.slice(3, 5), durationMinutes: Math.max(5, Math.round((endMs - startMs) / 60_000)) },
    customer: s.customerId
      ? { customerId: s.customerId, firstName: s.customerName.split(' ')[0] || 'Aplicatia', phoneNumber: s.phone }
      : { firstName: 'Aplicatia', lastName: 'TAF', phoneNumber: s.phone },
    note,
  };
}

/** Frizerul și serviciile din Barberly pentru o programare (toate serviciile, ex. Tuns + Tuns copii; cele nelegate se sar). */
function mapRow(s: PushSettings, r: Row) {
  const mapped = [r.service_id, ...(r.extras ?? '').split(',').filter(Boolean)].map((id) => s.services[id]).filter(Boolean);
  return { tm: s.barbers[r.barber_id], svcs: mapped.length ? mapped : Object.values(s.services).slice(0, 1) };
}
const noteFor = (r: Row) => `Din aplicatia TAF: ${(r.client_name || 'client').slice(0, 60)}`;
const CLIENT_CLASH =
  'ATENȚIE: clientul s-a programat din aplicație sau de pe site, dar în Barberly ora era deja ocupată. Verifică în Barberly să nu fie un alt client la aceeași oră (programare dublă).';

/**
 * S-a eliberat în Barberly un interval (programare anulată sau mutată la noi): programările noastre de acolo care n-au putut fi
 * puse (sau doar pe bucăți) pentru că intervalul era ocupat se retrimit, altfel ora lor rămâne liberă în Barberly și un client
 * de acolo se poate programa peste ele. `endsAt` null = nu se știe sfârșitul (se iau 12 ore de la început).
 */
async function freed(env: Env, barberId: string | null, startsAt: string | null, endsAt: string | null, exceptId: string) {
  if (!barberId || !startsAt) return;
  const end = endsAt ?? iso(new Date(Date.parse(startsAt) + 12 * 3_600_000));
  await env.DB.prepare(
    `UPDATE barberly_outbox SET ends_at = NULL WHERE barber_id = ? AND booking_id != ? AND state = 'synced'
       AND (barberly_id IS NULL OR barberly_id = '' OR detail LIKE '%ocupat%')
       AND booking_id NOT LIKE '${BLOCK_PREFIX}%' AND starts_at < ? AND ends_at > ?`,
  )
    .bind(barberId, exceptId, end, startsAt)
    .run();
}

/** Începută deja: în Barberly se trimite de acum (rotunjit la 5 minute), ca ora să fie în viitor. */
const fromNow = (startMs: number, now: Date) => Math.max(startMs, Math.ceil(now.getTime() / 300_000) * 300_000);

/**
 * Trimite în Barberly programările noi sau mutate și anulează acolo ce s-a anulat la noi (cel mult `limit` din fiecare);
 * apoi timpul blocat la noi (pauze, „Ocupat”, liber, concedii). Rulează din cron la 5 minute și din panou („Trimite acum”).
 * null = oprit sau nesetat.
 */
export async function runBarberlyPush(env: Env, now = new Date(), limit = 20) {
  const s = await getPushSettings(env);
  if (!s.enabled || !s.keySealed || !s.locationId || !s.phone) return null;
  const apiKey = await unseal(env, s.keySealed);
  const res = { sent: 0, moved: 0, cancelled: 0, blocked: 0, errors: 0 };
  // O singură dată: programările cu mai multe servicii trimise înainte doar cu primul se retrimit (PUT pe același id) cu toate.
  if (!(await getSetting<boolean>(env, 'barberly_push_all_services', false))) {
    await env.DB.prepare(
      `UPDATE barberly_outbox SET ends_at = NULL WHERE state = 'synced' AND barberly_id IS NOT NULL AND barberly_id != ''
         AND booking_id IN (SELECT booking_id FROM booking_extras) AND starts_at > ?`,
    )
      .bind(iso(now))
      .run();
    await setSetting(env, 'barberly_push_all_services', true);
  }
  const horizon = iso(new Date(now.getTime() + 90 * 864e5));
  // O singură dată: programările „acoperite” fără nimic pus în Barberly (ora era ocupată acolo la trimitere) se mai verifică o dată,
  // fiindcă ce le ocupa (ex. o programare veche, anulată după) poate s-a eliberat între timp.
  if (!(await getSetting<boolean>(env, 'barberly_repush_covered', false))) {
    await env.DB.prepare(
      `UPDATE barberly_outbox SET ends_at = NULL WHERE state = 'synced' AND (barberly_id IS NULL OR barberly_id = '' OR detail LIKE '%ocupat%')
         AND booking_id NOT LIKE '${BLOCK_PREFIX}%' AND starts_at > ?`,
    )
      .bind(iso(now))
      .run();
    await setSetting(env, 'barberly_repush_covered', true);
  }

  // ÎNTÂI anulările: anulate (sau refuzate, expirate) la noi se anulează și în Barberly. Cele încheiate sau „n-a venit” rămân cum sunt.
  // Înainte de programările noi, ca o programare nouă pe ora uneia tocmai anulate (ex. clientul anulează și reface) să nu fie
  // găsită „ocupată” de cea veche, încă neanulată acolo (18 dec: Nepes la Andrei, apoi un client Barberly peste el).
  const gone = await env.DB.prepare(
    `SELECT o.booking_id, o.barberly_id, o.barber_id, o.starts_at, o.ends_at FROM barberly_outbox o JOIN bookings b ON b.id = o.booking_id
     WHERE o.barberly_id IS NOT NULL AND o.barberly_id != '' AND o.state IN ('synced', 'error') AND o.tries < ${MAX_TRIES}
       AND (b.status = 'cancelled' OR (b.barberly_ref IS NOT NULL AND b.status IN ${HOLDS_SLOT} AND NOT ${MOVED_FROM_BARBERLY}))
       AND b.starts_at > ? LIMIT ?`,
  )
    .bind(iso(now), limit)
    .all<{ booking_id: string; barberly_id: string; barber_id: string | null; starts_at: string | null; ends_at: string | null }>();
  for (const g of gone.results) {
    const { stuck, why } = await cancelIds(env, apiKey, idList(g.barberly_id));
    if (!stuck.length) {
      await mark(env, g.booking_id, { state: 'cancelled', detail: '' });
      await freed(env, g.barber_id, g.starts_at, g.ends_at, g.booking_id);
      res.cancelled++;
    } else {
      await mark(env, g.booking_id, {
        barberlyId: stuck.join(','),
        replaceIds: true,
        state: 'error',
        fail: true,
        detail: TOO_LATE.test(why) ? 'Anulată la noi, dar Barberly nu mai permite anularea atât de aproape de oră. Anuleaz-o de mână în Barberly.' : `Anulare: ${explain(why)}`,
      });
      res.errors++;
    }
  }


  const rows = await env.DB.prepare(
    `${ROW_SELECT}
     WHERE b.status IN ${HOLDS_SLOT} AND (b.barberly_ref IS NULL OR ${MOVED_FROM_BARBERLY}) AND b.ends_at > ?4 AND b.starts_at < ?2
       AND (o.booking_id IS NULL
         OR (o.state = 'error' AND o.tries < ${MAX_TRIES})
         OR o.state = 'cancelled'
         OR (o.state = 'synced' AND (o.starts_at IS NOT b.starts_at OR o.ends_at IS NOT b.ends_at OR o.barber_id IS NOT b.barber_id) AND o.tries < ${MAX_TRIES}))
     ORDER BY b.starts_at LIMIT ?3`,
  )
    // Și cele începute deja (ex. clientul fără programare, trecut în calendar când a intrat): restul timpului rămâne ocupat în Barberly.
    .bind(iso(now), horizon, limit, iso(new Date(now.getTime() + 5 * 60_000)))
    .all<Row>();

  for (const r of rows.results) {
    const { tm, svcs } = mapRow(s, r);
    const svc = svcs[0];
    if (!tm || !svc) {
      await mark(env, r.id, { state: 'error', row: r, fail: true, detail: !tm ? 'Frizerul nu e legat de unul din Barberly (panou, mai jos).' : 'Niciun serviciu legat de Barberly.' });
      res.errors++;
      continue;
    }
    const startMs = fromNow(Date.parse(r.starts_at), now);
    const endMs = Date.parse(r.ends_at);
    const mk = (a: number, b: number) => slotBody(s, tm, svcs, a, b, noteFor(r));
    // Anulate deja în Barberly (ex. programare din Barberly, întoarsă la ora ei de acolo, apoi mutată iar la noi): nu mai e nimic de mutat acolo.
    const old = r.o_state === 'cancelled' ? [] : idList(r.barberly_id);
    let cancelledOld = false;
    try {
      // Mutare simplă (o singură bucată în Barberly): se mută acolo pe același id.
      if (old.length === 1) {
        try {
          const b = await bapi<BBooking>(env, apiKey, 'PUT', `/v1/bookings/${old[0]}`, mk(startMs, endMs));
          await mark(env, r.id, { barberlyId: b?.id || old[0], replaceIds: true, state: 'synced', row: r, detail: b?.status === 'Unconfirmed' ? 'În Barberly apare neconfirmată.' : '' });
          if (r.old_start && r.old_start !== r.starts_at) await freed(env, r.barber_id, r.old_start, r.old_end, r.id);
          res.moved++;
          continue;
        } catch (e) {
          const m = errMsg(e);
          // Aceeași oră de început, s-au schimbat doar serviciile sau durata, dar e prea aproape de oră: ora rămâne ocupată acolo.
          if (TOO_LATE.test(m) && r.old_start === r.starts_at) {
            await mark(env, r.id, { state: 'synced', row: r, detail: 'Serviciile sau durata s-au schimbat la noi, dar Barberly nu mai lasă schimbări atât de aproape de oră. Schimbă-le de mână în Barberly dacă e nevoie.' });
            res.moved++;
            continue;
          }
          if (!TOO_LATE.test(m) && !isBusyError(m)) throw e;
        }
      }
      // Altfel: se eliberează ora veche (dacă Barberly mai lasă) și se pune ora nouă, pe bucăți dacă trebuie.
      let detail = '';
      if (old.length) {
        const { stuck } = await cancelIds(env, apiKey, old);
        cancelledOld = true;
        if (!stuck.length && r.old_start) await freed(env, r.barber_id, r.old_start, r.old_end, r.id);
        if (stuck.length)
          detail = `Ora veche${r.old_start ? ` (${fmt(r.old_start)})` : ''} a rămas în Barberly: nu mai lasă schimbări atât de aproape de oră. Anuleaz-o de mână în Barberly. `;
      }
      const p = await place(env, apiKey, mk, startMs, endMs);
      // Făcută de client (aplicație, site), dar în Barberly ora era ocupată: poate fi un client de acolo, deci se spune clar în panou.
      const clientClash = r.source !== 'admin' && !old.length && (!p.ids.length || p.coveredMin > 0);
      await mark(env, r.id, { barberlyId: p.ids.join(','), replaceIds: true, state: 'synced', row: r, detail: detail + (clientClash ? CLIENT_CLASH : placedNote(p)) });
      if (old.length || r.old_start) res.moved++;
      else res.sent++;
    } catch (e) {
      await mark(env, r.id, { state: 'error', row: r, fail: true, ...(cancelledOld && { barberlyId: null, replaceIds: true }), detail: explain(errMsg(e)) });
      res.errors++;
    }
  }

  await pushBlocks(env, s, apiKey, now, res);
  return res;
}

const CLAIM_MS = 8_000;
const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

/**
 * Programare făcută de client (aplicație, site): se pune în Barberly PE LOC, înainte să-i spunem clientului „confirmat”,
 * nu abia la următoarea trecere de 5 minute. Programările din Barberly ajung la noi prin e-mail cu câteva minute întârziere,
 * deci în acel timp ora pare liberă la noi deși acolo a luat-o deja cineva (17 dec: Ali în Barberly, Lucian pe site, aceeași oră).
 *  - 'ok': pusă în Barberly (cron-ul n-o mai trimite).
 *  - 'taken': Barberly zice că ora e luată și ziua e de lucru acolo → alt client sau pauză acolo; programarea NU se face.
 *  - 'later': trimiterea e oprită, Barberly nu răspunde sau nu se poate ști sigur (ex. ziua închisă în Barberly,
 *    o oră veche de-a noastră încă neanulată acolo) → programarea rămâne, cron-ul o trimite ca până acum.
 */
export async function claimForClient(env: Env, bookingId: string, now = new Date()): Promise<'ok' | 'taken' | 'later'> {
  const s = await getPushSettings(env);
  if (!s.enabled || !s.keySealed || !s.locationId || !s.phone) return 'later';
  const r = await env.DB.prepare(`${ROW_SELECT} WHERE b.id = ? AND b.barberly_ref IS NULL`).bind(bookingId).first<Row>();
  if (!r) return 'later';
  const { tm, svcs } = mapRow(s, r);
  if (!tm || !svcs.length) return 'later';
  try {
    return await withTimeout(claim(env, s, r, tm, svcs, now), CLAIM_MS);
  } catch (e) {
    console.error('barberly claim', bookingId, e);
    return 'later';
  }
}

async function claim(env: Env, s: PushSettings, r: Row, tm: string, svcs: string[], now: Date): Promise<'ok' | 'taken' | 'later'> {
  const apiKey = await unseal(env, s.keySealed!);
  const startMs = fromNow(Date.parse(r.starts_at), now);
  const endMs = Date.parse(r.ends_at);
  try {
    const b = await bapi<BBooking>(env, apiKey, 'POST', '/v1/bookings', slotBody(s, tm, svcs, startMs, endMs, noteFor(r)));
    await mark(env, r.id, { barberlyId: b?.id || '', replaceIds: true, state: 'synced', row: r, detail: b?.status === 'Unconfirmed' ? 'În Barberly apare neconfirmată.' : '' });
    return 'ok';
  } catch (e) {
    if (!isBusyError(errMsg(e))) return 'later';
  }
  return busyMeans(env, s, apiKey, r, tm, svcs, startMs, endMs);
}

/**
 * Barberly a zis „ora luată”. E alt client (sau pauză) acolo → 'taken'; nu se poate ști sigur → 'later'.
 * `self`: și ora veche a acestei programări (pusă deja în Barberly) poate fi ce ocupă ora nouă (mutare cu câteva minute).
 */
async function busyMeans(env: Env, s: PushSettings, apiKey: string, r: Row, tm: string, svcs: string[], startMs: number, endMs: number, self = false): Promise<'taken' | 'later'> {
  // O oră de-a noastră pusă mai demult în Barberly (programare mutată sau anulată la noi, timp blocat șters) și încă
  // neeliberată acolo poate fi ce ocupă ora: atunci nu e alt client, cron-ul le pune în ordine.
  const own = await env.DB.prepare(
    `SELECT 1 FROM barberly_outbox WHERE barber_id = ? AND (booking_id != ? OR ?) AND barberly_id IS NOT NULL AND barberly_id != ''
       AND state IN ('synced', 'error') AND starts_at < ? AND ends_at > ? LIMIT 1`,
  )
    .bind(r.barber_id, r.id, self ? 1 : 0, iso(new Date(endMs)), iso(new Date(startMs)))
    .first();
  if (own) return 'later';
  // Programare venită din Barberly, mutată cu puțin: ce ocupă ora nouă poate fi chiar ora ei din Barberly (a aceluiași client).
  const orig = refStart(r);
  if (orig) {
    const os = Date.parse(orig);
    const oe = os + (Date.parse(r.ends_at) - Date.parse(r.starts_at));
    if (os < endMs && oe > startMs) return 'later';
  }
  // Ziua e de lucru în Barberly? (are ore libere acolo, sau are programări venite din Barberly la acest frizer).
  // Dacă nu (închis acolo, sau prea departe pentru Barberly), ora ocupată nu e un client: programarea rămâne.
  const { day } = roLocal(new Date(startMs).toISOString());
  const [y, m, d] = day.split('-').map(Number);
  const days = await bapi<Array<{ year?: number; month?: number; day?: number; date?: string | null; isAvailable?: boolean }>>(
    env,
    apiKey,
    'POST',
    `/v1/locations/${s.locationId}/availability/${y}/${m}`,
    { serviceIds: svcs, teamMemberId: tm },
  ).catch(() => null);
  const open = (days ?? []).some((x) => ((x.year === y && x.month === m && x.day === d) || (x.date ?? '').slice(0, 10) === day) && !!x.isAvailable);
  if (open) return 'taken';
  const theirs = await env.DB.prepare(
    `SELECT 1 FROM bookings WHERE barber_id = ? AND id != ? AND barberly_ref IS NOT NULL AND status IN ${HOLDS_SLOT} AND starts_at >= ? AND starts_at < ? LIMIT 1`,
  )
    .bind(r.barber_id, r.id, iso(localToUtc(env.TIMEZONE, day, 0)), iso(localToUtc(env.TIMEZONE, addDays(day, 1), 0)))
    .first();
  return theirs ? 'taken' : 'later';
}

type MoveClaim = { result: 'ok' | 'taken' | 'later'; commit?: () => Promise<void>; undo?: () => Promise<void> };

/**
 * Clientul își mută singur programarea (aplicația, „Mută programarea”): ora nouă se ia ÎNTÂI în Barberly, pe loc.
 *  - 'ok': luată acolo; după ce mutarea reușește la noi se cheamă `commit` (eliberează ora veche, ține minte noul id),
 *    iar dacă mutarea la noi nu reușește, `undo` lasă Barberly cum era.
 *  - 'taken': în Barberly ora nouă e deja a altcuiva → mutarea NU se face.
 *  - 'later': nu se poate ști acum → mutarea se face, cron-ul o trimite ca până acum.
 */
export async function claimMoveForClient(env: Env, bookingId: string, newStart: string, now = new Date()): Promise<MoveClaim> {
  const s = await getPushSettings(env);
  if (!s.enabled || !s.keySealed || !s.locationId || !s.phone) return { result: 'later' };
  // Și programările venite din Barberly: ora nouă se ține ocupată acolo cu una de-a noastră (pe cea a clientului n-o putem muta).
  const r = await env.DB.prepare(`${ROW_SELECT} WHERE b.id = ?`).bind(bookingId).first<Row>();
  if (!r) return { result: 'later' };
  // Înapoi la ora lui din Barberly: acolo ora e deja a lui; cron-ul eliberează ce am pus noi în plus.
  if (refStart(r) === iso(new Date(Date.parse(newStart)))) return { result: 'later' };
  const { tm, svcs } = mapRow(s, r);
  if (!tm || !svcs.length) return { result: 'later' };
  try {
    return await withTimeout(claimMove(env, s, r, tm, svcs, newStart, now), CLAIM_MS);
  } catch (e) {
    console.error('barberly move claim', bookingId, e);
    return { result: 'later' };
  }
}

async function claimMove(env: Env, s: PushSettings, r: Row, tm: string, svcs: string[], newStart: string, now: Date): Promise<MoveClaim> {
  const apiKey = await unseal(env, s.keySealed!);
  const dur = Date.parse(r.ends_at) - Date.parse(r.starts_at);
  const startMs = fromNow(Date.parse(newStart), now);
  const endMs = Date.parse(newStart) + dur;
  const moved: Row = { ...r, starts_at: iso(new Date(Date.parse(newStart))), ends_at: iso(new Date(endMs)) };
  const note = noteFor(r);
  const old = r.o_state === 'cancelled' ? [] : idList(r.barberly_id);
  // Programarea e o singură bucată în Barberly: se mută acolo pe același id (Barberly nu se lovește de ora ei veche).
  if (old.length === 1) {
    try {
      const b = await bapi<BBooking>(env, apiKey, 'PUT', `/v1/bookings/${old[0]}`, slotBody(s, tm, svcs, startMs, endMs, note));
      const back = fromNow(Date.parse(r.starts_at), now);
      return {
        result: 'ok',
        commit: async () => {
          await mark(env, r.id, { barberlyId: b?.id || old[0], replaceIds: true, state: 'synced', row: moved, detail: '' });
          await freed(env, r.barber_id, r.starts_at, r.ends_at, r.id);
        },
        undo: async () => {
          await bapi(env, apiKey, 'PUT', `/v1/bookings/${old[0]}`, slotBody(s, tm, svcs, back, Date.parse(r.ends_at), note)).catch(() => null);
        },
      };
    } catch (e) {
      const m = errMsg(e);
      if (TOO_LATE.test(m) || !isBusyError(m)) return { result: 'later' };
      return { result: await busyMeans(env, s, apiKey, r, tm, svcs, startMs, endMs) };
    }
  }
  // Nepusă încă în Barberly (sau pusă pe bucăți): se pune ora nouă, apoi se eliberează cea veche.
  try {
    const b = await bapi<BBooking>(env, apiKey, 'POST', '/v1/bookings', slotBody(s, tm, svcs, startMs, endMs, note));
    const nid = b?.id || '';
    return {
      result: 'ok',
      commit: async () => {
        const { stuck } = old.length ? await cancelIds(env, apiKey, old) : { stuck: [] as string[] };
        if (old.length && !stuck.length) await freed(env, r.barber_id, r.starts_at, r.ends_at, r.id);
        await mark(env, r.id, {
          barberlyId: nid,
          replaceIds: true,
          state: 'synced',
          row: moved,
          detail: stuck.length ? `Ora veche (${fmt(r.starts_at)}) a rămas în Barberly: nu mai lasă schimbări atât de aproape de oră. Anuleaz-o de mână în Barberly.` : '',
        });
      },
      undo: async () => {
        if (nid) await cancelIds(env, apiKey, [nid]);
      },
    };
  } catch (e) {
    if (!isBusyError(errMsg(e))) return { result: 'later' };
    return { result: await busyMeans(env, s, apiKey, r, tm, svcs, startMs, endMs, old.length > 0) };
  }
}

// --- Timpul blocat la noi (pauze, „Ocupat”, liber, curs, doar membri, concedii) → ocupat și în Barberly ---

const BLOCK_DAYS = 21;
const BLOCK_PREFIX = 'blk|';
type BlockItem = { key: string; barberId: string; s: number; e: number; label: string };

/** Ce ar trebui să fie blocat în Barberly în următoarele 3 săptămâni, doar în orele de lucru ale frizerului (în rest e închis oricum). */
async function wantedBlocks(env: Env, s: PushSettings, now: Date) {
  const tz = env.TIMEZONE;
  const from = localDay(tz, now);
  const to = addDays(from, BLOCK_DAYS);
  const barbers = (await env.DB.prepare('SELECT id FROM barbers WHERE active = 1').all<{ id: string }>()).results.map((b) => b.id).filter((id) => s.barbers[id]);
  const items: BlockItem[] = [];
  for (const o of await blockOccurrences(env, from, to)) {
    for (const bid of o.barberId ? [o.barberId] : barbers) {
      if (!barbers.includes(bid)) continue;
      items.push({ key: `${BLOCK_PREFIX}${bid}|${o.start}|${o.end}|${o.blockId}`, barberId: bid, s: Date.parse(o.start), e: Date.parse(o.end), label: o.label });
    }
  }
  const offs = await env.DB.prepare(`SELECT id, barber_id, starts_at, ends_at, reason FROM time_off WHERE ends_at > ? AND starts_at < ?`)
    .bind(iso(now), iso(localToUtc(tz, to, 1440)))
    .all<{ id: number; barber_id: string | null; starts_at: string; ends_at: string; reason: string }>();
  for (const t of offs.results) {
    for (const bid of t.barber_id ? [t.barber_id] : barbers) {
      if (!barbers.includes(bid)) continue;
      // Pe zile, ca fiecare zi să fie o programare a ei în Barberly.
      for (let d = localDay(tz, new Date(Math.max(Date.parse(t.starts_at), now.getTime()))), n = 0; d <= to && n < 40; d = addDays(d, 1), n++) {
        const ds = localToUtc(tz, d, 0).getTime();
        const de = localToUtc(tz, d, 1440).getTime();
        const a = Math.max(ds, Date.parse(t.starts_at));
        const b = Math.min(de, Date.parse(t.ends_at));
        if (b <= a) continue;
        items.push({ key: `${BLOCK_PREFIX}${bid}|${iso(new Date(a))}|${iso(new Date(b))}|off${t.id}`, barberId: bid, s: a, e: b, label: t.reason || 'Liber' });
      }
    }
  }
  const weekly = (await env.DB.prepare('SELECT barber_id, weekday, start_min, end_min FROM working_hours').all<{ barber_id: string; weekday: number; start_min: number; end_min: number }>()).results;
  // „Program pe zile”: în zilele cu program special contează acela, nu cel săptămânal.
  const special = await dayOverrides(env, from, to, barbers);
  return { items: items.filter((i) => i.e > now.getTime()), hours: { weekly, special } };
}

/** Bucățile intervalului care cad în orele de lucru ale frizerului din ziua aceea. */
type Hours = { weekly: Array<{ barber_id: string; weekday: number; start_min: number; end_min: number }>; special: Map<string, DayHours[]> };
function withinHours(env: Env, it: BlockItem, hours: Hours, now: Date) {
  const day = localDay(env.TIMEZONE, new Date(it.s));
  const wd = weekdayOf(day);
  const start = fromNow(it.s, now);
  const own = hours.special.get(it.barberId)?.find((d) => d.day === day);
  const list = own ? own.hours.map((h) => ({ a: h.start, b: h.end })) : hours.weekly.filter((h) => h.barber_id === it.barberId && h.weekday === wd).map((h) => ({ a: h.start_min, b: h.end_min }));
  return list
    .map((h) => ({ s: Math.max(start, localToUtc(env.TIMEZONE, day, h.a).getTime()), e: Math.min(it.e, localToUtc(env.TIMEZONE, day, h.b).getTime()) }))
    .filter((x) => x.e - x.s >= 5 * 60_000)
    .sort((a, b) => a.s - b.s);
}

async function markBlock(env: Env, it: BlockItem, v: { ids?: string[]; state: 'synced' | 'error' | 'cancelled'; fail?: boolean; detail: string }) {
  await env.DB.prepare(
    `INSERT INTO barberly_outbox (booking_id, barberly_id, state, starts_at, ends_at, barber_id, tries, detail, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
     ON CONFLICT(booking_id) DO UPDATE SET barberly_id = ?2, state = ?3, tries = CASE WHEN ?7 THEN tries + 1 ELSE 0 END, detail = ?8, updated_at = ?9`,
  )
    .bind(it.key, v.ids?.length ? v.ids.join(',') : null, v.state, iso(new Date(it.s)), iso(new Date(it.e)), it.barberId, v.fail ? 1 : 0, `${it.label}: ${v.detail}`.slice(0, 300), iso(new Date()))
    .run();
}

async function pushBlocks(env: Env, s: PushSettings, apiKey: string, now: Date, res: { blocked: number; cancelled: number; errors: number }, limit = 10) {
  const { items, hours } = await wantedBlocks(env, s, now);
  const known = new Map(
    (
      await env.DB.prepare(`SELECT booking_id, barberly_id, state, tries, ends_at FROM barberly_outbox WHERE booking_id LIKE '${BLOCK_PREFIX}%' AND ends_at > ?`)
        .bind(iso(now))
        .all<{ booking_id: string; barberly_id: string | null; state: string; tries: number; ends_at: string }>()
    ).results.map((r) => [r.booking_id, r]),
  );

  // Blocuri șterse sau schimbate la noi: se eliberează și în Barberly.
  const wanted = new Set(items.map((i) => i.key));
  let done = 0;
  for (const [key, r] of known) {
    if (wanted.has(key) || r.state === 'cancelled' || done >= limit) continue;
    if (r.state === 'error' && r.tries >= MAX_TRIES) continue;
    done++;
    const [, barberId, a, b] = key.split('|');
    const it: BlockItem = { key, barberId, s: Date.parse(a), e: Date.parse(b), label: 'Șters la noi' };
    const { stuck, why } = await cancelIds(env, apiKey, idList(r.barberly_id));
    if (!stuck.length) {
      await markBlock(env, it, { state: 'cancelled', detail: 'eliberat și în Barberly.' });
      res.cancelled++;
    } else {
      await markBlock(env, it, { ids: stuck, state: 'error', fail: true, detail: TOO_LATE.test(why) ? 'Barberly nu mai lasă anularea atât de aproape de oră. Șterge-o de mână în Barberly.' : explain(why) });
      res.errors++;
    }
  }

  // Blocuri noi: se pun în Barberly (doar în orele de lucru, doar bucățile libere acolo).
  const svc = Object.values(s.services)[0];
  for (const it of items) {
    if (done >= limit) break;
    const k = known.get(it.key);
    if (k && (k.state !== 'error' || k.tries >= MAX_TRIES)) continue;
    const tm = s.barbers[it.barberId];
    if (!tm || !svc) continue;
    done++;
    const note = `Blocat in aplicatia TAF: ${it.label}`.slice(0, 80);
    const mk = (a: number, b: number) => slotBody(s, tm, svc, a, b, note);
    const ids: string[] = [];
    let covered = 0;
    try {
      for (const part of withinHours(env, it, hours, now)) {
        const p = await place(env, apiKey, mk, part.s, part.e);
        ids.push(...p.ids);
        covered += p.coveredMin;
      }
      await markBlock(env, it, {
        ids,
        state: 'synced',
        detail: ids.length ? (covered ? `pus în Barberly (${covered} min erau deja ocupate acolo).` : 'pus în Barberly.') : 'în Barberly era deja ocupat sau închis, nu e nevoie de nimic.',
      });
      res.blocked++;
    } catch (e) {
      if (ids.length) await cancelIds(env, apiKey, ids);
      await markBlock(env, it, { state: 'error', fail: true, detail: explain(errMsg(e)) });
      res.errors++;
    }
  }
}

// --- Panoul (doar proprietarul): Aplicații → Programări din Barberly → „Trimite și programările noastre în Barberly” ---

async function ownerOnly(c: Context<AppEnv>, next: Next) {
  if (!c.get('admin').owner) throw new HttpError(403, 'owner_only');
  await next();
}

export const barberlyPushAdmin = new Hono<AppEnv>();
barberlyPushAdmin.use('/barberly/push', ownerOnly);
barberlyPushAdmin.use('/barberly/push/*', ownerOnly);

async function view(env: Env) {
  const s = await getPushSettings(env);
  const [barbers, services, log, counts] = await Promise.all([
    env.DB.prepare('SELECT id, name FROM barbers WHERE active = 1 ORDER BY sort, name').all<{ id: string; name: string }>(),
    env.DB.prepare('SELECT id, name FROM services ORDER BY name').all<{ id: string; name: string }>(),
    env.DB.prepare(
      `SELECT o.booking_id AS bookingId, o.state, o.detail, o.tries, o.updated_at AS updatedAt, coalesce(b.starts_at, o.starts_at) AS startsAt,
         CASE WHEN b.id IS NULL THEN 'Timp blocat' WHEN b.client_id = '${WALKIN_ID}' THEN coalesce(nullif(trim(b.walkin_name), ''), '${WALKIN_LABEL}') ELSE cl.name END AS clientName, br.name AS barberName
       FROM barberly_outbox o LEFT JOIN bookings b ON b.id = o.booking_id LEFT JOIN clients cl ON cl.id = b.client_id JOIN barbers br ON br.id = coalesce(b.barber_id, o.barber_id)
       ORDER BY o.updated_at DESC LIMIT 50`,
    ).all(),
    env.DB.prepare(`SELECT state, count(*) AS n FROM barberly_outbox GROUP BY state`).all<{ state: string; n: number }>(),
  ]);
  const manual = await manualMoves(env);
  let catalog: Awaited<ReturnType<typeof barberlyCatalog>> | null = null;
  let catalogError = '';
  if (s.keySealed) {
    try {
      catalog = await barberlyCatalog(env, await unseal(env, s.keySealed), s.locationId);
    } catch (e) {
      catalogError = String(e instanceof Error ? e.message : e);
    }
  }
  return {
    enabled: s.enabled,
    hasKey: !!s.keySealed,
    keyHint: s.keyHint,
    locationId: s.locationId,
    phone: s.phone,
    customerId: s.customerId,
    customerName: s.customerName,
    barberMap: s.barbers,
    serviceMap: s.services,
    ourBarbers: barbers.results,
    ourServices: services.results,
    catalog,
    catalogError,
    counts: Object.fromEntries(counts.results.map((x) => [x.state, x.n])),
    log: log.results,
    manual,
  };
}

const DONE_KEY = 'barberly_manual_done';
export type ManualItem = {
  bookingId: string;
  /** Cheia pentru „Am făcut-o” (ora la care e de făcut ceva în Barberly). */
  startsAt: string;
  fromAt: string | null;
  clientName: string;
  barberName: string;
  /** cancel_old: mutată la noi, ora nouă e ținută ocupată de noi în Barberly; ora veche (`fromAt`) e de anulat acolo.
   *  cancel: anulată la noi, dar încă în Barberly la `startsAt` (venită din Barberly, sau Barberly n-a mai lăsat anularea). */
  action: 'cancel_old' | 'cancel';
};
/**
 * Ce rămâne de făcut DE MÂNĂ în Barberly, fiindcă API-ul lor nu ne lasă:
 *  - programări venite DIN Barberly mutate la noi (panou, aplicația echipei, clientul în aplicație): ora nouă o ținem noi ocupată
 *    acolo, dar ora veche a clientului rămâne în Barberly până o anulează cineva;
 *  - programări venite din Barberly anulate la noi (clientul în aplicație sau echipa): în Barberly încă stau pe oră;
 *  - programări de-ale noastre anulate prea aproape de oră (Barberly cere 12 ore).
 * Dispar când le bifați „Am făcut-o”, când vine e-mailul Barberly de anulare sau când trece ora.
 */
async function manualMoves(env: Env): Promise<ManualItem[]> {
  const done = new Set((await getSetting<{ keys?: string[] }>(env, DONE_KEY, {})).keys ?? []);
  const now = iso(new Date());
  const [moved, cancelled, stuck] = await Promise.all([
    env.DB.prepare(
      `SELECT b.id AS bookingId, b.starts_at AS startsAt, ${REF_START} AS fromAt, c.name AS clientName, br.name AS barberName
       FROM bookings b JOIN clients c ON c.id = b.client_id JOIN barbers br ON br.id = b.barber_id
       WHERE ${MOVED_FROM_BARBERLY} AND b.status IN ${HOLDS_SLOT} AND ${REF_START} > ? ORDER BY ${REF_START} LIMIT 30`,
    )
      .bind(now)
      .all<Omit<ManualItem, 'action'>>(),
    env.DB.prepare(
      `SELECT b.id AS bookingId, ${REF_START} AS startsAt, NULL AS fromAt, c.name AS clientName, br.name AS barberName
       FROM bookings b JOIN clients c ON c.id = b.client_id
       JOIN barbers br ON br.id = substr(b.barberly_ref, instr(b.barberly_ref, '|') + 22)
       WHERE b.barberly_ref IS NOT NULL AND b.status = 'cancelled' AND ${REF_START} > ?
         AND NOT EXISTS (SELECT 1 FROM booking_events e WHERE e.booking_id = b.id AND e.kind = 'barberly_cancel')
       ORDER BY ${REF_START} LIMIT 30`,
    )
      .bind(now)
      .all<Omit<ManualItem, 'action'>>(),
    env.DB.prepare(
      `SELECT b.id AS bookingId, o.starts_at AS startsAt, NULL AS fromAt, ${WALKIN_NAME_SQL} AS clientName, br.name AS barberName
       FROM barberly_outbox o JOIN bookings b ON b.id = o.booking_id JOIN clients c ON c.id = b.client_id JOIN barbers br ON br.id = coalesce(o.barber_id, b.barber_id)
       WHERE o.state = 'error' AND b.status = 'cancelled' AND o.barberly_id IS NOT NULL AND o.barberly_id != '' AND o.starts_at > ?
       ORDER BY o.starts_at LIMIT 30`,
    )
      .bind(now)
      .all<Omit<ManualItem, 'action'>>(),
  ]);
  const all: ManualItem[] = [
    ...moved.results.map((r) => ({ ...r, action: 'cancel_old' as const })),
    ...cancelled.results.map((r) => ({ ...r, action: 'cancel' as const })),
    ...stuck.results.map((r) => ({ ...r, action: 'cancel' as const })),
  ];
  return all.filter((r) => !done.has(`${r.bookingId}|${r.startsAt}`)).sort((a, b) => (a.fromAt ?? a.startsAt).localeCompare(b.fromAt ?? b.startsAt));
}

barberlyPushAdmin.post('/barberly/push/manual-done', async (c) => {
  const { bookingId, startsAt } = await c.req.json<{ bookingId?: string; startsAt?: string }>();
  if (!bookingId || !startsAt) throw new HttpError(400, 'invalid');
  const done = (await getSetting<{ keys?: string[] }>(c.env, DONE_KEY, {})).keys ?? [];
  await setSetting(c.env, DONE_KEY, { keys: [...done.slice(-300), `${bookingId}|${startsAt}`] });
  return c.json(await view(c.env));
});

barberlyPushAdmin.get('/barberly/push', async (c) => c.json(await view(c.env)));

barberlyPushAdmin.put('/barberly/push', async (c) => {
  const b = await c.req.json<{ key?: string | null; enabled?: boolean; locationId?: string; phone?: string; barbers?: Record<string, string>; services?: Record<string, string> }>();
  const s = await getPushSettings(c.env);
  const next: PushSettings = { ...s };
  if (b.key === null) Object.assign(next, { keySealed: null, keyHint: '', enabled: false });
  else if (typeof b.key === 'string' && b.key.trim()) {
    const k = b.key.trim();
    if (k.length < 10 || k.length > 300) throw new HttpError(400, 'invalid_key');
    // Cheia se verifică înainte de salvare; se păstrează doar criptată, iar în panou se arată doar ultimele 4 caractere.
    let cat;
    try {
      cat = await barberlyCatalog(c.env, k, b.locationId ?? s.locationId);
    } catch (e) {
      return c.json({ error: 'barberly_key_rejected', message: String(e instanceof Error ? e.message : e) }, 400);
    }
    const [ourB, ourS] = await Promise.all([
      c.env.DB.prepare('SELECT id, name FROM barbers WHERE active = 1').all<{ id: string; name: string }>(),
      c.env.DB.prepare('SELECT id, name FROM services').all<{ id: string; name: string }>(),
    ]);
    Object.assign(next, {
      keySealed: await seal(c.env, k),
      keyHint: k.slice(-4),
      locationId: cat.locationId,
      barbers: autoMatch(ourB.results, cat.teamMembers, s.barbers, true),
      services: autoMatch(ourS.results, cat.services, s.services),
    });
    if (!next.phone) {
      const biz = await getBusiness(c.env);
      try {
        next.phone = biz.phone ? normalizePhone(biz.phone) : '';
      } catch {
        next.phone = '';
      }
    }
  }
  if (typeof b.locationId === 'string' && b.locationId) next.locationId = b.locationId.slice(0, 64);
  if (typeof b.phone === 'string') next.phone = b.phone.trim() ? normalizePhone(b.phone) : '';
  const clean = (m: unknown) =>
    Object.fromEntries(Object.entries((m ?? {}) as Record<string, unknown>).filter(([k, v]) => typeof v === 'string' && v && k.length <= 64 && (v as string).length <= 64)) as Record<string, string>;
  if (b.barbers) next.barbers = clean(b.barbers);
  if (b.services) next.services = clean(b.services);
  if (typeof b.enabled === 'boolean') {
    if (b.enabled && (!next.keySealed || !next.locationId || !next.phone)) throw new HttpError(400, 'barberly_push_incomplete');
    next.enabled = b.enabled;
  }
  await setSetting(c.env, KEY, next);
  return c.json(await view(c.env));
});

// Contul de client din Barberly (când salonul cere clienți înregistrați). Trei căi, toate pe numărul salonului:
// intrare cu parola, cont nou (cod prin SMS/e-mail) sau parolă nouă (cod). Parola trece doar spre Barberly (Base64, cum cer ei).
type AuthResult = { customer?: { customerId?: string | null; firstName?: string | null; lastName?: string | null; phoneNumber?: string | null } | null };
const b64pw = (p: string) => btoa(String.fromCharCode(...new TextEncoder().encode(p)));

async function linkCustomer(c: Context<AppEnv>, s: PushSettings, r: AuthResult) {
  const cu = r?.customer;
  if (!cu?.customerId) return c.json({ error: 'barberly_account_failed', message: 'Barberly nu a întors contul clientului.' }, 400);
  let phone = s.phone;
  try {
    if (cu.phoneNumber) phone = normalizePhone(cu.phoneNumber);
  } catch {
    /* rămâne numărul salvat */
  }
  await setSetting(c.env, KEY, { ...s, customerId: cu.customerId, customerName: [cu.firstName, cu.lastName].filter(Boolean).join(' ').slice(0, 80), phone });
  // Programările refuzate până acum (fără client înregistrat) se reîncearcă la următoarea trimitere.
  await c.env.DB.prepare(`UPDATE barberly_outbox SET tries = 0 WHERE state = 'error'`).run();
  return c.json(await view(c.env));
}

barberlyPushAdmin.post('/barberly/push/account', async (c) => {
  const b = await c.req.json<{ action?: string; phone?: string; password?: string; email?: string; firstName?: string; code?: string; recipient?: string }>();
  const s = await getPushSettings(c.env);
  if (!s.keySealed) throw new HttpError(400, 'barberly_push_incomplete');
  const apiKey = await unseal(c.env, s.keySealed);
  const phone = normalizePhone(b.phone || s.phone);
  const pw = (b.password ?? '').slice(0, 200);
  try {
    switch (b.action) {
      case 'login':
        if (!pw) throw new HttpError(400, 'invalid_body');
        return await linkCustomer(c, { ...s, phone }, await bapi<AuthResult>(c.env, apiKey, 'POST', '/v1/accounts/login', { phoneNumber: phone, password: b64pw(pw) }));
      case 'register':
        if (!pw || !b.email || !b.firstName) throw new HttpError(400, 'invalid_body');
        await bapi(c.env, apiKey, 'POST', '/v1/accounts/register', { email: b.email.trim().slice(0, 120), firstName: b.firstName.trim().slice(0, 60), lastName: 'TAF', phoneNumber: phone, password: b64pw(pw) });
        return c.json({ codeSent: true, phone });
      case 'register_confirm':
        if (!b.code) throw new HttpError(400, 'invalid_body');
        return await linkCustomer(c, { ...s, phone }, await bapi<AuthResult>(c.env, apiKey, 'POST', '/v1/accounts/register/confirm', { phoneNumber: phone, confirmationCode: b.code.trim() }));
      case 'reset': {
        if (!pw) throw new HttpError(400, 'invalid_body');
        const recipient = (b.recipient ?? '').trim() || phone;
        await bapi(c.env, apiKey, 'POST', '/v1/accounts/password/reset', { recipient, newPassword: b64pw(pw) });
        return c.json({ codeSent: true, recipient });
      }
      case 'reset_confirm': {
        if (!b.code) throw new HttpError(400, 'invalid_body');
        const recipient = (b.recipient ?? '').trim() || phone;
        return await linkCustomer(c, { ...s, phone }, await bapi<AuthResult>(c.env, apiKey, 'POST', '/v1/accounts/password/reset/confirm', { recipient, confirmationCode: b.code.trim() }));
      }
      case 'unlink':
        await setSetting(c.env, KEY, { ...s, customerId: '', customerName: '' });
        return c.json(await view(c.env));
      default:
        throw new HttpError(400, 'invalid_body');
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    return c.json({ error: 'barberly_account_failed', message: String(e instanceof Error ? e.message : e) }, 400);
  }
});

// „Trimite acum” (fără să aștepte cronul) și „Reîncearcă” pentru cele care au dat eroare de 5 ori.
barberlyPushAdmin.post('/barberly/push/run', async (c) => {
  const b = await c.req.json<{ retry?: boolean }>().catch(() => ({}) as { retry?: boolean });
  if (b.retry) await c.env.DB.prepare(`UPDATE barberly_outbox SET tries = 0 WHERE state = 'error'`).run();
  const r = await runBarberlyPush(c.env);
  if (!r) throw new HttpError(400, 'barberly_push_off');
  return c.json(r);
});
