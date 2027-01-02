import { packageVoucherFor } from './giftPackage';
import { newId } from './auth';
import { booking, getBusiness, type BookingRow } from './db';
import { HttpError, onlinePaymentsOn, type Env } from './env';
import { accessFor, availability } from './availability';
import { sendTemplate } from './sendTemplate';
import { addDays, formatLocal, iso, localDay } from './time';
import { applyCredit, creditBooking, MIN_BANI } from './payments';
import type { TplEvent } from './templates';
import { checkWaitlist, closeOnBooking } from './waitlist';
import { locationVars } from './locations';
import { discounted, serviceOffers } from './offers';
import { notifyStaff } from './staffNotify';
import { recordServerError } from './serverErrors';
import { checkExtraCounts, cleanExtraIds, extraQuotes, insertExtras } from './bookingExtras';
import { WALKIN_ID, WALKIN_NAME_SQL } from './walkin';

/** Stările care țin ora ocupată: programările confirmate și cererile încă fără răspuns. */
export const HOLDS_SLOT = `('confirmed','requested')`;

/** Cere aprobare pentru o programare făcută de client la acest frizer? (Setări → Reguli de programare) */
export function needsApproval(biz: { requireApproval?: boolean; approvalBarberIds?: string[] }, barberId: string) {
  if (!biz.requireApproval) return false;
  const only = biz.approvalBarberIds ?? [];
  return !only.length || only.includes(barberId);
}

export const BOOKING_SELECT = `
  SELECT b.*, ${WALKIN_NAME_SQL} AS client_name, CASE WHEN b.client_id = '${WALKIN_ID}' THEN '' ELSE c.phone END AS client_phone, c.birth_date AS client_birth_date, s.name AS service_name, br.name AS barber_name, loc.name AS location_name,
    (SELECT json_group_array(json_object('id', e.id, 'serviceId', e.service_id, 'name', es.name, 'durationMin', e.duration_min, 'price', e.price_bani, 'addon', es.addon))
       FROM booking_extras e JOIN services es ON es.id = e.service_id WHERE e.booking_id = b.id) AS extras_json,
    (SELECT json_group_array(json_object('serviceId', g.service_id, 'name', gs.name, 'value', g.value_bani))
       FROM booking_gifts g JOIN services gs ON gs.id = g.service_id WHERE g.booking_id = b.id) AS gifts_json,
    (SELECT sum(d.amount_bani) FROM client_debts d WHERE d.booking_id = b.id AND d.settled_at IS NULL AND d.cancelled_at IS NULL) AS debt_open_bani
  FROM bookings b
  JOIN clients c ON c.id = b.client_id
  JOIN services s ON s.id = b.service_id
  JOIN barbers br ON br.id = b.barber_id
  LEFT JOIN locations loc ON loc.id = b.location_id`;

export async function getBooking(env: Env, id: string) {
  const r = await env.DB.prepare(`${BOOKING_SELECT} WHERE b.id = ?`).bind(id).first<BookingRow>();
  return r ? booking(r) : null;
}

/**
 * Creează o programare. Ora trebuie să fie una dintre orele libere calculate; inserarea
 * verifică încă o dată suprapunerea în aceeași instrucțiune, ca două rezervări simultane
 * pe aceeași oră să nu treacă amândouă.
 */
