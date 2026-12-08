import { BOOKING_SELECT, freedSlot } from './bookings';
import { creditBooking, refundClientCredits } from './payments';
import { cancelClientRecurring } from './recurring';
import type { Cell } from './xlsx';
import { booking, client, type BookingRow, type ClientRow } from './db';
import { HttpError, type Env } from './env';
import { iso, localDay } from './time';
import { getOrders, setOrderStatus } from './shop';
import { getIdentity, wipeIdentity } from './identity';
import { getBonuses } from './referrals';
import { getSubscriptions } from './subscriptions';
import { anonymizeConsents, listConsents } from './consents';

/** Toate datele unui client, pentru „Descarcă datele mele” (portabilitate, art. 20 GDPR). */
export async function exportClient(env: Env, id: string) {
  const c = await env.DB.prepare('SELECT * FROM clients WHERE id = ? AND deleted_at IS NULL').bind(id).first<ClientRow & { terms_accepted_at: string | null }>();
  if (!c) throw new HttpError(404, 'not_found');
  const [bk, msgs, tokens] = await Promise.all([
    env.DB.prepare(`${BOOKING_SELECT} WHERE b.client_id = ? ORDER BY b.starts_at`).bind(id).all<BookingRow>(),
    // Numărul nedovedit (cont făcut cu cod pe e-mail sau Apple / Google) poate fi al altcuiva: mesajele trimise lui nu intră în export.
    env.DB.prepare('SELECT channel, kind, created_at, status FROM message_log WHERE recipient = ? OR recipient = ? ORDER BY id').bind(phoneOf(c), c.email ?? '').all(),
    env.DB.prepare('SELECT platform, updated_at FROM push_tokens WHERE client_id = ?').bind(id).all(),
  ]);
  const orders = (await getOrders(env, 'o.client_id = ?', [id], 1000)).map(({ clientName: _n, clientPhone: _p, ...o }) => o);
  // Notițele echipei despre client intră și ele (dreptul de acces, art. 15 GDPR, acoperă tot ce știm despre el).
  const { notes: teamNotes, ...profile } = client(c);
  const identity = await getIdentity(env, id, false);
  const bonuses = await getBonuses(env, id, false);
  const subscriptions = await getSubscriptions(env, id, false);
  return {
    exportedAt: iso(new Date()),
    // Despre parolă doar dacă există și când a fost pusă; hash-ul nu iese niciodată.
    profile: {
      ...profile,
      termsAcceptedAt: c.terms_accepted_at,
      marketingConsentAt: (c as { marketing_consent_at?: string | null }).marketing_consent_at ?? null,
      passwordSetAt: (c as { password_set_at?: string | null }).password_set_at ?? null,
      teamNotes,
    },
    bookings: bk.results.map((b) => {
      const { clientName: _n, clientPhone: _p, ...rest } = booking(b);
      return rest;
    }),
    messages: msgs.results,
    orders,
    tafIdentity: identity,
    bonuses,
    subscriptions,
    devices: tokens.results,
    giftCards: (
      await env.DB.prepare('SELECT code, amount_bani, balance_bani, recipient_name, status, created_at FROM gift_cards WHERE buyer_client_id = ? OR recipient_phone = ?')
        .bind(id, phoneOf(c))
        .all()
    ).results,
    // Și dacă perechea apare ca exemplu altor clienți (consilierul AI), cu data acordului și a retragerii.
    beforeAfter: (
      await env.DB.prepare('SELECT id, created_at, show_example, example_consent_at, example_withdrawn_at FROM before_after WHERE client_id = ?').bind(id).all()
    ).results,
    // Dovada acordurilor (termeni, confidențialitate, oferte), cu adresa IP și dispozitivul din acel moment.
    consents: await listConsents(env, id),
    // Tombola săptămânală: premiile câștigate (fără lista celorlalți participanți).
    raffleWins: (await env.DB.prepare('SELECT week, prize, status, drawn_at FROM raffle_draws WHERE client_id = ? ORDER BY drawn_at').bind(id).all()).results,
    waitlist: (await env.DB.prepare('SELECT service_id, barber_id, day, part, status, notify_count, created_at FROM waitlist WHERE client_id = ? ORDER BY created_at').bind(id).all()).results,
  };
}

