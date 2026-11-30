// Pachetul de sezon ca serviciu (ex. „Experiența TAF”, Panou → Servicii → „Doar cu voucherul pachetului”).
// Îl văd și se pot programa la el doar clienții care au un voucher de pachet: cumpărat de ei sau primit cadou pe numărul lor.
// Programările se fac doar între ziua din campanie (ex. 4 ianuarie) și ultima zi de valabilitate a voucherului.
// La programare, voucherul se leagă de ea (un voucher = o programare); dacă programarea se anulează, voucherul se eliberează.
import type { Env } from './env';
import { getSeasonCampaign } from './seasonCampaign';
import { iso, localDay } from './time';

export type PackageVoucher = { id: string; code: string; validFrom: string | null; expiresAt: string | null };

/** Primul voucher de pachet nefolosit al clientului (al lui sau primit cadou), care nu e deja legat de o programare activă. */
export async function packageVoucherFor(env: Env, clientId: string | null | undefined, exceptBookingId?: string): Promise<PackageVoucher | null> {
  if (!clientId) return null;
  const me = await env.DB.prepare('SELECT phone, phone_unverified FROM clients WHERE id = ?').bind(clientId).first<{ phone: string | null; phone_unverified: number | null }>();
  // Cardurile primite pe număr se văd doar cu numărul dovedit prin SMS (ca la lista cardurilor cadou).
  const phone = me && !me.phone_unverified ? (me.phone ?? '') : '';
  const g = await env.DB.prepare(
    `SELECT g.id, g.code, g.valid_from, g.expires_at FROM gift_cards g
     WHERE g.package_name IS NOT NULL AND g.status = 'active' AND g.balance_bani > 0 AND (g.expires_at IS NULL OR g.expires_at > ?)
       AND (g.recipient_phone = ? OR g.buyer_client_id = ?)
       AND (g.booking_id IS NULL OR g.booking_id = ? OR NOT EXISTS (SELECT 1 FROM bookings b WHERE b.id = g.booking_id AND b.status NOT IN ('cancelled','no_show')))
     ORDER BY CASE WHEN g.recipient_phone = ? THEN 0 ELSE 1 END, g.expires_at LIMIT 1`,
  )
    .bind(iso(new Date()), phone || '-', clientId, exceptBookingId ?? '-', phone || '-')
    .first<{ id: string; code: string; valid_from: string | null; expires_at: string | null }>();
  return g ? { id: g.id, code: g.code, validFrom: g.valid_from, expiresAt: g.expires_at } : null;
}

/** Zilele în care clientul se poate programa cu pachetul: de la max(azi, ziua din campanie, valabil de la) până la expirarea voucherului. */
export async function packageWindow(env: Env, v: PackageVoucher) {
  const tz = env.TIMEZONE || 'Europe/Bucharest';
  const s = await getSeasonCampaign(env);
  const today = localDay(tz, new Date());
  const from = [today, s.bookFrom, v.validFrom ?? ''].filter(Boolean).sort().at(-1)!;
  const until = v.expiresAt ? localDay(tz, new Date(v.expiresAt)) : null;
  return { from, until, code: v.code, voucherId: v.id };
}

/** Pentru un client: fereastra de programare cu pachetul, sau null dacă nu are voucher. */
export async function packageWindowFor(env: Env, clientId: string | null | undefined) {
  const v = await packageVoucherFor(env, clientId);
  return v ? packageWindow(env, v) : null;
}