export async function createBooking(
  env: Env,
  input: {
    clientId: string;
    serviceId: string;
    /** Servicii în plus la aceeași programare (ex. Tuns + Vopsit barbă): durata și prețul se adună. */
    extraServiceIds?: string[];
    barberId: string | null;
    /** „Orice frizer” dintr-o locație anume (aplicația trimite locația aleasă la primul pas). */
    locationId?: string | null;
    start: string;
    note?: string;
    source: 'app' | 'admin' | 'web';
    skipAvailabilityCheck?: boolean; // adminul poate pune peste program (ex. după ore)
    /** Doar din panou (echipa știe ce face): poate pune programarea peste alta. Clienții (aplicație, site) nu pot niciodată. */
    allowOverlap?: boolean;
    notify?: boolean;
    maxActive?: number; // din aplicație: câte programări viitoare poate avea clientul (verificat odată cu inserarea)
    adminId?: string | null; // cine a făcut-o din panou (nu primește el anunțul pentru echipă)
    /** Anunțurile (e-mail, SMS, push) pleacă după răspuns, ca butonul „Confirmă” să nu aștepte după ele. */
    defer?: (p: Promise<unknown>) => void;
    /** Repetările unei programări (în fiecare săptămână / la 2 săptămâni): toate au același id de serie. */
    seriesId?: string | null;
    /** Fără niciun anunț (nici clientului, nici echipei): repetările se fac multe odată, din panou. */
    quiet?: boolean;
    /** „Client fără programare” (walk-in): numele scris de echipă, opțional (clientul e cel de sistem, fără cont). */
    walkinName?: string | null;
  },
) {
  const start = new Date(input.start);
  if (Number.isNaN(start.getTime())) throw new HttpError(400, 'invalid_start');
  const service = await env.DB.prepare('SELECT id, duration_min, price_bani, addon, gift_package FROM services WHERE id = ?')
    .bind(input.serviceId)
    .first<{ id: string; duration_min: number; price_bani: number; addon: number; gift_package: number }>();
  if (!service) throw new HttpError(404, 'service_not_found');
  // „Extra fără timp” (ex. Spălat) nu e o programare de sine stătătoare.
  if (service.addon) throw new HttpError(400, 'addon_not_bookable');
  const extraIds = cleanExtraIds(input.extraServiceIds, service.id);
  await checkExtraCounts(env, extraIds);

  let barberId = input.barberId;
  if (!input.skipAvailabilityCheck) {
    const biz = await getBusiness(env);
    const maxDays = biz.maxDaysAhead ?? 30;
    // Pe zile, ca în lista orelor libere și la lista de așteptare: ultima zi permisă se poate rezerva toată.
    // Pachetul de sezon are zilele lui (ex. 4 ianuarie – 1 martie), verificate la orele libere.
    if (!service.gift_package && localDay(env.TIMEZONE, start) > addDays(localDay(env.TIMEZONE, new Date()), maxDays)) throw new HttpError(400, 'too_far_ahead');
    // Orele „doar membri” se verifică din nou aici: un client fără abonament nu le poate lua nici trimițând ora direct.
    const slots = await availability(env, {
      serviceId: input.serviceId,
      barberId: input.barberId,
      locationId: input.locationId ?? null,
      day: localDay(env.TIMEZONE, start),
      access: input.source === 'admin' ? 'staff' : await accessFor(env, input.clientId),
      anyTime: input.source === 'admin',
      extraServiceIds: extraIds,
      clientId: input.clientId,
    });
    const slot = slots.find((s) => Date.parse(s.start) === start.getTime());
    if (!slot) throw new HttpError(409, 'slot_unavailable');
    barberId = slot.barberId;
  }
  if (!barberId) throw new HttpError(400, 'barber_required');
  // Programările făcute de client (nu cele din panou) pot intra ca cereri, dacă proprietarul a pornit aprobarea.
  // Suprapunerea e voie doar din panou, cu „altă oră” bifată; la client (aplicație, site) niciodată.
  const overlapOk = input.source === 'admin' && !!input.allowOverlap && !!input.skipAvailabilityCheck;
  const requested = input.source !== 'admin' && needsApproval(await getBusiness(env), barberId);

  // Prețul propriu al frizerului, dacă are unul pentru acest serviciu.
  const own = await env.DB.prepare('SELECT price_bani, duration_min FROM barber_services WHERE barber_id = ? AND service_id = ?')
    .bind(barberId, service.id)
    .first<{ price_bani: number | null; duration_min: number | null }>();
  // Reducerea din bannerul activ acum (ex. -15%), pe prețul frizerului sau pe cel standard.
  const offer = (await serviceOffers(env)).get(service.id);
  const mainPrice = offer ? discounted(own?.price_bani ?? service.price_bani, offer.percent) : (own?.price_bani ?? service.price_bani);

  const extras = await extraQuotes(env, barberId, extraIds);
  const price = mainPrice + extras.reduce((a, x) => a + x.priceBani, 0);
  const id = newId('bk');
  const end = new Date(start.getTime() + ((own?.duration_min ?? service.duration_min) + extras.reduce((a, x) => a + x.durationMin, 0)) * 60_000);
  const now = iso(new Date());
  // Limita de programări viitoare se verifică în aceeași instrucțiune, ca două rezervări trimise odată să n-o depășească.
  const limit = input.maxActive ? `AND (SELECT count(*) FROM bookings WHERE client_id = ? AND status IN ${HOLDS_SLOT} AND starts_at > ?) < ?` : '';
  const res = await env.DB.prepare(
    `INSERT INTO bookings (id, client_id, barber_id, service_id, starts_at, ends_at, price_bani, source, note, status, location_id, series_id, walkin_name)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT location_id FROM barbers WHERE id = ?), ?, ?
     WHERE (? OR NOT EXISTS (
       SELECT 1 FROM bookings WHERE barber_id = ? AND status IN ${HOLDS_SLOT} AND starts_at < ? AND ends_at > ?
     )) ${limit}`,
  )
    .bind(
      id,
      input.clientId,
      barberId,
      service.id,
      iso(start),
      iso(end),
      price,
      input.source,
      (input.note ?? '').slice(0, 500),
      requested ? 'requested' : 'confirmed',
      barberId,
      input.seriesId ?? null,
      input.clientId === WALKIN_ID ? (input.walkinName ?? '').trim().slice(0, 80) : null,
      overlapOk ? 1 : 0,
      barberId,
      iso(end),
      iso(start),
      ...(input.maxActive ? [input.clientId, now, input.maxActive] : []),
    )
    .run();
  if (!res.meta.changes) {
    if (input.maxActive) {
      const n = await env.DB.prepare(`SELECT count(*) AS n FROM bookings WHERE client_id = ? AND status IN ${HOLDS_SLOT} AND starts_at > ?`)
        .bind(input.clientId, now)
        .first<{ n: number }>();
      if ((n?.n ?? 0) >= input.maxActive) throw new HttpError(409, 'too_many_active_bookings');
    }
    throw new HttpError(409, 'slot_unavailable');
  }
  if (extras.length) await insertExtras(env, id, extras);
  // Client (aplicație, site): ora se ia pe loc și în Barberly. Programările de acolo ajung la noi cu câteva minute întârziere
  // (prin e-mail), deci dacă Barberly zice că ora e deja luată, clientul alege altă oră în loc să se suprapună.
  if (input.source !== 'admin') {
    const { claimForClient } = await import('./barberlyPush');
    if ((await claimForClient(env, id).catch(() => 'later' as const)) === 'taken') {
      await barberlyRefused(env, id, input.clientId, barberId, start.getTime(), end.getTime());
      await env.DB.batch([env.DB.prepare('DELETE FROM booking_extras WHERE booking_id = ?').bind(id), env.DB.prepare('DELETE FROM bookings WHERE id = ?').bind(id)]);
      throw new HttpError(409, 'slot_unavailable');
    }
  }
  // Pachetul de sezon: voucherul clientului se leagă de programare (un voucher = o programare), iar codul apare în notiță,
  // ca echipa să-l scrie la „Card cadou” când marchează programarea plătită.
  if (service.gift_package) {
    const v = await packageVoucherFor(env, input.clientId);
    if (v) {
      await env.DB.prepare('UPDATE gift_cards SET booking_id = ? WHERE id = ?').bind(id, v.id).run();
      await env.DB.prepare(`UPDATE bookings SET note = trim(note || ' ' || ?) WHERE id = ?`).bind(`Voucher pachet: ${v.code}`, id).run();
    }
  }

  // Clientul are sold din plăți cu cardul ale unor programări anulate: soldul plătește programarea nouă („💳 Plătit”).
  if (!requested && input.clientId !== WALKIN_ID) await applyCredit(env, id).catch((e) => console.error('apply credit', id, e));
  const created = (await getBooking(env, id))!;
  // Clientul are acum programare confirmată în ziua aceea: iese de pe lista de așteptare pentru serviciul ăsta.
  // O cerere încă neconfirmată nu-l scoate: dacă e refuzată, expiră sau o retrage, rămâne pe listă (se închide la acceptare).
  if (!requested) await closeOnBooking(env, input.clientId, service.id, iso(start));
  if (input.quiet) return created;
  const notify = async () => {
    if (input.notify !== false && input.clientId !== WALKIN_ID) await notifyBooking(env, created, requested ? 'booking_request' : 'confirm');
    await notifyStaff(env, created, requested ? 'request' : 'new', input.adminId ?? null);
  };
  if (input.defer) input.defer(notify().catch((e) => recordServerError(env, 'booking_notify', e)));
  else await notify();
  return created;
}

