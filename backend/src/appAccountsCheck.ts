import { getSetting, setSetting } from './db';
import type { Env } from './env';
import { mergeClients, phoneTail, profiles, scanDuplicates, type DupProfile } from './clientMerge';
import { iso } from './time';
import { WALKIN_ID } from './walkin';

/**
 * Clienți → Verificare conturi aplicație: clienții cu cont în aplicație își văd în aplicație DOAR programările de pe fișa contului.
 * Dacă o programare (din Barberly sau din panou) a ajuns pe altă fișă a aceluiași om (același număr scris diferit, același e-mail,
 * același nume), clientul n-o vede. Aici se găsesc aceste cazuri; cele sigure (același număr scris diferit) se repară singure.
 */

export type AppProblem = {
  key: string;
  kind: 'phone' | 'email' | 'name';
  label: string;
  app: DupProfile;
  others: DupProfile[];
  /** Programări viitoare pe celelalte fișe (clientul nu le vede în aplicație). */
  hidden: number;
  blocked: null | 'both_app' | 'both_subs';
};

const ACTIVE = `deleted_at IS NULL AND id != '${WALKIN_ID}'`;

/** Verificarea completă, pentru pagina din panou. */
export async function appAccountsCheck(env: Env) {
  const [scan, count, auto, recent] = await Promise.all([
    scanDuplicates(env),
    env.DB.prepare(`SELECT count(*) AS n FROM clients WHERE terms_accepted_at IS NOT NULL AND ${ACTIVE}`).first<{ n: number }>(),
    getSetting<{ at: string | null; merged: number }>(env, 'app_check_auto', { at: null, merged: 0 }),
    env.DB.prepare(
      `SELECT m.created_at, m.removed_name, m.removed_phone, m.moved, c.id AS kept_id, c.name AS kept_name, c.phone AS kept_phone
       FROM client_merges m JOIN clients c ON c.id = m.kept_id
       WHERE m.admin_id IS NULL AND m.created_at > ? ORDER BY m.created_at DESC LIMIT 50`,
    )
      .bind(iso(new Date(Date.now() - 30 * 86_400_000)))
      .all<{ created_at: string; removed_name: string; removed_phone: string; moved: string; kept_id: string; kept_name: string; kept_phone: string }>(),
  ]);
  const problems: AppProblem[] = [];
  for (const g of scan.groups) {
    const apps = g.profiles.filter((p) => p.app);
    if (!apps.length) continue;
    const others = g.profiles.filter((p) => !p.app);
    // Două conturi în aplicație ale aceluiași om: fiecare vede doar ce e pe el.
    if (apps.length > 1) {
      problems.push({ key: g.key, kind: g.kind, label: g.label, app: apps[0], others: g.profiles.filter((p) => p.id !== apps[0].id), hidden: 0, blocked: 'both_app' });
      continue;
    }
    // Doar fișele cu programări sau vizite contează (o fișă goală nu ascunde nimic). La „același nume” proprietarul verifică telefonul.
    const relevant = others.filter((p) => p.future > 0 || p.visits > 0);
    if (!relevant.length) continue;
    problems.push({
      key: g.key,
      kind: g.kind,
      label: g.label,
      app: apps[0],
      others: relevant,
      hidden: relevant.reduce((a, p) => a + p.future, 0),
      blocked: g.blocked === 'both_subs' ? 'both_subs' : null,
    });
  }
  const order = { phone: 0, email: 1, name: 2 } as const;
  problems.sort((a, b) => b.hidden - a.hidden || order[a.kind] - order[b.kind]);
  return {
    at: scan.at,
    appAccounts: count?.n ?? 0,
    withProblems: new Set(problems.map((p) => p.app.id)).size,
    hidden: problems.reduce((a, p) => a + p.hidden, 0),
    problems,
    auto: {
      at: auto.at,
      lastMerged: auto.merged,
      recent: recent.results.map((r) => ({
        at: r.created_at,
        keptId: r.kept_id,
        keptName: r.kept_name,
        keptPhone: r.kept_phone,
        removedName: r.removed_name,
        removedPhone: r.removed_phone,
        bookings: (JSON.parse(r.moved || '{}') as { bookings?: number }).bookings ?? 0,
      })),
    },
  };
}

