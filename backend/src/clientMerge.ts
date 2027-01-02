import { newId } from './auth';
import { getSetting, setSetting } from './db';
import { HttpError, type Env } from './env';
import { iso } from './time';
import { WALKIN_ID } from './walkin';

/**
 * Clienți dublați (Clienți → Posibile duplicate), ca la Barberly: aceeași persoană cu două fișe (ex. una din Barberly și una
 * din aplicație, sau două telefoane). Pagina arată grupurile, iar „Îmbină” mută totul pe fișa care rămâne.
 * La noi un telefon e pe o singură fișă, deci grupurile sunt: același e-mail, același nume și prenume, același număr scris diferit.
 */

export type DupKind = 'email' | 'name' | 'phone';
export type DupProfile = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  app: boolean;
  visits: number;
  lastVisit: string | null;
  future: number;
  activeSubs: number;
  credit: number;
  giftCards: number;
  bonuses: number;
  createdAt: string;
  blocked: boolean;
};
export type DupGroup = {
  key: string;
  kind: DupKind;
  label: string;
  profiles: DupProfile[];
  /** Fișa propusă să rămână: cea cu cont în aplicație, altfel cea cu mai multe vizite. */
  keepId: string;
  /** De ce nu se poate îmbina încă (null = se poate). */
  blocked: null | 'both_app' | 'both_subs';
  /** Programări viitoare pe o fișă fără cont, în timp ce clientul intră în aplicație cu altă fișă: nu le vede. */
  hidden: number;
};

const MAX_GROUP = 6;
const ACTIVE = `c.deleted_at IS NULL AND c.id != '${WALKIN_ID}'`;
const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Fișele (cu cifrele de comparat), pentru o listă de id-uri. */
export async function profiles(env: Env, ids: string[]): Promise<DupProfile[]> {
  if (!ids.length) return [];
  const now = iso(new Date());
  const out: DupProfile[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50);
    const r = await env.DB.prepare(
      `SELECT c.id, c.name, c.phone, c.email, c.created_at, c.terms_accepted_at, c.phone_unverified, c.blocked_at, c.hist_visits, c.hist_last_visit,
         (SELECT count(*) FROM bookings b WHERE b.client_id = c.id AND b.status = 'completed') AS done,
         (SELECT max(b.starts_at) FROM bookings b WHERE b.client_id = c.id AND b.status = 'completed') AS last_done,
         (SELECT count(*) FROM bookings b WHERE b.client_id = c.id AND b.status IN ('confirmed','requested') AND b.starts_at > ?1) AS future,
         (SELECT count(*) FROM subscriptions s WHERE s.client_id = c.id AND s.status = 'active' AND s.ends_at > ?1)
           + (SELECT count(*) FROM recurring_subs r WHERE r.client_id = c.id AND r.status IN ('active','past_due')) AS subs,
         (SELECT coalesce(sum(p.credit_bani), 0) FROM online_payments p WHERE p.client_id = c.id AND p.status = 'paid') AS credit,
         (SELECT count(*) FROM gift_cards g WHERE g.buyer_client_id = c.id AND g.status = 'active' AND g.balance_bani > 0) AS gifts,
         (SELECT count(*) FROM bonuses x WHERE x.client_id = c.id AND x.status = 'active') AS bonuses
       FROM clients c WHERE c.id IN (${part.map((_, j) => `?${j + 2}`).join(',')}) AND ${ACTIVE}`,
    )
      .bind(now, ...part)
      .all<{
        id: string; name: string; phone: string; email: string | null; created_at: string; terms_accepted_at: string | null; phone_unverified: number | null;
        blocked_at: string | null; hist_visits: number | null; hist_last_visit: string | null; done: number; last_done: string | null; future: number; subs: number;
        credit: number; gifts: number; bonuses: number;
      }>();
    for (const c of r.results) {
      const last = [c.last_done, c.hist_last_visit].filter(Boolean).sort().pop() ?? null;
      out.push({
        id: c.id,
        name: c.name,
        phone: c.phone_unverified ? `${c.phone} (nedovedit)` : c.phone,
        email: c.email,
        app: !!c.terms_accepted_at,
        visits: (c.hist_visits ?? 0) + c.done,
        lastVisit: last,
        future: c.future,
        activeSubs: c.subs,
        credit: c.credit / 100,
        giftCards: c.gifts,
        bonuses: c.bonuses,
        createdAt: c.created_at,
        blocked: !!c.blocked_at,
      });
    }
  }
  return out;
}