export async function cancelBooking(env: Env, id: string, by: 'client' | 'admin', clientId?: string, adminId?: string) {
  const b = await getBooking(env, id);
  if (!b || (clientId && b.clientId !== clientId)) throw new HttpError(404, 'booking_not_found');
  if (b.status !== 'confirmed' && b.status !== 'requested') throw new HttpError(409, 'not_cancellable');
  // O cerere încă neconfirmată se poate retrage oricând; din panou, anularea unei cereri e un refuz.
  if (b.status === 'requested' && by === 'admin') return refuseRequest(env, id, adminId ?? null, '');
  if (by === 'client' && b.status === 'confirmed') {
    const biz = await getBusiness(env);
    if (Date.parse(b.start) - Date.now() < biz.cancelHours * 3_600_000) throw new HttpError(409, 'too_late_to_cancel');
  }
  const r = await env.DB.prepare(`UPDATE bookings SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, cancelled_by_admin = ? WHERE id = ? AND status IN ${HOLDS_SLOT}`)
    .bind(iso(new Date()), by === 'client' ? 'client' : 'staff', adminId ?? null, id)
    .run();
  if (!r.meta.changes) throw new HttpError(409, 'not_cancellable');
  // Plătită online: banii NU se returnează singuri, rămân sold în contul clientului (doar proprietarul returnează, din panou).
  try {
    await creditBooking(env, id);
  } catch (e) {
    console.error('credit on cancel', id, e);
  }
  const updated = (await getBooking(env, id))!;
  // Clientul care anulează singur primește confirmarea anulării (ca la Barberly), pe canalele bifate la „Programare anulată de client”.
  await notifyBooking(env, updated, by === 'admin' ? 'cancel' : 'client_cancel');
  await notifyStaff(env, updated, 'cancelled', by === 'admin' ? (adminId ?? null) : null);
  await freedSlot(env, updated.start);
  return updated;
}

type BookingJson = NonNullable<Awaited<ReturnType<typeof getBooking>>>;

