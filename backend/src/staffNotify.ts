import type { getBooking } from './bookings';
import type { Env } from './env';
import { sendPush } from './notify';
import { formatLocal, localDay } from './time';

// Anunțurile pe telefon pentru echipă (aplicația echipei): programare nouă, cerere nouă, anulare, mutare, clientul întârzie.
// Le primesc frizerul programării, proprietarul și administratorul locației, fiecare dacă nu le-a oprit.
// Cine a făcut el însuși schimbarea nu primește anunțul. Mesajele scrise de client ajung și la cine a oprit anunțurile.

type Booking = NonNullable<Awaited<ReturnType<typeof getBooking>>>;
export type StaffEvent = 'new' | 'request' | 'cancelled' | 'moved' | 'late' | 'extra' | 'barberly_busy';

const TITLES: Record<StaffEvent, string> = {
  new: 'Programare nouă',
  request: 'Cerere nouă de programare',
  cancelled: 'Programare anulată',
  moved: 'Programare mutată',
  late: 'Mesaj de la client',
  extra: 'Serviciu adăugat',
  barberly_busy: '⚠️ Client refuzat: ora e ocupată în Barberly',
};

/** Nu aruncă niciodată: programarea s-a făcut deja, anunțul e doar în plus. */
export async function notifyStaff(
  env: Env,
  b: Booking,
  ev: StaffEvent,
  actorAdminId: string | null,
  opts: { fromStart?: string; fromBarberId?: string; lateMin?: number | null; lateNote?: string | null; extraName?: string; moving?: boolean } = {},
): Promise<void> {
  try {
    const barbers = [b.barberId, opts.fromBarberId ?? b.barberId];
    const rows = await env.DB.prepare(
      `SELECT p.token FROM staff_push_tokens p JOIN admins a ON a.id = p.admin_id
       WHERE (a.notify_bookings = 1 OR ? IN ('late', 'barberly_busy')) AND a.id != ?
         AND (a.barber_id IN (?, ?) OR a.role = 'org_admin' OR (a.role = 'location_admin' AND (a.location_id IS NULL OR a.location_id = ?)))`,
    )
      .bind(ev, actorAdminId ?? '', barbers[0], barbers[1], b.locationId ?? '')
      .all<{ token: string }>();
    const tokens = [...new Set(rows.results.map((r) => r.token))];
    if (!tokens.length) return;
    const tz = env.TIMEZONE || 'Europe/Bucharest';
    const when = formatLocal(tz, b.start, 'ro');
    const svc = [b.serviceName ?? '', ...(b.extras ?? []).map((e) => e.name)].filter(Boolean).join(' + ');
    const parts = [b.clientName?.trim() || 'Client', ev === 'extra' && opts.extraName ? `+ ${opts.extraName} (${svc})` : svc, `cu ${b.barberName ?? ''}`.trim(), when];
    if (ev === 'moved' && opts.fromStart && opts.fromStart !== b.start) parts.push(`(era ${formatLocal(tz, opts.fromStart, 'ro')})`);
    let body = parts.filter((p) => p && p !== 'cu').join(' · ');
    // Comentariul lăsat de client la programare (ex. „vin cu fiul meu”) apare și în anunț, pe rândul de jos.
    const clientNote = (ev === 'new' || ev === 'request') && b.source !== 'admin' ? (b.note ?? '').replace(/\s+/g, ' ').trim() : '';
    if (clientNote) body += `\n💬 ${clientNote.slice(0, 160)}`;
    let title = TITLES[ev];
    if (ev === 'late') {
      // Mesajul clientului e primul lucru din notificare, ca un SMS: „Întârzii 10 min · Sunt în trafic”.
      title = `💬 ${b.clientName?.trim() || 'Client'}`;
      const said = [opts.lateMin ? `Întârzii ${opts.lateMin} min` : '', opts.lateNote ?? ''].filter(Boolean).join(' · ');
      body = `${said}\n${[b.serviceName ?? '', when].filter(Boolean).join(' · ')}`;
    }
    if (ev === 'barberly_busy') {
      // Programarea NU s-a făcut: ora era liberă la noi, dar în Barberly ocupată (de obicei o pauză sau un timp blocat pus acolo).
      body = `${b.clientName?.trim() || 'Client'} a vrut ${opts.moving ? 'să mute programarea la' : ''} ${[svc, `cu ${b.barberName ?? ''}`, when].filter(Boolean).join(' · ')}`
        .replace(/\s+/g, ' ')
        .trim();
      body += '\nLa noi ora e liberă, dar Barberly o refuză. Verifică în Barberly ce ocupă ora (pauză, timp blocat).';
    }
    // Fără bookingId în jurnal: istoricul programării arată doar mesajele către client.
    await sendPush(env, { kind: `staff_${ev}` }, tokens, title, body, {
      staff: '1',
      // Programarea refuzată de Barberly nu există (s-a șters): anunțul deschide doar ziua în calendar.
      ...(ev !== 'barberly_busy' || opts.moving ? { bookingId: b.id } : {}),
      day: localDay(tz, new Date(b.start)),
    });
  } catch (e) {
    console.error('notifyStaff', ev, b.id, e);
  }
}