/**
 * Reparația sigură, fără om: același număr scris diferit (ultimele 9 cifre), cu UN singur cont în aplicație cu numărul dovedit
 * (cod prin SMS). Celelalte fișe se îmbină în cont: programările, vizitele, soldul etc. apar în aplicație, iar numărul vechi rămâne
 * legat de cont (programările următoare din Barberly vin direct acolo). Cu `tail`, doar numărul acela (imediat după crearea contului).
 */
export async function autoFixAppAccounts(env: Env, tail?: string) {
  if (tail !== undefined && tail.length < 9) return { merged: 0, skipped: 0 };
  const groups = await env.DB.prepare(
    `SELECT substr(phone, -9) AS k, group_concat(id) AS ids FROM clients
     WHERE ${ACTIVE} AND phone LIKE '+%' AND length(phone) >= 11 ${tail ? 'AND substr(phone, -9) = ?' : ''}
     GROUP BY k HAVING count(*) > 1 AND sum(terms_accepted_at IS NOT NULL) >= 1 LIMIT 200`,
  )
    .bind(...(tail ? [tail] : []))
    .all<{ k: string; ids: string }>();
  let merged = 0;
  let skipped = 0;
  if (groups.results.length) {
    const ignored = await env.DB.prepare('SELECT pair FROM client_not_duplicates').all<{ pair: string }>();
    const notSame = new Set(ignored.results.map((x) => x.pair));
    const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    for (const g of groups.results) {
      const ids = g.ids.split(',').slice(0, 6);
      const rows = await env.DB.prepare(
        `SELECT id, terms_accepted_at IS NOT NULL AS app, coalesce(phone_unverified, 0) AS unverified FROM clients WHERE id IN (${ids.map(() => '?').join(',')})`,
      )
        .bind(...ids)
        .all<{ id: string; app: number; unverified: number }>();
      const apps = rows.results.filter((r) => r.app);
      // Doi oameni cu cont, sau contul n-are numărul dovedit: rămâne pentru proprietar (pagina arată cazul).
      if (apps.length !== 1 || apps[0].unverified) {
        skipped++;
        continue;
      }
      for (const o of rows.results.filter((r) => !r.app)) {
        if (notSame.has(pairKey(apps[0].id, o.id))) continue;
        try {
          await mergeClients(env, apps[0].id, o.id, {}, null);
          merged++;
        } catch {
          // Ex. abonamente active pe ambele fișe: rămâne pentru proprietar.
          skipped++;
        }
      }
    }
  }
  if (tail === undefined) await setSetting(env, 'app_check_auto', { at: iso(new Date()), merged });
  return { merged, skipped };
}

/** Din cron: o dată pe oră. */
export async function autoFixAppAccountsHourly(env: Env, now: Date) {
  const s = await getSetting<{ at: string | null; merged: number }>(env, 'app_check_auto', { at: null, merged: 0 });
  if (s.at && now.getTime() - Date.parse(s.at) < 3_600_000) return;
  await autoFixAppAccounts(env);
}

type LookBooking = { id: string; start: string; status: string; barber: string; service: string; source: string };

async function bookingsOf(env: Env, clientId: string): Promise<{ upcoming: LookBooking[]; past: LookBooking[] }> {
  const r = await env.DB.prepare(
    `SELECT b.id, b.starts_at, b.status, b.source, coalesce(br.name, '') AS barber, coalesce(s.name, '') AS service
     FROM bookings b LEFT JOIN barbers br ON br.id = b.barber_id LEFT JOIN services s ON s.id = b.service_id
     WHERE b.client_id = ? ORDER BY b.starts_at DESC LIMIT 100`,
  )
    .bind(clientId)
    .all<{ id: string; starts_at: string; status: string; source: string; barber: string; service: string }>();
  const now = Date.now();
  const list = r.results.map((b) => ({ id: b.id, start: b.starts_at, status: b.status, barber: b.barber, service: b.service, source: b.source }));
  // Ca în aplicație: la „Urmează” stau cele confirmate / în așteptare de acum încolo (cele confirmate încă 30 de minute după oră).
  const isUp = (b: LookBooking) =>
    (b.status === 'confirmed' || b.status === 'requested') && Date.parse(b.start) >= now - (b.status === 'confirmed' ? 30 * 60_000 : 0);
  return { upcoming: list.filter(isUp).reverse().slice(0, 10), past: list.filter((b) => !isUp(b)).slice(0, 5) };
}