export async function notifyBooking(
  env: Env,
  b: BookingJson,
  kind: Extract<TplEvent, 'confirm' | 'cancel' | 'client_cancel' | 'booking_moved' | 'reminder_24h' | 'reminder_2h' | 'booking_request' | 'booking_request_refused' | 'booking_request_expired' | 'pay_request'>,
  extra: Record<string, string> = {},
) {
  const c = await env.DB.prepare('SELECT lang FROM clients WHERE id = ?').bind(b.clientId).first<{ lang: string }>();
  if (!c) return null;
  const biz = await getBusiness(env);
  const base = (env.PUBLIC_URL ?? '').replace(/\/+$/, '');
  return sendTemplate(
    env,
    kind,
    b.clientId,
    {
      servicename: [b.serviceName ?? '', ...(b.extras ?? []).map((e) => e.name)].filter(Boolean).join(' + '),
      barbername: b.barberName ?? '',
      datetime: formatLocal(env.TIMEZONE, b.start, c.lang),
      price: b.price > 0 ? `${Number.isInteger(b.price) ? b.price : b.price.toFixed(2)} lei` : '',
      // Pagina programării (/b/:id): o vede, o mută sau o anulează și fără să fie logat în aplicație.
      managelink: base ? `${base}/b/${b.id}` : '',
      cancelhours: String(biz.cancelHours),
      ...(await locationVars(env, b.locationId, c.lang)),
      ...extra,
    },
    { bookingId: b.id, data: { bookingId: b.id } },
  );
}

// --- Modificarea programării (panoul și aplicația echipei) ---

/** Jurnalul programării: o linie pentru fiecare schimbare făcută de echipă. */
export async function logBookingEvent(env: Env, bookingId: string, kind: string, detail: Record<string, unknown>, adminId: string | null) {
  await env.DB.prepare('INSERT INTO booking_events (booking_id, kind, detail, admin_id) VALUES (?, ?, ?, ?)')
    .bind(bookingId, kind, JSON.stringify(detail), adminId)
    .run();
}

// --- Mesajul clientului către frizer (din aplicație), de exemplu „Întârzii 10 minute, sunt în trafic” ---

export const LATE_MINUTES = [5, 10, 15, 20, 30] as const;
/** „Întârzii X min” se poate alege cu cel mult 3 ore înainte; mesajul se poate trimite oricând, până la 30 de minute după oră. */
const LATE_FROM_MS = 3 * 3_600_000;
const LATE_UNTIL_MS = 30 * 60_000;
/** Câte mesaje poate trimite la aceeași programare, ca să nu umple telefonul frizerului. */
const LATE_MAX = 5;

/**
 * Clientul îi scrie frizerului despre programare (cu „întârzii X min” opțional): mesajul se ține minte la programare
 * (panoul și aplicația echipei îl arată), intră în jurnal și pleacă notificare cu textul lui pe telefonul frizerului
 * programării și al administratorilor.
 */
export async function reportLate(
  env: Env,
  clientId: string,
  id: string,
  input: { minutes?: unknown; note?: unknown },
  defer?: (p: Promise<unknown>) => void,
) {
  const minutes = input.minutes === undefined || input.minutes === null || input.minutes === 0 ? null : Number(input.minutes);
  if (minutes !== null && !(LATE_MINUTES as readonly number[]).includes(minutes)) throw new HttpError(400, 'invalid_minutes');
  const note = typeof input.note === 'string' ? input.note.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  if (!note && minutes === null) throw new HttpError(400, 'empty_message');
  const cur = await getBooking(env, id);
  if (!cur || cur.clientId !== clientId) throw new HttpError(404, 'booking_not_found');
  if (cur.status !== 'confirmed') throw new HttpError(409, 'booking_not_active');
  const left = new Date(cur.start).getTime() - Date.now();
  if (minutes !== null && left > LATE_FROM_MS) throw new HttpError(409, 'late_too_early');
  if (left < -LATE_UNTIL_MS) throw new HttpError(409, 'late_too_late');
  const now = iso(new Date());
  const r = await env.DB.prepare(
    `UPDATE bookings SET late_min = COALESCE(?, late_min), late_note = ?, late_at = ?, late_count = late_count + 1
     WHERE id = ? AND client_id = ? AND status = 'confirmed' AND late_count < ?`,
  )
    .bind(minutes, note || null, now, id, clientId, LATE_MAX)
    .run();
  if (!r.meta.changes) throw new HttpError(429, 'late_too_many');
  await logBookingEvent(env, id, 'late', { ...(minutes !== null && { minutes }), ...(note && { note }) }, null);
  const b = (await getBooking(env, id))!;
  const send = notifyStaff(env, b, 'late', null, { lateMin: minutes, lateNote: note || null });
  if (defer) defer(send);
  else await send;
  return b;
}

/**
 * Ce se poate schimba la o programare confirmată: ora (`start`), frizerul, serviciul și prețul în lei (`discount` spune de unde vine
 * reducerea, pentru jurnal). Ora nouă trebuie să fie liberă, ca la o programare nouă din panou; `force` o pune oricum
 * (peste program, într-o pauză sau peste altă programare: echipa știe ce face). Se folosește doar din panou / aplicația echipei. La mutare clientul primește mesaj (`notify: false` îl oprește).
 */
export type BookingEdit = { start?: string; barberId?: string; serviceId?: string; price?: number | null; discount?: string | null; force?: boolean; notify?: boolean; byClient?: boolean };

