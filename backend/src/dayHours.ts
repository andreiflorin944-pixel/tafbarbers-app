import type { Env } from './env';
import { HttpError } from './env';
import { weekdayOf } from './time';

// Programul pe o zi anume (panou → Pauze, ore speciale și concedii → „Program pe zile”): înlocuiește programul
// săptămânal al frizerului doar în ziua aceea. O zi fără rând = programul obișnuit; rând cu '' = zi liberă.
// Tot ce întreabă „când lucrează frizerul X în ziua Y” trece pe aici (orele libere, aplicația, site-ul, calendarul).

export type Interval = { start: number; end: number }; // minute de la miezul nopții, ora salonului
export type DayHours = { day: string; hours: Interval[] };

export const parseIntervals = (s: string): Interval[] =>
  s
    .split(',')
    .filter(Boolean)
    .map((p) => {
      const [a, b] = p.split('-').map(Number);
      return { start: a, end: b };
    })
    .filter((x) => x.end > x.start);

/** Intervalele trimise din panou, verificate, sortate și fără suprapuneri. */
export function cleanIntervals(list: unknown): Interval[] {
  if (!Array.isArray(list)) throw new HttpError(400, 'invalid_hours');
  const out = list.map((x) => ({ start: Math.round(Number(x?.start)), end: Math.round(Number(x?.end)) })).sort((a, b) => a.start - b.start);
  if (out.length > 6) throw new HttpError(400, 'invalid_hours');
  out.forEach((h, i) => {
    if (!(h.start >= 0 && h.end <= 1440 && h.end > h.start)) throw new HttpError(400, 'invalid_hours');
    if (i && out[i - 1].end > h.start) throw new HttpError(400, 'hours_overlap');
  });
  return out;
}
export const formatIntervals = (l: Interval[]) => l.map((h) => `${h.start}-${h.end}`).join(',');

/** Zilele cu program special în [from, to], pe frizeri. */
export async function dayOverrides(env: Env, from: string, to: string, barberIds?: string[] | null): Promise<Map<string, DayHours[]>> {
  const only = barberIds?.length ? `AND barber_id IN (${barberIds.map(() => '?').join(',')})` : '';
  const r = await env.DB.prepare(`SELECT barber_id, day, intervals FROM day_hours WHERE day BETWEEN ? AND ? ${only} ORDER BY day`)
    .bind(from, to, ...(barberIds?.length ? barberIds : []))
    .all<{ barber_id: string; day: string; intervals: string }>();
  const m = new Map<string, DayHours[]>();
  for (const x of r.results) {
    if (!m.has(x.barber_id)) m.set(x.barber_id, []);
    m.get(x.barber_id)!.push({ day: x.day, hours: parseIntervals(x.intervals) });
  }
  return m;
}

/**
 * Programul fiecărui frizer în ziua dată: cel special, dacă există, altfel cel săptămânal.
 * Întoarce rânduri ca `working_hours` (barber_id, start_min, end_min).
 */
export async function hoursOnDay(env: Env, day: string, barberIds: string[]) {
  if (!barberIds.length) return [] as Array<{ barber_id: string; start_min: number; end_min: number }>;
  const ph = barberIds.map(() => '?').join(',');
  const [weekly, special] = await Promise.all([
    env.DB.prepare(`SELECT barber_id, start_min, end_min FROM working_hours WHERE weekday = ? AND barber_id IN (${ph}) ORDER BY start_min`)
      .bind(weekdayOf(day), ...barberIds)
      .all<{ barber_id: string; start_min: number; end_min: number }>(),
    env.DB.prepare(`SELECT barber_id, intervals FROM day_hours WHERE day = ? AND barber_id IN (${ph})`)
      .bind(day, ...barberIds)
      .all<{ barber_id: string; intervals: string }>(),
  ]);
  const own = new Map(special.results.map((s) => [s.barber_id, parseIntervals(s.intervals)]));
  return [
    ...weekly.results.filter((h) => !own.has(h.barber_id)),
    ...[...own].flatMap(([barber_id, l]) => l.map((h) => ({ barber_id, start_min: h.start, end_min: h.end }))),
  ];
}

/**
 * Zilele (de azi până la `to`) în care salonul e închis după programul săptămânal, dar lucrează cineva cu program special.
 * Aplicația le arată ca zile deschise (altfel duminica apare gri și nu se poate alege).
 */
export async function extraOpenDays(env: Env, from: string, to: string): Promise<string[]> {
  const [weekly, special] = await Promise.all([
    env.DB.prepare('SELECT DISTINCT h.weekday FROM working_hours h JOIN barbers b ON b.id = h.barber_id WHERE b.active = 1').all<{ weekday: number }>(),
    env.DB.prepare(
      `SELECT DISTINCT d.day FROM day_hours d JOIN barbers b ON b.id = d.barber_id WHERE b.active = 1 AND d.intervals != '' AND d.day BETWEEN ? AND ? ORDER BY d.day`,
    )
      .bind(from, to)
      .all<{ day: string }>(),
  ]);
  const open = new Set(weekly.results.map((w) => w.weekday));
  return special.results.map((s) => s.day).filter((d) => !open.has(weekdayOf(d)));
}
