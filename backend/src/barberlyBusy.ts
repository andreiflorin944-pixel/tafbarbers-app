import type { Env } from './env';
import { getSetting, setSetting } from './db';

// Orele pe care Barberly le-a refuzat unui client (aplicație, site) ca „ocupate”, deși la noi erau libere.
// Poate fi un client de acolo încă necopiat la noi, sau o pauză / un timp blocat pus direct în Barberly (pe acestea
// Barberly nu ni le trimite). Câteva ore nu le mai arătăm clienților ca libere, ca să nu încerce iar și iar aceeași oră
// și să primească de fiecare dată „ora a fost luată”. După aceea se încearcă din nou (poate s-a eliberat în Barberly).

const KEY = 'barberly_busy_hints';
/** Cât timp rămâne ascunsă o oră refuzată de Barberly. */
export const HINT_MS = 3 * 60 * 60_000;

export type BusyHint = { barberId: string; s: number; e: number; at: number; clientId?: string | null };

async function load(env: Env): Promise<BusyHint[]> {
  const v = await getSetting<{ items: BusyHint[] }>(env, KEY, { items: [] }).catch(() => ({ items: [] as BusyHint[] }));
  return Array.isArray(v.items) ? v.items : [];
}

/** Ore refuzate de Barberly, încă valabile (nu mai vechi de HINT_MS și încă neterminate), pentru acești frizeri. */
export async function busyHints(env: Env, barberIds: string[], now = Date.now()): Promise<BusyHint[]> {
  const all = await load(env);
  return all.filter((h) => barberIds.includes(h.barberId) && now - h.at < HINT_MS && h.e > now);
}

/**
 * Ține minte ora refuzată. Întoarce true dacă e prima oară (în ultimele ore) când clientul acesta e refuzat în ziua
 * asta la frizerul acesta: atunci echipa primește un anunț, nu la fiecare încercare.
 */
export async function rememberBusy(env: Env, h: Omit<BusyHint, 'at'>, now = Date.now()): Promise<boolean> {
  const all = (await load(env)).filter((x) => now - x.at < HINT_MS && x.e > now);
  const sameDay = (a: number, b: number) => Math.abs(a - b) < 24 * 60 * 60_000;
  const first = !all.some((x) => x.barberId === h.barberId && (x.clientId ?? null) === (h.clientId ?? null) && sameDay(x.s, h.s));
  all.push({ ...h, at: now });
  await setSetting(env, KEY, { items: all.slice(-200) });
  return first;
}