export async function editBooking(env: Env, id: string, input: BookingEdit, adminId: string | null) {
  const cur = await getBooking(env, id);
  if (!cur) throw new HttpError(404, 'not_found');
  if (cur.status !== 'confirmed') throw new HttpError(409, 'booking_not_editable');
  const start = new Date(input.start ?? cur.start);
  if (Number.isNaN(start.getTime())) throw new HttpError(400, 'invalid_start');
  const barberId = input.barberId || cur.barberId;
  const serviceId = input.serviceId || cur.serviceId;
  const barberChanged = barberId !== cur.barberId;
  const serviceChanged = serviceId !== cur.serviceId;
  const moved = barberChanged || start.getTime() !== Date.parse(cur.start);

  const service = await env.DB.prepare('SELECT id, name, duration_min, price_bani, addon FROM services WHERE id = ?')
    .bind(serviceId)
    .first<{ id: string; name: string; duration_min: number; price_bani: number; addon: number }>();
  if (!service) throw new HttpError(404, 'service_not_found');
  if (service.addon && serviceChanged) throw new HttpError(400, 'addon_not_bookable');
  if (barberChanged) {
    const br = await env.DB.prepare('SELECT active FROM barbers WHERE id = ?').bind(barberId).first<{ active: number }>();
    if (!br?.active) throw new HttpError(404, 'barber_not_found');
  }
  const own = await env.DB.prepare('SELECT price_bani, duration_min FROM barber_services WHERE barber_id = ? AND service_id = ?')
    .bind(barberId, serviceId)
    .first<{ price_bani: number | null; duration_min: number | null }>();
  // Serviciile adăugate rămân pe programare; la alt frizer se iau duratele lui (și el trebuie să le facă).
  const extraIds = cur.extras.map((e) => e.serviceId);
  if (extraIds.includes(serviceId)) throw new HttpError(409, 'service_already_added');
  const extras = barberChanged ? await extraQuotes(env, barberId, extraIds) : cur.extras.map((e) => ({ serviceId: e.serviceId, durationMin: e.durationMin, priceBani: Math.round(e.price * 100) }));
  const extrasMin = extras.reduce((a, x) => a + x.durationMin, 0);
  const extrasBani = cur.extras.reduce((a, e) => a + Math.round(e.price * 100), 0);
  // Durata: a serviciului (sau a frizerului) când se schimbă unul dintre ei; altfel rămâne cea de acum.
  const durMs = serviceChanged || barberChanged ? ((own?.duration_min ?? service.duration_min) + extrasMin) * 60_000 : Date.parse(cur.end) - Date.parse(cur.start);
  const end = new Date(start.getTime() + durMs);

  let price = Math.round(cur.price * 100);
  if (serviceChanged) price = (own?.price_bani ?? service.price_bani) + extrasBani;
  if (input.price !== undefined && input.price !== null) {
    const p = Math.round(Number(input.price) * 100);
    if (!(p >= 0 && p <= 10_000_000)) throw new HttpError(400, 'invalid_amount');
    price = p;
  }
  const priceChanged = price !== Math.round(cur.price * 100);
  // Plătită online: suma e deja luată de pe card, nu se mai schimbă (se anulează și se returnează, dacă e cazul).
  if (cur.onlinePaid && (priceChanged || serviceChanged)) throw new HttpError(409, 'booking_paid');
  if (!moved && !serviceChanged && !priceChanged) return cur;

  // Clientul care își mută singur programarea: ora a fost verificată cu regulile lui (moveByClient), dar suprapunerea se verifică mereu.
  const overlapOk = !!input.force && !input.byClient;
  if ((moved || serviceChanged) && !input.force) {
    const slots = await availability(env, { serviceId, barberId, day: localDay(env.TIMEZONE, start), excludeBookingId: id, access: 'staff', anyTime: true, extraServiceIds: extraIds });
    if (!slots.some((s) => Date.parse(s.start) === start.getTime() && s.barberId === barberId)) throw new HttpError(409, 'slot_unavailable');
  }
  // Suprapunerea cu altă programare se verifică în aceeași instrucțiune; cu `force` echipa o poate pune și peste alta.
  const r = await env.DB.prepare(
    `UPDATE bookings SET barber_id = ?, service_id = ?, starts_at = ?, ends_at = ?, price_bani = ?,
       location_id = CASE WHEN ? THEN (SELECT location_id FROM barbers WHERE id = ?) ELSE location_id END,
       reminder_24h_at = CASE WHEN ? THEN NULL ELSE reminder_24h_at END, reminder_2h_at = CASE WHEN ? THEN NULL ELSE reminder_2h_at END
     WHERE id = ? AND status = 'confirmed'
       AND (? OR NOT EXISTS (SELECT 1 FROM bookings o WHERE o.id != ? AND o.barber_id = ? AND o.status IN ${HOLDS_SLOT} AND o.starts_at < ? AND o.ends_at > ?))`,
  )
    .bind(barberId, serviceId, iso(start), iso(end), price, barberChanged ? 1 : 0, barberId, moved ? 1 : 0, moved ? 1 : 0, id, overlapOk ? 1 : 0, id, barberId, iso(end), iso(start))
    .run();
  if (!r.meta.changes) {
    const now = await env.DB.prepare('SELECT status FROM bookings WHERE id = ?').bind(id).first<{ status: string }>();
    throw new HttpError(409, now?.status !== 'confirmed' ? 'booking_not_editable' : 'slot_unavailable');
  }
  if (barberChanged && extras.length) {
    await env.DB.batch(extras.map((x) => env.DB.prepare('UPDATE booking_extras SET duration_min = ? WHERE booking_id = ? AND service_id = ?').bind(x.durationMin, id, x.serviceId)));
  }
  const updated = (await getBooking(env, id))!;
  if (moved) {
    await logBookingEvent(env, id, 'moved', { from: cur.start, to: updated.start, ...(barberChanged && { fromBarber: cur.barberName, toBarber: updated.barberName }), ...(input.byClient && { by: 'client' }) }, adminId);
  }
  if (serviceChanged) await logBookingEvent(env, id, 'service', { from: cur.serviceName, to: updated.serviceName }, adminId);
  if (priceChanged) {
    const why = String(input.discount ?? '').trim().slice(0, 40);
    await logBookingEvent(env, id, 'price', { from: cur.price, to: updated.price, ...(why && { discount: why }) }, adminId);
  }
  if (moved) {
    if (input.notify !== false) await notifyBooking(env, updated, 'booking_moved');
    await notifyStaff(env, updated, 'moved', adminId, { fromStart: cur.start, fromBarberId: cur.barberId });
    // Ora veche s-a eliberat: poate o vrea cineva de pe lista de așteptare.
    await freedSlot(env, cur.start);
  }
  return updated;
}

