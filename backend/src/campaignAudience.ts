import type { Env } from './env';

/** Cui se trimite o campanie (ca în Barberly): toți clienții, un singur client sau cei care îndeplinesc condițiile. */
export type CampaignFilter =
  | { kind: 'all' }
  | { kind: 'one'; clientId: string }
  | {
      kind: 'cond';
      /** Nu au mai venit de cel puțin N zile. */
      notSinceDays?: number | null;
      /** Au venit în ultimele N zile. */
      withinDays?: number | null;
      /** Au cel puțin N vizite. */
      minVisits?: number | null;
      /** Clienții unui frizer (frizerul preferat sau au fost la el). */
      barberId?: string | null;
      /** Nu au nicio programare viitoare. */
      noUpcoming?: boolean;
      /** Nu au venit niciodată. */
      neverVisited?: boolean;
    };

type Channel = 'push' | 'email' | 'sms';

const int = (v: unknown, max: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : null;
};

/** Curăță filtrul primit din panou (nu are încredere în ce vine). */
export function cleanFilter(f: unknown): CampaignFilter {
  const x = (f ?? {}) as Record<string, unknown>;
  if (x.kind === 'one' && typeof x.clientId === 'string' && x.clientId) return { kind: 'one', clientId: x.clientId };
  if (x.kind === 'cond')
    return {
      kind: 'cond',
      notSinceDays: int(x.notSinceDays, 3650),
      withinDays: int(x.withinDays, 3650),
      minVisits: int(x.minVisits, 1000),
      barberId: typeof x.barberId === 'string' && x.barberId ? x.barberId : null,
      noUpcoming: !!x.noUpcoming,
      neverVisited: !!x.neverVisited,
    };
  return { kind: 'all' };
}

// Vizitele: cele din aplicație plus istoricul adus din Barberly (cel mai mare dintre ele, ca să nu le numărăm de două ori).
const PAST = `b.client_id = c.id AND b.status IN ('confirmed','completed') AND b.starts_at <= ?1`;
const LAST_VISIT = `max(coalesce(c.hist_last_visit, ''), coalesce((SELECT max(b.starts_at) FROM bookings b WHERE ${PAST}), ''))`;
const VISITS = `max(coalesce(c.hist_visits, 0), (SELECT count(*) FROM bookings b WHERE ${PAST}))`;

/** Condiția SQL (pe `clients c`) pentru filtru. ?1 = acum (ISO); restul parametrilor se adaugă în ordine. */
export function filterSql(f: CampaignFilter, now: string): { sql: string; args: unknown[] } {
  // ?1 (acum) e mereu legat; îl folosim mereu ca D1 să nu refuze un parametru nefolosit.
  const parts: string[] = ['c.deleted_at IS NULL', '?1 IS NOT NULL'];
  const args: unknown[] = [now];
  const p = () => `?${args.length + 1}`;
  if (f.kind === 'one') {
    parts.push(`c.id = ${p()}`);
    args.push(f.clientId);
  } else if (f.kind === 'cond') {
    const day = (n: number) => new Date(Date.parse(now) - n * 86_400_000).toISOString();
    if (f.neverVisited) parts.push(`${LAST_VISIT} = ''`);
    if (f.notSinceDays) {
      parts.push(`${LAST_VISIT} != '' AND ${LAST_VISIT} < ${p()}`);
      args.push(day(f.notSinceDays));
    }
    if (f.withinDays) {
      parts.push(`${LAST_VISIT} >= ${p()}`);
      args.push(day(f.withinDays));
    }
    if (f.minVisits) {
      parts.push(`${VISITS} >= ${p()}`);
      args.push(f.minVisits);
    }
    if (f.barberId) {
      const a = p();
      parts.push(`(c.preferred_barber_id = ${a} OR EXISTS (SELECT 1 FROM bookings b WHERE b.client_id = c.id AND b.barber_id = ${a} AND b.status IN ('confirmed','completed')))`);
      args.push(f.barberId);
    }
    if (f.noUpcoming) parts.push(`NOT EXISTS (SELECT 1 FROM bookings b WHERE b.client_id = c.id AND b.status IN ('confirmed','requested') AND b.starts_at > ?1)`);
  }
  return { sql: parts.join(' AND '), args };
}

/** Condiția că un client poate primi pe canal (pe lângă filtru). */
export function channelSql(channel: Channel, marketingOnly: boolean): string {
  const notBlocked = 'c.blocked_at IS NULL';
  if (channel === 'push')
    return `${notBlocked} AND EXISTS (SELECT 1 FROM push_tokens p WHERE p.client_id = c.id)${marketingOnly ? ' AND c.marketing_push = 1' : ''}`;
  if (channel === 'email') return `${notBlocked} AND c.marketing_email = 1 AND c.email IS NOT NULL AND c.email != ''`;
  return `${notBlocked} AND c.marketing_sms = 1`;
}

/** Câți primesc și de ce sunt omiși ceilalți (ca la Barberly: „1.392 rezultate · 837 omiși: …”). */
export async function audiencePreview(env: Env, channel: Channel, marketingOnly: boolean, f: CampaignFilter) {
  const { sql, args } = filterSql(f, new Date().toISOString());
  const hasApp = 'EXISTS (SELECT 1 FROM push_tokens p WHERE p.client_id = c.id)';
  const consent = channel === 'push' ? 'c.marketing_push = 1' : channel === 'email' ? 'c.marketing_email = 1' : 'c.marketing_sms = 1';
  const contact = channel === 'push' ? hasApp : channel === 'email' ? "c.email IS NOT NULL AND c.email != ''" : '1 = 1';
  const needConsent = channel !== 'push' || marketingOnly;
  const r = await env.DB.prepare(
    `SELECT count(*) AS total,
       sum(CASE WHEN c.blocked_at IS NOT NULL THEN 1 ELSE 0 END) AS blocked,
       sum(CASE WHEN c.blocked_at IS NULL AND NOT (${contact}) THEN 1 ELSE 0 END) AS no_contact,
       sum(CASE WHEN c.blocked_at IS NULL AND (${contact}) AND ${needConsent ? `NOT (${consent})` : '0'} THEN 1 ELSE 0 END) AS no_consent,
       sum(CASE WHEN ${channelSql(channel, marketingOnly)} THEN 1 ELSE 0 END) AS recipients
     FROM clients c WHERE ${sql}`,
  )
    .bind(...args)
    .first<{ total: number; blocked: number; no_contact: number; no_consent: number; recipients: number }>();
  const total = r?.total ?? 0;
  const recipients = r?.recipients ?? 0;
  return {
    total,
    recipients,
    omitted: total - recipients,
    noContact: r?.no_contact ?? 0,
    noConsent: r?.no_consent ?? 0,
    blocked: r?.blocked ?? 0,
  };
}

/** Prenumele pentru „{nume}” din text. */
export const firstName = (name: string | null | undefined) => (name ?? '').trim().split(/\s+/)[0] ?? '';
export const personalize = (s: string, name: string | null | undefined) => s.replace(/\{nume\}/gi, firstName(name) || '').replace(/\s+([,!?.])/g, '$1').replace(/ {2,}/g, ' ');