/** Fișa care rămâne: cu cont în aplicație; apoi cu mai multe vizite; apoi cea mai veche. */
export function pickKeep(list: DupProfile[]) {
  return [...list].sort((a, b) => Number(b.app) - Number(a.app) || b.visits - a.visits || a.createdAt.localeCompare(b.createdAt))[0].id;
}

function blockedReason(list: DupProfile[]): DupGroup['blocked'] {
  if (list.filter((p) => p.app).length >= 2) return 'both_app';
  if (list.filter((p) => p.activeSubs > 0).length >= 2) return 'both_subs';
  return null;
}

/** Caută toate grupurile (citește toți clienții o dată); rezultatul se ține în setări, cu ora verificării. */
export async function scanDuplicates(env: Env) {
  const [byEmail, byName, byPhone, ignored] = await Promise.all([
    env.DB.prepare(
      `SELECT lower(trim(c.email)) AS k, group_concat(c.id) AS ids, count(*) AS n FROM clients c
       WHERE ${ACTIVE} AND coalesce(trim(c.email), '') != '' GROUP BY k HAVING n > 1 LIMIT 300`,
    ).all<{ k: string; ids: string; n: number }>(),
    // Nume și prenume (cel puțin două cuvinte), fără diferența de litere mari și spații.
    env.DB.prepare(
      `SELECT lower(trim(replace(replace(c.name, '  ', ' '), '  ', ' '))) AS k, group_concat(c.id) AS ids, count(*) AS n FROM clients c
       WHERE ${ACTIVE} AND instr(trim(c.name), ' ') > 0 GROUP BY k HAVING n > 1 LIMIT 300`,
    ).all<{ k: string; ids: string; n: number }>(),
    // Același număr scris diferit (ex. +40 7xx și +4007xx): ultimele 9 cifre la fel.
    env.DB.prepare(
      `SELECT substr(c.phone, -9) AS k, group_concat(c.id) AS ids, count(*) AS n FROM clients c
       WHERE ${ACTIVE} AND c.phone LIKE '+%' AND length(c.phone) >= 11 GROUP BY k HAVING n > 1 LIMIT 300`,
    ).all<{ k: string; ids: string; n: number }>(),
    env.DB.prepare('SELECT pair FROM client_not_duplicates').all<{ pair: string }>(),
  ]);
  const notSame = new Set(ignored.results.map((x) => x.pair));
  const raw: Array<{ kind: DupKind; label: string; ids: string[] }> = [];
  for (const r of byPhone.results) raw.push({ kind: 'phone', label: `…${r.k}`, ids: r.ids.split(',') });
  for (const r of byEmail.results) raw.push({ kind: 'email', label: r.k, ids: r.ids.split(',') });
  for (const r of byName.results) raw.push({ kind: 'name', label: r.k, ids: r.ids.split(',') });

  // Același set de fișe în două liste (ex. același e-mail și același nume): apare o singură dată, în lista mai sigură.
  const seen = new Set<string>();
  const kept: typeof raw = [];
  for (const g of raw) {
    const ids = [...new Set(g.ids)].sort().slice(0, MAX_GROUP);
    // Perechile marcate „Nu este aceeași persoană” nu mai contează; grupul rămâne doar dacă mai are o pereche posibilă.
    const live = ids.filter((a) => ids.some((b) => b !== a && !notSame.has(pairKey(a, b))));
    if (live.length < 2) continue;
    const set = live.join(',');
    if (seen.has(set)) continue;
    seen.add(set);
    kept.push({ ...g, ids: live });
  }
  const all = await profiles(env, [...new Set(kept.flatMap((g) => g.ids))]);
  const byId = new Map(all.map((p) => [p.id, p]));
  const groups: DupGroup[] = [];
  for (const g of kept) {
    const list = g.ids.map((id) => byId.get(id)).filter((p): p is DupProfile => !!p);
    if (list.length < 2) continue;
    const keepId = pickKeep(list);
    const hasApp = list.some((p) => p.app);
    const hidden = g.kind === 'name' || !hasApp ? 0 : list.filter((p) => !p.app).reduce((a, p) => a + p.future, 0);
    groups.push({ key: `${g.kind}:${list.map((p) => p.id).join(',')}`, kind: g.kind, label: g.label, profiles: list, keepId, blocked: blockedReason(list), hidden });
  }
  const at = iso(new Date());
  const summary = { at, mergeable: groups.filter((g) => !g.blocked).length, hidden: groups.reduce((a, g) => a + g.hidden, 0) };
  await setSetting(env, 'dup_scan', summary);
  return { ...summary, groups };
}