/**
 * Clientul își mută singur programarea (aplicația, „Mută programarea”): altă zi sau altă oră, la același frizer și pentru același serviciu.
 * Se poate până cu `moveHours` ore înainte (Setări → Reguli de programare, implicit 2). Ora nouă trebuie să fie liberă pentru client,
 * exact ca la o programare nouă (orele „doar membri”, zilele permise, fără suprapuneri). Serviciile adăugate și plata rămân pe programare.
 */
export async function moveByClient(env: Env, id: string, clientId: string, startRaw: unknown) {
  const cur = await getBooking(env, id);
  if (!cur || cur.clientId !== clientId) throw new HttpError(404, 'booking_not_found');
  if (cur.status !== 'confirmed') throw new HttpError(409, 'booking_not_editable');
  const biz = await getBusiness(env);
  const hours = Math.max(0, Number(biz.moveHours ?? 2) || 0);
  if (Date.parse(cur.start) - Date.now() < hours * 3_600_000) throw new HttpError(409, 'too_late_to_move');
  const start = new Date(String(startRaw ?? ''));
  if (Number.isNaN(start.getTime())) throw new HttpError(400, 'invalid_start');
  if (start.getTime() === Date.parse(cur.start)) return cur;
  const service = await env.DB.prepare('SELECT gift_package FROM services WHERE id = ?').bind(cur.serviceId).first<{ gift_package: number }>();
  if (!service?.gift_package && localDay(env.TIMEZONE, start) > addDays(localDay(env.TIMEZONE, new Date()), biz.maxDaysAhead ?? 30)) throw new HttpError(400, 'too_far_ahead');
  const slots = await availability(env, {
    serviceId: cur.serviceId,
    barberId: cur.barberId,
    day: localDay(env.TIMEZONE, start),
    excludeBookingId: id,
    access: await accessFor(env, clientId),
    extraServiceIds: cur.extras.filter((e) => !e.addon).map((e) => e.serviceId),
    clientId,
  });
  if (!slots.some((s) => Date.parse(s.start) === start.getTime() && s.barberId === cur.barberId)) throw new HttpError(409, 'slot_unavailable');
  // Ora nouă se ia întâi și în Barberly: un client de acolo, încă necopiat la noi (e-mailul vine cu întârziere), nu se suprapune.
  const { claimMoveForClient } = await import('./barberlyPush');
  const claim = await claimMoveForClient(env, id, iso(start)).catch(() => ({ result: 'later' as const, commit: undefined, undo: undefined }));
  if (claim.result === 'taken') {
    const s0 = start.getTime();
    await barberlyRefused(env, id, clientId, cur.barberId, s0, s0 + (Date.parse(cur.end) - Date.parse(cur.start)), true);
    throw new HttpError(409, 'slot_unavailable');
  }
  // Ora e verificată mai sus pentru client; mutarea propriu-zisă (cu verificarea suprapunerii în aceeași instrucțiune) e cea din panou.
  let updated;
  try {
    updated = await editBooking(env, id, { start: iso(start), force: true, byClient: true }, null);
  } catch (e) {
    await claim.undo?.().catch(() => null);
    throw e;
  }
  await claim.commit?.().catch((e) => console.error('barberly move commit', id, e));
  return updated;
}

// --- Cererea de plată în aplicație ---