/**
 * Ștergerea contului (art. 17 GDPR): datele de identificare dispar, programările viitoare se anulează,
 * iar istoricul rămâne anonimizat pentru evidența contabilă.
 */
export async function deleteClient(env: Env, id: string) {
  const now = iso(new Date());
  const c = await env.DB.prepare('SELECT phone, email, phone_unverified FROM clients WHERE id = ? AND deleted_at IS NULL').bind(id).first<{ phone: string; email: string | null; phone_unverified: number | null }>();
  if (!c) throw new HttpError(404, 'not_found');
  // Abonamentele cu plată recurentă se opresc imediat în Stripe (nicio plată după ștergere), iar clientul Stripe se șterge.
  try {
    await cancelClientRecurring(env, id);
  } catch (e) {
    console.error('recurring on delete', id, e);
  }
  // Comenzile nepreluate se anulează (stocul revine, iar plata online se returnează pe card sau apare „de returnat” în panou).
  const open = await env.DB.prepare(`SELECT id FROM orders WHERE client_id = ? AND status IN ('new', 'ready')`).bind(id).all<{ id: string }>();
  for (const o of open.results) await setOrderStatus(env, o.id, 'cancelled', ['new', 'ready']);
  await wipeIdentity(env, id);
  // Programările viitoare care se anulează: după ștergere le întoarcem banii (dacă au fost plătite online) și anunțăm lista de așteptare.
  const future = await env.DB.prepare(`SELECT id, starts_at FROM bookings WHERE client_id = ? AND status IN ('confirmed','requested') AND starts_at > ?`)
    .bind(id, now)
    .all<{ id: string; starts_at: string }>();
  await env.DB.batch([
    env.DB.prepare(`UPDATE orders SET note = '' WHERE client_id = ?`).bind(id),
    // Anulate la cererea clientului (și-a șters contul), nu de echipă.
    env.DB.prepare(`UPDATE bookings SET status = 'cancelled', cancelled_at = ?, cancelled_by = 'client' WHERE client_id = ? AND status IN ('confirmed','requested') AND starts_at > ?`).bind(now, id, now),
    env.DB.prepare(`UPDATE bookings SET note = '' WHERE client_id = ?`).bind(id),
    env.DB.prepare('DELETE FROM push_tokens WHERE client_id = ?').bind(id),
    env.DB.prepare(`UPDATE waitlist SET status = 'removed', removed_by = 'client', closed_at = ? WHERE client_id = ? AND status IN ('waiting','notified')`).bind(now, id),
    // Pozele înainte/după arată fața clientului: se șterg cu tot cu fișiere.
    env.DB.prepare('DELETE FROM media WHERE id IN (SELECT before_media FROM before_after WHERE client_id = ?1 UNION SELECT after_media FROM before_after WHERE client_id = ?1)').bind(id),
    env.DB.prepare('DELETE FROM before_after WHERE client_id = ?').bind(id),
    // Contoarele zilnice ale asistentului și ale consilierului de tunsori (cheia conține id-ul clientului).
    env.DB.prepare(`DELETE FROM assistant_usage WHERE key IN (?1, 'advisor:' || ?1, 'advisor-try:' || ?1)`).bind(id),
    // Cardurile cadou rămân valabile (sunt plătite), dar fără datele lui.
    // Doar dacă numărul e dovedit: altfel cardul e al celui care are cu adevărat numărul și rămâne legat de el.
    env.DB.prepare(`UPDATE gift_cards SET recipient_phone = NULL WHERE recipient_phone = ?`).bind(phoneOf(c)),
    env.DB.prepare(`UPDATE gift_cards SET message = '' WHERE buyer_client_id = ?`).bind(id),
    env.DB.prepare(`DELETE FROM sessions WHERE kind = 'client' AND subject_id = ?`).bind(id),
    env.DB.prepare('DELETE FROM otp_codes WHERE phone = ?').bind(c.phone),
    env.DB.prepare('DELETE FROM client_identities WHERE client_id = ?').bind(id),
    // Încercările greșite de parolă legate de cont.
    env.DB.prepare('DELETE FROM login_failures WHERE key = ?').bind(`acct:${id}`),
    // Acordurile rămân doar anonime (fără IP și dispozitiv), ca dovadă că acest cont a existat și a acceptat.
    anonymizeConsents(env, id, now),
    env.DB.prepare(`UPDATE message_log SET recipient = 'sters' WHERE recipient = ? OR recipient = ?`).bind(phoneOf(c), c.email ?? '\u0000'),
    env.DB.prepare(
      `UPDATE clients SET phone = ?, name = '', email = NULL, notes = '', marketing_sms = 0, marketing_email = 0, marketing_push = 0, marketing_consent_at = NULL, password_hash = NULL, password_set_at = NULL, hist_visits = NULL, hist_spent_bani = NULL, hist_cancelled = NULL, hist_cancelled_bani = NULL, hist_noshows = NULL, hist_noshow_bani = NULL, hist_first_visit = NULL, hist_last_visit = NULL, preferred_barber_id = NULL, deleted_at = ? WHERE id = ?`,
    ).bind(`deleted:${id}`, now, id),
  ]);
  for (const b of future.results) {
    try {
      await creditBooking(env, b.id, 'Cont șters');
    } catch (e) {
      console.error('credit on delete', b.id, e);
    }
  }
  // Contul nu mai există: soldul (inclusiv din anulări mai vechi) se returnează pe card.
  await refundClientCredits(env, id);
  // O singură verificare pe zi.
  const days = new Map(future.results.map((b) => [localDay(env.TIMEZONE, new Date(b.starts_at)), b.starts_at]));
  for (const start of days.values()) await freedSlot(env, start);
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Previne formulele în Excel și escapează ghilimelele.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",;\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

async function clientsTable(env: Env) {
  const r = await env.DB.prepare(
    `SELECT c.*,
       (SELECT count(*) FROM bookings WHERE client_id = c.id AND status IN ('confirmed','completed')) AS visits,
       (SELECT max(starts_at) FROM bookings WHERE client_id = c.id AND status IN ('confirmed','completed')) AS last_visit
     FROM clients c WHERE c.deleted_at IS NULL ORDER BY c.created_at`,
  ).all<ClientRow & { visits: number; last_visit: string | null }>();
  const head = ['Nume', 'Telefon', 'E-mail', 'Data nașterii', 'Limba', 'Vizite', 'Ultima vizită', 'Oferte SMS', 'Oferte e-mail', 'Oferte push', 'Notițe', 'Client din'];
  const rows = r.results.map((c) => [
    c.name,
    c.phone,
    c.email,
    c.birth_date ?? null,
    c.lang,
    c.visits,
    c.last_visit?.slice(0, 10) ?? null,
    c.marketing_sms ? 'da' : 'nu',
    c.marketing_email ? 'da' : 'nu',
    c.marketing_push ? 'da' : 'nu',
    c.notes,
    c.created_at.slice(0, 10),
  ]);
  return { head, rows };
}

export async function clientsCsv(env: Env) {
  const { head, rows } = await clientsTable(env);
  // BOM ca Excel să citească diacriticele.
  return '\ufeff' + [head.join(';'), ...rows.map((r) => r.map(csvCell).join(';'))].join('\r\n');
}

/** Același tabel, pentru fișierul Excel (acolo textele rămân text, nu devin formule). */
export async function clientsCells(env: Env): Promise<Cell[][]> {
  const { head, rows } = await clientsTable(env);
  return [head, ...rows];
}

/** Numărul clientului, doar dacă e dovedit (cod prin SMS); altfel un text care nu se potrivește cu niciun număr. */
function phoneOf(c: { phone: string; phone_unverified?: number | null }) {
  return c.phone_unverified ? '-' : c.phone;
}