/** Pentru anunțul din lista de clienți: cifrele ultimei verificări (se reface singură dacă e mai veche de o zi). */
export async function duplicateSummary(env: Env) {
  const s = await getSetting<{ at: string | null; mergeable: number; hidden: number }>(env, 'dup_scan', { at: null, mergeable: 0, hidden: 0 });
  if (!s.at || Date.now() - Date.parse(s.at) > 86_400_000) {
    const r = await scanDuplicates(env);
    return { at: r.at, mergeable: r.mergeable, hidden: r.hidden };
  }
  return s;
}

/** „Nu este aceeași persoană”: toate perechile din grup nu mai sunt propuse. */
export async function markNotDuplicates(env: Env, idsRaw: unknown, adminId: string | null) {
  const ids = [...new Set((Array.isArray(idsRaw) ? idsRaw : []).map((x) => String(x)).filter(Boolean))].slice(0, MAX_GROUP);
  if (ids.length < 2) throw new HttpError(400, 'invalid_group');
  const pairs: string[] = [];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) pairs.push(pairKey(ids[i], ids[j]));
  await env.DB.batch(pairs.map((p) => env.DB.prepare('INSERT OR IGNORE INTO client_not_duplicates (pair, created_by) VALUES (?, ?)').bind(p, adminId)));
  await env.DB.prepare(`DELETE FROM settings WHERE key = 'dup_scan'`).run();
  return { ok: true, pairs: pairs.length };
}

/** Câmpurile pe care proprietarul le poate alege din cealaltă fișă („Comparați și alegeți”). */
const PICKABLE = ['name', 'email', 'birth_date'] as const;
type Pick = Partial<Record<(typeof PICKABLE)[number], 'keep' | 'remove'>>;

type Row = Record<string, unknown> & { id: string; phone: string; name: string; email: string | null; terms_accepted_at: string | null; phone_unverified: number | null };

/**
 * Îmbină fișa `removeId` în `keepId`: vizitele (cu plățile și notele), programările, abonamentele, soldul, datoriile, cardurile cadou,
 * bonusurile, pozele, TAF Identity, acordurile și conturile Apple / Google trec pe fișa care rămâne. Numele, telefonul și e-mailul
 * ei rămân; câmpurile goale se completează din cealaltă. Numărul celeilalte rămâne legat de fișa păstrată (importurile îl recunosc).
 * Totul într-o singură tranzacție. Nu se poate anula.
 */