type PayRow = { status: string; payment: string | null; pay_method: string | null; price_bani: number; paid_bani: number | null; online_paid_bani: number | null; pay_request_bani: number | null; pay_requested_at: string | null };
const payRow = (env: Env, id: string) =>
  env.DB.prepare('SELECT status, payment, pay_method, price_bani, paid_bani, online_paid_bani, pay_request_bani, pay_requested_at FROM bookings WHERE id = ?').bind(id).first<PayRow>();
const leiText = (bani: number) => `${bani % 100 ? (bani / 100).toFixed(2) : bani / 100} lei`;

/**
 * Echipa îi cere clientului să plătească programarea din aplicație (după tunsoare, la confirmare sau oricând înainte).
 * Clientul primește mesajul pe canalele bifate (push, SMS, e-mail) și vede în aplicație „Ai de plătit X lei · Plătește acum”.
 * `amount` în lei; implicit suma încasată la încheiere sau prețul programării. Întoarce pe ce canale a plecat mesajul.
 */
export async function sendPayRequest(env: Env, id: string, adminId: string, amount: number | null | undefined, base: string) {
  if (!onlinePaymentsOn(env)) throw new HttpError(409, 'payments_off');
  const r = await payRow(env, id);
  if (!r) throw new HttpError(404, 'not_found');
  if (r.online_paid_bani) throw new HttpError(409, 'booking_paid');
  // Încheiată cu „plata în aplicație”, sau încă neîncheiată (confirmată). Încasată la salon sau pe abonament: nu mai e nimic de cerut.
  const pending = r.status === 'completed' && r.payment === 'paid' && r.pay_method === 'app';
  if (r.status === 'completed' && !pending) throw new HttpError(409, 'already_paid');
  if (r.status !== 'confirmed' && !pending) throw new HttpError(409, 'not_payable');
  const bani = amount === undefined || amount === null ? (pending ? (r.paid_bani ?? r.price_bani) : (r.pay_request_bani ?? r.price_bani)) : Math.round(Number(amount) * 100);
  if (!(bani >= MIN_BANI && bani <= 10_000_000)) throw new HttpError(400, 'invalid_amount');
  // Două apăsări la rând nu trimit două SMS-uri.
  if (r.pay_requested_at && r.pay_request_bani === bani && Date.now() - Date.parse(r.pay_requested_at) < 60_000) throw new HttpError(429, 'pay_request_recent');
  const now = iso(new Date());
  await env.DB.prepare(
    `UPDATE bookings SET pay_request_bani = ?, pay_requested_at = ?, pay_requested_by = ?, paid_bani = CASE WHEN status = 'completed' AND pay_method = 'app' THEN ? ELSE paid_bani END
     WHERE id = ? AND online_paid_bani IS NULL`,
  )
    .bind(bani, now, adminId, bani, id)
    .run();
  const b = (await getBooking(env, id))!;
  const sent = (await notifyBooking(env, b, 'pay_request', { amount: leiText(bani), paylink: `${base}/plata/deschide` })) ?? { sms: false, push: false, email: false };
  return { booking: b, sent };
}

/** Echipa retrage cererea de plată (ex. clientul a plătit totuși la salon: `payMethod` numerar / card / transfer). */
export async function cancelPayRequest(env: Env, id: string, payMethod: string) {
  const r = await payRow(env, id);
  if (!r) throw new HttpError(404, 'not_found');
  if (r.online_paid_bani) throw new HttpError(409, 'booking_paid');
  if (!r.pay_request_bani && r.pay_method !== 'app') throw new HttpError(409, 'no_pay_request');
  await env.DB.prepare(
    `UPDATE bookings SET pay_request_bani = NULL, pay_requested_at = NULL, pay_requested_by = NULL,
       pay_method = CASE WHEN status = 'completed' AND pay_method = 'app' THEN ? ELSE pay_method END WHERE id = ? AND online_paid_bani IS NULL`,
  )
    .bind(payMethod, id)
    .run();
  return (await getBooking(env, id))!;
}

// --- Cereri de programare (când programările din aplicație cer aprobare) ---

/** Cererile încă fără răspuns, cele mai apropiate primele (doar ale frizerului, dacă e dat). */
export async function pendingRequests(env: Env, barberId: string | null) {
  const r = await env.DB.prepare(
    `${BOOKING_SELECT} WHERE b.status = 'requested' AND b.starts_at > ? ${barberId ? 'AND b.barber_id = ?' : ''} ORDER BY b.starts_at LIMIT 200`,
  )
    .bind(...(barberId ? [iso(new Date()), barberId] : [iso(new Date())]))
    .all<BookingRow>();
  return r.results.map(booking);
}

/** Întârzierile anunțate de clienți în ultimele 2 ore, la programări încă active (clopoțelul din panou). */
export async function recentLate(env: Env, barberId: string | null) {
  const r = await env.DB.prepare(
    // „+b.status”: căutarea pornește din indexul pe late_at (doar câteva rânduri), nu din toate programările confirmate.
    `${BOOKING_SELECT} WHERE +b.status = 'confirmed' AND b.late_at > ? ${barberId ? 'AND b.barber_id = ?' : ''} ORDER BY b.late_at DESC LIMIT 50`,
  )
    .bind(...(barberId ? [iso(new Date(Date.now() - 2 * 3_600_000)), barberId] : [iso(new Date(Date.now() - 2 * 3_600_000))]))
    .all<BookingRow>();
  return r.results.map(booking);
}

