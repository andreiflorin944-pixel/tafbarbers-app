import { LANGS } from './contentI18n';
import { getSetting, setSetting } from './db';
import { HttpError, type Env } from './env';
import { localDay } from './time';
import { autoTranslate, pick3, type Texts3 } from './translate';

// Decorul de sărbători din aplicație (panou → Aspect aplicație → Decor de Crăciun):
// căciulă de Moș Crăciun pe logo, ninsoare ușoară pe Acasă și un mesaj sub salut.
// Apare singur între datele alese și dispare singur după.
export type HolidayDecor = {
  enabled: boolean;
  startsAt: string; // YYYY-MM-DD, gol = de acum
  endsAt: string; // YYYY-MM-DD, gol = până îl oprești
  hat: boolean;
  snow: boolean;
  message: Texts3; // gol = fără mesaj
};

export const DEFAULT_DECOR: HolidayDecor = {
  enabled: false,
  startsAt: '',
  endsAt: '',
  hat: true,
  snow: true,
  message: { ro: 'Sărbători fericite de la echipa TAF!', en: 'Happy holidays from the TAF team!', fr: 'Joyeuses fêtes de la part de l’équipe TAF !', ar: 'أعياد سعيدة من فريق TAF!' },
};

export async function getHolidayDecor(env: Env): Promise<HolidayDecor> {
  const s = await getSetting<Partial<HolidayDecor>>(env, 'holiday_decor', {});
  return { ...DEFAULT_DECOR, ...s, message: { ...DEFAULT_DECOR.message, ...s.message } };
}

export async function saveHolidayDecor(env: Env, v: Partial<HolidayDecor>): Promise<HolidayDecor> {
  const cur = await getHolidayDecor(env);
  const day = (x: unknown, d: string) => {
    if (x === undefined) return d;
    const s = String(x ?? '').trim();
    if (s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new HttpError(400, 'invalid_date');
    return s;
  };
  const bool = (x: unknown, d: boolean) => (typeof x === 'boolean' ? x : d);
  const next: HolidayDecor = {
    enabled: bool(v.enabled, cur.enabled),
    startsAt: day(v.startsAt, cur.startsAt),
    endsAt: day(v.endsAt, cur.endsAt),
    hat: bool(v.hat, cur.hat),
    snow: bool(v.snow, cur.snow),
    message: cur.message,
  };
  if (next.startsAt && next.endsAt && next.endsAt < next.startsAt) throw new HttpError(400, 'invalid_dates');
  if (v.message && typeof v.message === 'object') {
    const out = { ...cur.message };
    for (const l of LANGS) if (typeof v.message[l] === 'string') out[l] = v.message[l]!.trim().slice(0, 80);
    // Textul se scrie în română; celelalte limbi se traduc singure (ca la mesajul de bun venit).
    next.message = out.ro ? await autoTranslate(env, cur.message, out) : { ro: '', en: '', fr: '', ar: '' };
  }
  await setSetting(env, 'holiday_decor', next);
  return next;
}

/** Ce primește aplicația: null când decorul e oprit sau în afara perioadei. */
export async function publicHolidayDecor(env: Env, lang: string | undefined, now = new Date()) {
  const d = await getHolidayDecor(env);
  if (!d.enabled) return null;
  const today = localDay(env.TIMEZONE || 'Europe/Bucharest', now);
  if ((d.startsAt && today < d.startsAt) || (d.endsAt && today > d.endsAt)) return null;
  if (!d.hat && !d.snow && !d.message.ro) return null;
  return { hat: d.hat, snow: d.snow, message: pick3(d.message, lang || 'ro') || null };
}
