import { ApiError } from '@/api/client';
import { hasKey, tr } from '@/i18n';

// Mesajele pentru codurile de eroare de la server sunt în src/i18n.tsx (cheile „err.<cod>”), în limba aleasă în aplicație.
// Când serverul trimite și amănunte (câte încercări mai are omul, peste câte minute / secunde poate încerca), le adăugăm
// automat la mesaj. Un cod fără mesaj tradus se arată cu codul lui, ca salonul să știe exact ce s-a întâmplat.

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null);

/** Propozițiile în plus din amănuntele erorii (ex. „Mai ai 3 încercări.”, „Poți încerca din nou peste 12 minute.”). */
function details(data: Record<string, unknown>): string {
  const out: string[] = [];
  const left = num(data.attemptsLeft);
  if (left) out.push(left === 1 ? tr('err.more.attemptsLeft1') : tr('err.more.attemptsLeft', { n: left }));
  const min = num(data.minutes);
  if (min) out.push(min === 1 ? tr('err.more.minutes1') : tr('err.more.minutes', { n: min }));
  const sec = num(data.seconds);
  if (sec) out.push(tr('err.more.seconds', { n: sec }));
  return out.join(' ');
}

/** Mesaj pe înțelesul clientului pentru o eroare de la server, în limba aplicației. */
export function errorMessage(e: unknown, fallback?: string): string {
  if (!(e instanceof ApiError)) return fallback ?? tr('err.generic');
  const k = `err.${e.code}`;
  if (!hasKey(k)) return fallback ?? (e.code === 'server_error' ? tr('err.generic') : tr('err.unknown', { code: e.code }));
  return [tr(k), details(e.data)].filter(Boolean).join(' ');
}