export async function mergeClients(env: Env, keepId: string, removeId: string, pick: Pick, adminId: string | null) {
  if (!keepId || !removeId || keepId === removeId) throw new HttpError(400, 'invalid_merge');
  if (keepId === WALKIN_ID || removeId === WALKIN_ID) throw new HttpError(400, 'invalid_merge');
  const rows = await env.DB.prepare(`SELECT * FROM clients WHERE id IN (?, ?) AND deleted_at IS NULL`).bind(keepId, removeId).all<Row>();
  const keep = rows.results.find((r) => r.id === keepId);
  const gone = rows.results.find((r) => r.id === removeId);
  if (!keep || !gone) throw new HttpError(404, 'client_not_found');
  const [pk, pr] = await Promise.all([profiles(env, [keepId]), profiles(env, [removeId])]);
  if (pk[0]?.app && pr[0]?.app) throw new HttpError(409, 'both_have_app');
  if ((pk[0]?.activeSubs ?? 0) > 0 && (pr[0]?.activeSubs ?? 0) > 0) throw new HttpError(409, 'both_active_subs');

  const now = iso(new Date());
  const empty = (v: unknown) => v === null || v === undefined || v === '';
  // Câmpurile goale ale fișei păstrate se completează din cealaltă; nume / e-mail / data nașterii se pot alege.
  const set: Record<string, unknown> = {};
  const fill = (col: string) => {
    if (empty(keep[col]) && !empty(gone[col])) set[col] = gone[col];
  };
  for (const col of ['name', 'email', 'birth_date', 'photo_url', 'identity_note', 'referral_code', 'referred_by', 'terms_accepted_at', 'password_hash', 'password_set_at', 'stripe_customer_id', 'preferred_barber_id', 'social_promo_at', 'social_promo_bonus', 'blocked_at', 'blocked_reason', 'blocked_by', 'birthday_greeted', 'last_active_at']) fill(col);
  for (const col of PICKABLE) if (pick[col] === 'remove' && !empty(gone[col])) set[col] = gone[col];
  // E-mailul ales trebuie să nu fie al unui al treilea cont.
  if (typeof set.email === 'string') {
    const other = await env.DB.prepare('SELECT 1 FROM clients WHERE lower(email) = lower(?) AND id NOT IN (?, ?) AND deleted_at IS NULL LIMIT 1').bind(set.email, keepId, removeId).first();
    if (other) delete set.email;
  }
  // Acordul pentru oferte: doar dacă fișa păstrată n-a spus nimic, se ia (întreg) cel al celeilalte.
  if (empty(keep.marketing_consent_at) && !empty(gone.marketing_consent_at)) {
    for (const col of ['marketing_consent_at', 'marketing_sms', 'marketing_email', 'marketing_push']) set[col] = gone[col];
  }
  if (Number(gone.club_member) && !Number(keep.club_member)) set.club_member = 1;
  // Istoricul din Barberly se adună.
  for (const col of ['hist_visits', 'hist_spent_bani', 'hist_cancelled', 'hist_cancelled_bani', 'hist_noshows', 'hist_noshow_bani']) {
    if (!empty(gone[col])) set[col] = Number(keep[col] ?? 0) + Number(gone[col]);
  }
  const minDay = [keep.hist_first_visit, gone.hist_first_visit].filter((x) => !empty(x)).sort()[0];
  const maxDay = [keep.hist_last_visit, gone.hist_last_visit].filter((x) => !empty(x)).sort().pop();
  if (minDay) set.hist_first_visit = minDay;
  if (maxDay) set.hist_last_visit = maxDay;
  const notesK = String(keep.notes ?? '').trim();
  const notesG = String(gone.notes ?? '').trim();
  if (notesG && notesG !== notesK) set.notes = notesK ? `${notesK}\n${notesG}` : notesG;
  // Parola merge doar împreună cu numărul ei dovedit; dacă fișa păstrată are deja cont, rămâne parola ei.
  if (!empty(keep.terms_accepted_at)) {
    delete set.password_hash;
    delete set.password_set_at;
  }

  // Cât se mută (pentru confirmare și jurnal).
  const count = async (sql: string) => (await env.DB.prepare(sql).bind(removeId).first<{ n: number }>())?.n ?? 0;
  const moved = {
    bookings: await count('SELECT count(*) AS n FROM bookings WHERE client_id = ?'),
    subscriptions: await count('SELECT count(*) AS n FROM subscriptions WHERE client_id = ?'),
    bonuses: await count('SELECT count(*) AS n FROM bonuses WHERE client_id = ?'),
    payments: await count('SELECT count(*) AS n FROM online_payments WHERE client_id = ?'),
    giftCards: await count('SELECT count(*) AS n FROM gift_cards WHERE buyer_client_id = ?'),
  };

  const gonePhone = gone.phone_unverified ? null : gone.phone;
  const keepPhone = keep.phone_unverified ? null : keep.phone;
  const cols = Object.keys(set);
  const st = (sql: string, ...v: unknown[]) => env.DB.prepare(sql).bind(...v);
  const stmts = [
    st('UPDATE bookings SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE subscriptions SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE recurring_subs SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE bonuses SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE bonuses SET referral_of = ?1 WHERE referral_of = ?2', keepId, removeId),
    st('UPDATE online_payments SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE orders SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE client_debts SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE gift_cards SET buyer_client_id = ?1 WHERE buyer_client_id = ?2', keepId, removeId),
    st('UPDATE client_photos SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE before_after SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE media SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE waitlist SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE push_tokens SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE client_identities SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE client_consents SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE raffle_draws SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE app_errors SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('UPDATE OR IGNORE qr_clients SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    st('DELETE FROM qr_clients WHERE client_id = ?', removeId),
    st('UPDATE clients SET referred_by = ?1 WHERE referred_by = ?2', keepId, removeId),
    // Cine era intrat în aplicație cu fișa îmbinată rămâne intrat, acum pe fișa păstrată (își vede toate programările).
    st(`UPDATE sessions SET subject_id = ?1 WHERE kind = 'client' AND subject_id = ?2`, keepId, removeId),
    // Cardurile primite pe numărul vechi apar acum pe fișa păstrată.
    ...(gonePhone && keepPhone ? [st('UPDATE gift_cards SET recipient_phone = ?1 WHERE recipient_phone = ?2', keepPhone, gonePhone)] : []),
    st('DELETE FROM otp_codes WHERE phone = ?', gone.phone),
    st('DELETE FROM login_failures WHERE key = ?', `acct:${removeId}`),
    // Fișa îmbinată dispare din liste (rămâne doar ca rând gol, fără date).
    st(
      `UPDATE clients SET phone = ?1, name = '', email = NULL, notes = '', password_hash = NULL, password_set_at = NULL, stripe_customer_id = NULL, referral_code = NULL,
         marketing_sms = 0, marketing_email = 0, marketing_push = 0, marketing_consent_at = NULL, hist_visits = NULL, hist_spent_bani = NULL, hist_cancelled = NULL,
         hist_cancelled_bani = NULL, hist_noshows = NULL, hist_noshow_bani = NULL, hist_first_visit = NULL, hist_last_visit = NULL, deleted_at = ?2 WHERE id = ?3`,
      `merged:${removeId}`,
      now,
      removeId,
    ),
    ...(cols.length ? [env.DB.prepare(`UPDATE clients SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).bind(...cols.map((c) => set[c]), keepId)] : []),
    // Numărul (și numerele îmbinate mai demult în fișa ștearsă) rămân legate de fișa păstrată.
    st('UPDATE client_phones SET client_id = ?1 WHERE client_id = ?2', keepId, removeId),
    ...(gonePhone ? [st('INSERT INTO client_phones (phone, client_id) VALUES (?1, ?2) ON CONFLICT(phone) DO UPDATE SET client_id = excluded.client_id', gonePhone, keepId)] : []),
    st(
      'INSERT INTO client_merges (id, kept_id, removed_id, removed_name, removed_phone, removed_email, moved, admin_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      newId('mg'),
      keepId,
      removeId,
      gone.name ?? '',
      gone.phone,
      gone.email,
      JSON.stringify(moved),
      adminId,
    ),
    st(`DELETE FROM settings WHERE key = 'dup_scan'`),
  ];
  await env.DB.batch(stmts);
  return { ok: true, keptId: keepId, moved };
}

/** Fișa căreia îi aparține un număr: cea care îl are acum sau cea în care a fost îmbinat. */
export async function clientIdByPhone(env: Env, phone: string): Promise<string | null> {
  const r = await env.DB.prepare(
    `SELECT id FROM clients WHERE phone = ?1 AND deleted_at IS NULL
     UNION ALL SELECT p.client_id FROM client_phones p JOIN clients c ON c.id = p.client_id AND c.deleted_at IS NULL WHERE p.phone = ?1 LIMIT 1`,
  )
    .bind(phone)
    .first<{ id: string }>();
  return r?.id ?? null;
}

/** Ultimele 9 cifre ale numărului: același număr scris cu alt prefix (+40 7…, +4007…, 0040 7…) are aceleași. */
export const phoneTail = (phone: string) => phone.replace(/\D/g, '').slice(-9);

/**
 * Fișa pentru un număr venit din afară (e-mail Barberly, panou): cea cu numărul exact, cea în care a fost îmbinat numărul,
 * apoi una singură cu același număr scris diferit (ultimele 9 cifre). La mai multe potriviri de felul ăsta se alege contul din
 * aplicație (cu numărul dovedit), dacă e unul singur; altfel niciuna (nu ghicim între doi oameni).
 */
export async function findClientForPhone(env: Env, phone: string): Promise<string | null> {
  const exact = await clientIdByPhone(env, phone);
  if (exact) return exact;
  const tail = phoneTail(phone);
  if (tail.length < 9) return null;
  const r = await env.DB.prepare(
    `SELECT id, terms_accepted_at IS NOT NULL AND coalesce(phone_unverified, 0) = 0 AS app FROM clients
     WHERE substr(phone, -9) = ? AND phone LIKE '+%' AND deleted_at IS NULL AND id != '${WALKIN_ID}' LIMIT 5`,
  )
    .bind(tail)
    .all<{ id: string; app: number }>();
  if (r.results.length === 1) return r.results[0].id;
  const apps = r.results.filter((x) => x.app);
  return apps.length === 1 ? apps[0].id : null;
}