/**
 * „Verifică un client” (când cineva spune că nu-și vede programarea): fișele găsite după telefon sau nume, fiecare cu ce vede
 * în aplicație, plus celelalte fișe care par ale lui (același număr scris diferit, același e-mail, același nume).
 */
export async function lookupClient(env: Env, qRaw: string) {
  const q = qRaw.trim().slice(0, 40);
  const digits = q.replace(/\D/g, '');
  let ids: string[] = [];
  if (digits.length >= 6 && /^[+\d\s\-().]+$/.test(q)) {
    const r = await env.DB.prepare(`SELECT id FROM clients WHERE ${ACTIVE} AND replace(phone, '+', '') LIKE ? LIMIT 8`)
      .bind(`%${digits.slice(-9)}`)
      .all<{ id: string }>();
    ids = r.results.map((x) => x.id);
  } else if (q.length >= 2) {
    // Fiecare cuvânt din nume (tiparul LIKE din D1 are cel mult 50 de octeți).
    const words = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 3).map((w) => w.slice(0, 20));
    const r = await env.DB.prepare(`SELECT id FROM clients WHERE ${ACTIVE} AND ${words.map(() => `lower(name) LIKE ?`).join(' AND ')} LIMIT 8`)
      .bind(...words.map((w) => `%${w}%`))
      .all<{ id: string }>();
    ids = r.results.map((x) => x.id);
  }
  const found = await profiles(env, ids);
  // Fișele înrudite (aceleași reguli ca la duplicate).
  const related = new Map<string, { reason: 'phone' | 'email' | 'name' }>();
  for (const p of found) {
    const raw = await env.DB.prepare('SELECT phone, email, name FROM clients WHERE id = ?').bind(p.id).first<{ phone: string; email: string | null; name: string }>();
    if (!raw) continue;
    const tail = phoneTail(raw.phone);
    const name = raw.name.trim().toLowerCase().replace(/\s+/g, ' ');
    const r = await env.DB.prepare(
      `SELECT id, CASE WHEN ?2 != '' AND substr(phone, -9) = ?2 AND phone LIKE '+%' THEN 'phone'
                       WHEN ?3 != '' AND lower(trim(email)) = ?3 THEN 'email' ELSE 'name' END AS reason
       FROM clients WHERE ${ACTIVE} AND id != ?1 AND (
         (?2 != '' AND substr(phone, -9) = ?2 AND phone LIKE '+%') OR (?3 != '' AND lower(trim(email)) = ?3)
         OR (instr(?4, ' ') > 0 AND lower(trim(replace(replace(name, '  ', ' '), '  ', ' '))) = ?4)) LIMIT 6`,
    )
      .bind(p.id, tail.length === 9 ? tail : '', (raw.email ?? '').trim().toLowerCase(), name)
      .all<{ id: string; reason: 'phone' | 'email' | 'name' }>();
    for (const x of r.results) if (!ids.includes(x.id) && !related.has(x.id)) related.set(x.id, { reason: x.reason });
  }
  const rel = await profiles(env, [...related.keys()]);
  const withBookings = async (list: DupProfile[]) => Promise.all(list.map(async (p) => ({ ...p, ...(await bookingsOf(env, p.id)) })));
  return {
    clients: await withBookings(found),
    related: (await withBookings(rel)).map((p) => ({ ...p, reason: related.get(p.id)!.reason })),
  };
}