/** Acceptă o cerere: devine programare confirmată și clientul primește confirmarea obișnuită. */
export async function acceptRequest(env: Env, id: string, adminId: string | null) {
  const now = iso(new Date());
  const r = await env.DB.prepare(
    `UPDATE bookings SET status = 'confirmed', request_outcome = 'accepted', request_answered_at = ?, request_answered_by = ?
     WHERE id = ? AND status = 'requested' AND starts_at > ?`,
  )
    .bind(now, adminId, id, now)
    .run();
  if (!r.meta.changes) throw new HttpError(409, await whyNotPending(env, id));
  await applyCredit(env, id).catch((e) => console.error('apply credit', id, e));
  const b = (await getBooking(env, id))!;
  await closeOnBooking(env, b.clientId, b.serviceId, b.start);
  await notifyBooking(env, b, 'confirm');
  return b;
}

/** Refuză o cerere: se anulează (ora se eliberează) și clientul primește motivul. */
export async function refuseRequest(env: Env, id: string, adminId: string | null, reason: string) {
  const now = iso(new Date());
  let why = String(reason ?? '').trim().replace(/\s+/g, ' ').slice(0, 200);
  // Motivul intră în mijlocul mesajului: îl încheiem cu punct, ca propoziția următoare să se lege.
  if (why && !/[.!?]$/.test(why)) why += '.';
  const r = await env.DB.prepare(
    `UPDATE bookings SET status = 'cancelled', cancelled_at = ?, cancelled_by = 'staff', cancelled_by_admin = ?,
       request_outcome = 'refused', request_answered_at = ?, request_answered_by = ?, refuse_reason = ?
     WHERE id = ? AND status = 'requested'`,
  )
    .bind(now, adminId, now, adminId, why || null, id)
    .run();
  if (!r.meta.changes) throw new HttpError(409, await whyNotPending(env, id));
  const b = (await getBooking(env, id))!;
  await notifyBooking(env, b, 'booking_request_refused', { reason: why });
  await freedSlot(env, b.start);
  return b;
}

/** S-a eliberat o oră: anunțăm pe loc lista de așteptare a zilei (cron-ul o verifică oricum la 5 minute). */
export async function freedSlot(env: Env, start: string) {
  try {
    await checkWaitlist(env, { day: localDay(env.TIMEZONE, new Date(start)) });
  } catch (e) {
    console.error('waitlist check', e);
  }
}

async function whyNotPending(env: Env, id: string) {
  const b = await env.DB.prepare('SELECT status, starts_at FROM bookings WHERE id = ?').bind(id).first<{ status: string; starts_at: string }>();
  if (!b) return 'booking_not_found';
  if (b.status === 'requested') return 'request_expired';
  return 'request_already_answered';
}

/**
 * Cererile la care nu a răspuns nimeni până la ora programării se anulează singure (din cron).
 * Fiecare se marchează înainte de mesaj, ca o rulare suprapusă să nu-l trimită de două ori.
 */
export async function expireRequests(env: Env, now = new Date()) {
  const due = await env.DB.prepare(`${BOOKING_SELECT} WHERE b.status = 'requested' AND b.starts_at <= ? LIMIT 200`)
    .bind(iso(now))
    .all<BookingRow>();
  let n = 0;
  for (const row of due.results) {
    const r = await env.DB.prepare(
      `UPDATE bookings SET status = 'cancelled', cancelled_at = ?, request_outcome = 'expired', request_answered_at = ? WHERE id = ? AND status = 'requested'`,
    )
      .bind(iso(now), iso(now), row.id)
      .run();
    if (!r.meta.changes) continue;
    n++;
    try {
      await notifyBooking(env, { ...booking(row), status: 'cancelled' }, 'booking_request_expired');
    } catch (e) {
      console.error('request expired notify', row.id, e);
    }
  }
  return n;
}

/**
 * Barberly a refuzat ora aleasă de client (acolo e ocupată, la noi liberă). Ora se ascunde câteva ore pentru clienți,
 * iar echipa (frizerul, proprietarul) primește o singură dată un anunț, ca să verifice în Barberly ce ocupă ora
 * (de obicei o pauză sau un timp blocat pus direct acolo). Nu aruncă niciodată.
 */
async function barberlyRefused(env: Env, bookingId: string, clientId: string, barberId: string, s: number, e: number, moving = false) {
  try {
    const { rememberBusy } = await import('./barberlyBusy');
    const first = await rememberBusy(env, { barberId, s, e, clientId });
    if (!first) return;
    const b = await getBooking(env, bookingId);
    if (!b) return;
    const { notifyStaff } = await import('./staffNotify');
    await notifyStaff(env, { ...b, start: new Date(s).toISOString(), end: new Date(e).toISOString() }, 'barberly_busy', null, { moving });
  } catch (err) {
    console.error('barberly refused', bookingId, err);
  }
}
