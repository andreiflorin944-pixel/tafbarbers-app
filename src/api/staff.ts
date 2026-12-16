import type { AlbumPhoto, Bonus, Identity, IdentityPhoto, Plan, Service, Subscription, BookingExtra } from '@/data/types';
import Constants from 'expo-constants';
import { tr, type Key } from '@/i18n';
import { ApiError } from './client';
import { withLang } from './http';

// Partea de echipă a aplicației (proprietar și frizeri) vorbește cu /v1/admin, cu contul din panou.
/** Pozele urcate din panou au adrese relative la server (/v1/media/...). */
export const mediaUrl = (u: string | null | undefined): string | null => (!u ? null : u.startsWith('/') ? `${apiUrl}${u}` : u);

// În dezvoltare (Expo Go pe telefon), fără adresă setată, folosim serverul local de pe același laptop ca Expo,
// pe portul 8787. Așa aplicația merge și când laptopul primește altă adresă în Wi-Fi.
const devHost = __DEV__ ? (Constants.expoConfig?.hostUri ?? '').split(':')[0] : '';
export const apiUrl: string = (
  process.env.EXPO_PUBLIC_API_URL ||
  (Constants.expoConfig?.extra?.apiUrl as string | undefined) ||
  (devHost ? `http://${devHost}:8787` : '') ||
  // În aplicația din magazine nu pornim niciodată cu datele de test, chiar dacă adresa lipsește la construire.
  (__DEV__ ? '' : 'https://app.tafbarbers.ro')
).replace(/\/+$/, '');

export type Perm = 'bookings_all' | 'bookings_create' | 'bookings_manage' | 'clients' | 'contacts' | 'timeoff' | 'stats' | 'reports' | 'shop';
export type StaffRole = 'org_admin' | 'location_admin' | 'barber';
export const ROLE_LABELS: Record<StaffRole, Key> = { org_admin: 'role.orgAdmin', location_admin: 'role.locationAdmin', barber: 'role.barber' };
// `onlinePayments`: plata cu cardul din aplicație e pornită pe server (altfel „Cere plata în aplicație” nu se poate folosi).
export type StaffMe = { id: string; email: string; name: string; barberId: string | null; barberPhotoUrl?: string | null; role?: StaffRole; owner: boolean; permissions: Record<Perm, boolean>; onlinePayments?: boolean; notifyBookings?: boolean; notifyTasks?: boolean };
export type StaffRepeatItem = { start: string; end: string; ok: boolean; reason?: 'past' | 'busy' | 'time_off' | 'block' | 'closed'; detail?: string; id?: string };
export type StaffRepeat = { dryRun: boolean; weeks: number; items: StaffRepeatItem[]; created: number; skipped: number };
export type StaffBooking = {
  id: string;
  clientId: string;
  barberId: string;
  serviceId: string;
  /** Servicii adăugate la aceeași programare (timpul și prețul lor sunt incluse în end și price). */
  extras?: BookingExtra[];
  start: string;
  end: string;
  price: number;
  status: 'requested' | 'confirmed' | 'cancelled' | 'completed' | 'no_show'; // requested = cerere care așteaptă răspuns
  /** Face parte dintr-o serie de programări repetate (în fiecare săptămână / la 2 săptămâni). */
  seriesId?: string | null;
  source: string;
  note: string;
  clientName: string;
  clientPhone?: string; // lipsește fără dreptul „contacts”
  /** „Client fără programare” (walk-in): fără cont și fără fișă. */
  walkIn?: boolean;
  serviceName: string;
  barberName: string;
  // Confirmarea frizerului la finalizare: suma plătită sau pe abonament.
  payment?: 'paid' | 'subscription' | null;
  paidAmount?: number | null;
  onlinePaid?: number | null;
  onlineRefunded?: boolean;
  onlineCredited?: boolean; // anulată: plata a rămas sold în contul clientului
  payMethod?: string | null; // cash | card | transfer | online | app (= plata cerută în aplicație, încă neplătită)
  payRequest?: number | null; // suma cerută în aplicație
  payDue?: number | null; // cât mai are clientul de plătit din aplicație
  tip?: number | null;
  bonusId?: string | null;
  clientBirthday?: boolean; // programarea cade de ziua clientului
  // Cererile de programare: cum s-au încheiat (refuzată / expirată) și motivul refuzului, ca în panou.
  requestOutcome?: 'accepted' | 'refused' | 'expired' | null;
  refuseReason?: string | null;
  // „Întârzii”: clientul a anunțat din aplicație cu câte minute întârzie (și o notiță).
  lateMin?: number | null;
  lateNote?: string | null;
  lateAt?: string | null;
};
/** Istoricul unei programări: jurnalul, plățile și mesajele trimise clientului, plus linkul programării pentru client. */
export type StaffActivity = {
  link: string;
  log: Array<{ at: string; kind: string; by: string | null; detail?: Record<string, unknown> }>;
  payments: Array<{ at: string; kind: 'salon' | 'subscription' | 'request' | 'online' | 'refund'; amount: number | null; method?: string | null; tip?: number | null; gift?: number | null; status?: string; note?: string }>;
  messages: Array<{ at: string; kind: string; channel: string; status: string; error: string | null }>;
};
/** Pe ce canale a plecat cererea de plată. */
export type PaySent = { sms: boolean; push: boolean; email: boolean; off?: boolean };
export type StaffCheckout = { booking: StaffBooking; subscription: Subscription | null; bonuses: Bonus[] };

async function call<T>(method: string, path: string, token: string | null, body?: unknown): Promise<T> {
  if (!apiUrl) throw new ApiError('no_server', 0);
  let res: Response;
  try {
    // Limba aplicației pleacă la fiecare cerere: rapoartele și numele serviciilor vin traduse.
    res = await fetch(`${apiUrl}/v1${withLang(path)}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('network', 0);
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(json?.error ?? 'server_error', res.status, json ?? {});
  return json as T;
}

/** Sarcină, script de filmat sau notiță dată de admin. barberId null = pentru toată echipa. */
export type StaffNote = {
  id: string;
  kind: 'task' | 'script' | 'note';
  title: string;
  body: string;
  barberId: string | null;
  barberName: string | null;
  dueDay: string | null;
  doneAt: string | null;
  doneByName: string | null;
  authorName: string | null;
  createdAt: string;
};

export const staffApi = {
  login: (email: string, password: string) => call<{ token: string }>('POST', '/admin/login', null, { email, password }),
  logout: (t: string) => call('POST', '/admin/logout', t).catch(() => undefined),
  /** „Am uitat parola”: codul pleacă pe e-mailul contului din echipă (răspunsul e același și fără cont). */
  forgotPassword: (email: string, captcha?: string) => call<{ ok: true; devCode?: string }>('POST', '/admin/password/forgot', null, { email, captcha }),
  /** Codul + parola nouă: contul iese de pe celelalte dispozitive și intră direct aici. */
  resetPassword: (email: string, code: string, password: string) => call<{ token: string }>('POST', '/admin/password/reset', null, { email, code, password }),
  me: (t: string) => call<StaffMe>('GET', '/admin/me', t),
  /** Telefonul ăsta primește anunțurile despre programări (nouă, anulată, mutată). */
  registerPush: (t: string, token: string, platform: string) => call('POST', '/admin/me/push', t, { token, platform }),
  unregisterPush: (t: string, token: string) => call('DELETE', '/admin/me/push', t, { token }),
  setNotifyBookings: (t: string, on: boolean) => call<{ ok: true; notifyBookings: boolean }>('PATCH', '/admin/me/notify', t, { bookings: on }),
  setNotifyTasks: (t: string, on: boolean) => call<{ ok: true; notifyTasks: boolean }>('PATCH', '/admin/me/notify', t, { tasks: on }),
  /** Catalogul pentru echipă: toate serviciile active, inclusiv cele „doar membri”. */
  services: (t: string) => call<Service[]>('GET', '/services', t),
  logoutOthers: (t: string) => call<{ loggedOut: number }>('POST', '/admin/me/logout-others', t),
  bookings: (t: string, from: string, to: string) => call<StaffBooking[]>('GET', `/admin/bookings?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, t),
  setStatus: (t: string, id: string, status: string) => call<StaffBooking>('PATCH', `/admin/bookings/${id}`, t, { status }),
  /** Notița internă a programării (o vede doar echipa), aceeași ca în panou. */
  saveNote: (t: string, id: string, note: string) => call<StaffBooking>('PATCH', `/admin/bookings/${id}`, t, { note }),
  /**
   * Modifică programarea, ca „Salvează modificările” din panou: altă oră (`start`), alt frizer, alt serviciu, alt preț (cu reducere).
   * `force` = altă oră decât cele libere; `notify` = clientul primește mesaj cu noua oră.
   */
  editBooking: (
    t: string,
    id: string,
    body: { start?: string; barberId?: string; serviceId?: string; price?: number; discount?: string | null; force?: boolean; notify?: boolean; note?: string },
  ) => call<StaffBooking>('PATCH', `/admin/bookings/${encodeURIComponent(id)}`, t, body),
  /** Orele libere pentru mutare: ora de acum a programării (`exclude`) contează ca liberă. */
  freeSlots: (t: string, serviceId: string, barberId: string, day: string, exclude: string, extra: string[] = []) =>
    call<Array<{ start: string; end: string; barberId: string; membersOnly?: boolean }>>(
      'GET',
      `/availability?serviceId=${encodeURIComponent(serviceId)}&barberId=${encodeURIComponent(barberId)}&day=${day}&exclude=${encodeURIComponent(exclude)}${extra.length ? `&extra=${extra.map(encodeURIComponent).join(',')}` : ''}`,
      t,
    ),
  /** Istoricul programării (jurnal, plăți, mesaje) și linkul ei pentru client, ca în panou. */
  addExtra: (t: string, id: string, serviceId: string, force = false) =>
    call<StaffBooking>('POST', `/admin/bookings/${encodeURIComponent(id)}/extras`, t, { serviceId, force }),
  removeExtra: (t: string, id: string, extraId: string) => call<StaffBooking>('DELETE', `/admin/bookings/${encodeURIComponent(id)}/extras/${encodeURIComponent(extraId)}`, t),
  /** Repetă programarea (aceeași zi și oră) în fiecare săptămână sau la 2; `dryRun` = doar arată datele libere și pe cele sărite. */
  repeat: (t: string, id: string, body: { everyWeeks: number; count: number; dryRun?: boolean }) =>
    call<StaffRepeat>('POST', `/admin/bookings/${encodeURIComponent(id)}/repeat`, t, body),
  cancelSeries: (t: string, id: string) => call<{ cancelled: number; booking: StaffBooking }>('POST', `/admin/bookings/${encodeURIComponent(id)}/cancel-series`, t, {}),
  activity: (t: string, id: string) => call<StaffActivity>('GET', `/admin/bookings/${encodeURIComponent(id)}/activity`, t),
  /** Anulează confirmarea plății (doar proprietarul): programarea revine la confirmată. */
  undoComplete: (t: string, id: string) => call<StaffBooking>('DELETE', `/admin/bookings/${encodeURIComponent(id)}/complete`, t),
  /** Cererea de recenzie Google după o tunsoare încheiată (o singură dată pe programare). */
  reviewRequest: (t: string, id: string) => call<{ ok: true; sms: boolean; push: boolean; email: boolean }>('POST', `/admin/bookings/${encodeURIComponent(id)}/review-request`, t),
  // Cererile de programare (când programările din aplicație cer aprobare).
  requests: (t: string) => call<{ count: number; items: StaffBooking[] }>('GET', '/admin/bookings/requests', t),
  acceptRequest: (t: string, id: string, payRequest = false) =>
    call<StaffBooking>('POST', `/admin/bookings/${encodeURIComponent(id)}/accept`, t, payRequest ? { payRequest: true } : undefined),
  // Cererea de plată în aplicație: clientul primește mesajul și plătește din aplicație (Stripe).
  payRequest: (t: string, id: string, amount?: number) =>
    call<StaffBooking & { sent?: PaySent }>('POST', `/admin/bookings/${encodeURIComponent(id)}/pay-request`, t, amount === undefined ? {} : { amount }),
  cancelPayRequest: (t: string, id: string, payMethod: 'cash' | 'card') =>
    call<StaffBooking>('DELETE', `/admin/bookings/${encodeURIComponent(id)}/pay-request`, t, { payMethod }),
  refuseRequest: (t: string, id: string, reason: string) => call<StaffBooking>('POST', `/admin/bookings/${encodeURIComponent(id)}/refuse`, t, { reason }),
  // Clientul se dă după telefon (+ nume, pentru client nou) sau, ales din bază, după `clientId`.
  create: (t: string, body: { phone?: string; name?: string; clientId?: string; walkIn?: boolean; serviceId: string; barberId: string; start: string; notify: boolean }) =>
    call<StaffBooking>('POST', '/admin/bookings', t, body),
  timeOff: (t: string, body: { fromDay: string; toDay: string; reason: string; barberId?: string | null }) => call<{ id: number; conflicts?: number }>('POST', '/admin/time-off', t, body),
  listTimeOff: (t: string, from: string) => call<StaffTimeOff[]>('GET', `/admin/time-off?from=${encodeURIComponent(from)}`, t),
  deleteTimeOff: (t: string, id: number) => call('DELETE', `/admin/time-off/${id}`, t),
  // Blocuri în program: pauză de masă, liber, educațional, altceva, doar membri TAF Club.
  listBlocks: (t: string) => call<StaffBlock[]>('GET', '/admin/blocks', t),
  blockOccurrences: (t: string, from: string, to: string) =>
    call<Array<{ blockId: string; barberId: string | null; kind: BlockKind; label: string; customLabel?: string; repeat: boolean; day: string; start: string; end: string }>>('GET', `/admin/blocks/occurrences?from=${from}&to=${to}`, t),
  addBlock: (t: string, body: StaffBlockInput) => call<{ block: StaffBlock; conflicts: number }>('POST', '/admin/blocks', t, body),
  deleteBlock: (t: string, id: string) => call('DELETE', `/admin/blocks/${encodeURIComponent(id)}`, t),
  /** Șterge doar o zi dintr-un bloc care se repetă și/sau doar la un frizer (ca în panou). */
  removeBlockPart: (t: string, id: string, body: { day?: string | null; barberId?: string | null }) =>
    call<{ ok: true }>('POST', `/admin/blocks/${encodeURIComponent(id)}/remove`, t, body),
  barbers: (t: string) => call<StaffBarber[]>('GET', '/admin/barbers', t),
  clients: (t: string, q: string) => call<StaffClient[]>('GET', `/admin/clients?q=${encodeURIComponent(q)}`, t),
  /** Client nou din „Programare nouă” (butonul „+”). Nu i se trimite niciun mesaj. */
  addClient: (t: string, body: { name: string; phone: string }) => call<{ id: string }>('POST', '/admin/clients', t, body),
  client: (t: string, id: string) => call<StaffClient>('GET', `/admin/clients/${encodeURIComponent(id)}`, t),
  saveClient: (t: string, id: string, body: { name?: string; notes?: string }) => call<StaffClient>('PATCH', `/admin/clients/${encodeURIComponent(id)}`, t, body),
  /** Poză despre client, vizibilă doar echipei. `uri` = poza locală deja micșorată. */
  addClientPhoto: async (t: string, id: string, uri: string): Promise<IdentityPhoto> => {
    if (!apiUrl) throw new ApiError('no_server', 0);
    let res: Response;
    try {
      const blob = await (await fetch(uri)).blob();
      res = await fetch(`${apiUrl}/v1/admin/clients/${encodeURIComponent(id)}/photos`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${t}` }, body: blob });
    } catch {
      throw new ApiError('network', 0);
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(json?.error ?? 'server_error', res.status, json ?? {});
    return json as IdentityPhoto;
  },
  /** Urcă o poză înainte/după; întoarce id-ul ei, apoi `saveBeforeAfter` leagă perechea de client. */
  /** Poza de profil a frizerului legat de cont (o poză deja decupată pătrat). */
  setMyPhoto: async (t: string, uri: string): Promise<{ photoUrl: string }> => {
    if (!apiUrl) throw new ApiError('no_server', 0);
    let res: Response;
    try {
      const blob = await (await fetch(uri)).blob();
      res = await fetch(`${apiUrl}/v1/admin/me/photo`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${t}` }, body: blob });
    } catch {
      throw new ApiError('network', 0);
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(json?.error ?? 'server_error', res.status, json ?? {});
    return json as { photoUrl: string };
  },
  removeMyPhoto: (t: string) => call<{ ok: true }>('DELETE', '/admin/me/photo', t),
  /** Albumul cu lucrări al frizerului legat de cont (cele mai noi întâi). */
  myAlbum: (t: string) => call<AlbumPhoto[]>('GET', '/admin/me/album', t),
  /** Adaugă în album o poză (deja micșorată); serverul verifică: max 1,5 MB, doar poză. */
  addAlbumPhoto: async (t: string, uri: string): Promise<AlbumPhoto> => {
    if (!apiUrl) throw new ApiError('no_server', 0);
    let res: Response;
    try {
      const blob = await (await fetch(uri)).blob();
      res = await fetch(`${apiUrl}/v1/admin/me/album`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${t}` }, body: blob });
    } catch {
      throw new ApiError('network', 0);
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(json?.error ?? 'server_error', res.status, json ?? {});
    return json as AlbumPhoto;
  },
  /** Patronul: adaugă o poză în albumul oricărui frizer. */
  addBarberAlbumPhoto: async (t: string, barberId: string, uri: string): Promise<AlbumPhoto> => {
    if (!apiUrl) throw new ApiError('no_server', 0);
    let res: Response;
    try {
      const blob = await (await fetch(uri)).blob();
      res = await fetch(`${apiUrl}/v1/admin/barbers/${encodeURIComponent(barberId)}/album`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${t}` }, body: blob });
    } catch {
      throw new ApiError('network', 0);
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(json?.error ?? 'server_error', res.status, json ?? {});
    return json as AlbumPhoto;
  },
  deleteBarberAlbumPhoto: (t: string, barberId: string, id: string) =>
    call<{ ok: true }>('DELETE', `/admin/barbers/${encodeURIComponent(barberId)}/album/${encodeURIComponent(id)}`, t),
  deleteAlbumPhoto: (t: string, id: string) => call<{ ok: true }>('DELETE', `/admin/me/album/${encodeURIComponent(id)}`, t),
  uploadBeforeAfter: async (t: string, id: string, uri: string): Promise<{ mediaId: string }> => {
    if (!apiUrl) throw new ApiError('no_server', 0);
    let res: Response;
    try {
      const blob = await (await fetch(uri)).blob();
      res = await fetch(`${apiUrl}/v1/admin/clients/${encodeURIComponent(id)}/before-after/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${t}` },
        body: blob,
      });
    } catch {
      throw new ApiError('network', 0);
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(json?.error ?? 'server_error', res.status, json ?? {});
    return json as { mediaId: string };
  },
  saveBeforeAfter: (t: string, id: string, before: string, after: string) =>
    call<{ id: string }>('POST', `/admin/clients/${encodeURIComponent(id)}/before-after`, t, { before, after }),
  deleteBeforeAfter: (t: string, pid: string) => call<{ ok: true }>('DELETE', `/admin/before-after/${encodeURIComponent(pid)}`, t),
  unclosed: (t: string) => call<StaffBooking[]>('GET', '/admin/bookings/unclosed', t),
  notes: (t: string, status = 'open') => call<StaffNote[]>('GET', `/admin/notes?status=${status}`, t),
  setNoteDone: (t: string, id: string, done: boolean) => call<StaffNote>('PATCH', `/admin/notes/${encodeURIComponent(id)}`, t, { done }),
  checkGiftCard: (t: string, code: string) =>
    call<{ code: string; balance: number; amount: number; status: string; expiresAt: string | null }>('GET', `/admin/gift-cards/check?code=${encodeURIComponent(code)}`, t),
  checkout: (t: string, id: string) => call<StaffCheckout>('GET', `/admin/bookings/${encodeURIComponent(id)}/checkout`, t),
  complete: (
    t: string,
    id: string,
    body: {
      payment: 'paid' | 'subscription';
      amount?: number;
      tip?: number | null;
      bonusId?: string | null;
      giftCode?: string | null;
      giftAmount?: number | null;
      payMethod?: 'cash' | 'card' | 'transfer' | 'online' | 'app';
    },
  ) =>
    call<StaffBooking & { sent?: PaySent }>('POST', `/admin/bookings/${encodeURIComponent(id)}/complete`, t, body),
  plans: (t: string) => call<Plan[]>('GET', '/admin/plans', t),
  activateSubscription: (t: string, clientId: string, planId: string) =>
    call<{ id: string }>('POST', `/admin/clients/${encodeURIComponent(clientId)}/subscriptions`, t, { planId }),
  useBonus: (t: string, bonusId: string) => call<{ ok: true }>('PATCH', `/admin/bonuses/${encodeURIComponent(bonusId)}`, t, { status: 'used' }),
  deleteClientPhoto: (t: string, id: string, pid: string) => call<{ ok: true }>('DELETE', `/admin/clients/${encodeURIComponent(id)}/photos/${encodeURIComponent(pid)}`, t),
  stats: (t: string) => call<StaffStats>('GET', '/admin/stats', t),
  dashboard: (t: string) => call<StaffDashboard>('GET', '/admin/dashboard', t),
  reports: (t: string) => call<ReportMeta[]>('GET', '/admin/reports', t),
  report: (t: string, kind: string, from: string, to: string) =>
    call<Report>('GET', `/admin/reports/${encodeURIComponent(kind)}?from=${from}&to=${to}`, t),
  orders: (t: string, status: string) => call<StaffOrder[]>('GET', `/admin/orders?status=${status}`, t),
  // La ridicare se spune cum s-a încasat la salon (numerar sau card), ca în panou.
  setOrderStatus: (t: string, id: string, status: string, payMethod?: 'cash' | 'card') =>
    call<StaffOrder>('PATCH', `/admin/orders/${encodeURIComponent(id)}`, t, payMethod ? { status, payMethod } : { status }),
  /** Lista de așteptare pe zile (frizerul vede înscrierile lui și pe cele „orice frizer”). */
  waitlist: (t: string, from: string, to: string) => call<Array<{ id: string; active: boolean }>>('GET', `/admin/waitlist?from=${from}&to=${to}`, t),
};

/** Adresa unei pagini din panoul web (ex. „settings”). */
export const panelUrl = (page = '') => (apiUrl ? `${apiUrl}/${page ? `#/${page}` : ''}` : '');

export type StaffBarber = {
  id: string;
  name: string;
  role: string;
  photoUrl: string | null;
  initials: string;
  active: boolean;
  /** Culoarea frizerului în calendar (aleasă în panou → Frizeri), ex. „#F28C28”. */
  color?: string | null;
  hours: Array<{ weekday: number; start: number; end: number }>; // minute de la miezul nopții
  /** Zilele cu program special (panou → Program pe zile); hours gol = zi liberă. */
  dayHours?: Array<{ day: string; hours: Array<{ start: number; end: number }> }>;
  /** Albumul cu lucrări (cele mai noi întâi). */
  album?: AlbumPhoto[];
};
export type BlockKind = 'lunch' | 'off' | 'education' | 'other' | 'members';
export const BLOCK_KINDS: Array<{ kind: BlockKind; label: Key; color: string }> = [
  { kind: 'lunch', label: 'block.lunch', color: '#F2A541' },
  { kind: 'off', label: 'block.off', color: '#8B8B94' },
  { kind: 'education', label: 'block.education', color: '#3E7BFA' },
  { kind: 'other', label: 'block.other', color: '#8E4EC6' },
  { kind: 'members', label: 'block.members', color: '#D4AF37' },
];
/** Numele blocului: cel scris de om (`customLabel`) sau numele tipului, în limba aplicației. */
export const blockLabel = (b: { kind: BlockKind; label: string; customLabel?: string }) => {
  if (b.customLabel) return b.customLabel;
  const k = BLOCK_KINDS.find((x) => x.kind === b.kind);
  return k && (b.customLabel !== undefined || b.kind !== 'other') ? tr(k.label) : b.label;
};
export type StaffBlock = {
  id: string;
  barberId: string | null;
  kind: BlockKind;
  label: string;
  customLabel?: string; // numele scris de om (gol = numele tipului)
  repeat: boolean;
  day: string | null;
  weekdays: number[];
  start: string;
  end: string;
  fromDay: string | null;
  untilDay: string | null;
};
export type StaffBlockInput = { barberId?: string | null; kind: BlockKind; label?: string; repeat: boolean; day?: string; weekdays?: number[]; start: string; end: string };
export type StaffTimeOff = { id: number; barberId: string | null; start: string; end: string; reason: string };
export type StaffClient = {
  id: string;
  phone?: string; // lipsește fără dreptul „contacts”
  name: string;
  email: string | null;
  notes: string;
  birthDate?: string | null;
  photoUrl?: string | null;
  identity?: Identity;
  beforeAfter?: Array<{ id: string; before: string; after: string; barberName: string | null; createdAt: string }>;
  bonuses?: Bonus[];
  subscriptions?: Subscription[];
  referredBy?: { id: string; name: string } | null;
  clubMember?: boolean; // membru TAF Club (vede și orele „doar membri”)
  referredCount?: number;
  visits?: number;
  lastVisit?: string | null;
  bookings?: StaffBooking[];
};
export type StaffStats = {
  upcoming: number;
  last30: { bookings: number; revenue: number | null; cancelled: number; noShow: number; newClients: number | null };
};
export type StaffOrder = {
  id: string;
  code: string;
  status: 'new' | 'ready' | 'picked_up' | 'cancelled';
  total: number;
  note: string;
  createdAt: string;
  clientName: string;
  clientPhone?: string; // lipsește fără dreptul „contacts”
  items: Array<{ productId: string; name: string; price: number; qty: number }>;
  // Plătită (la salon sau online, înainte de ridicare): cum și dacă banii online au fost returnați după anulare.
  paidAt?: string | null;
  payMethod?: string | null;
  onlineStatus?: 'paid' | 'refunded' | 'to_refund' | null;
};

// Tabloul de bord și rapoartele (dreptul „reports”; sumele apar doar cu „stats”).
type WeekStats = { bookings: number; revenue: number | null; expected?: number | null; clients: number; newClients: number; cancelled: number; noShow: number };
export type StaffDashboard = {
  today: string;
  canSeeMoney: boolean;
  upcoming: number;
  /** Încasări estimate după prețul programărilor (lipsesc pe serverele vechi). */
  upcomingExpected?: number | null;
  next7?: { bookings: number; expected: number | null };
  openPast?: { count: number; amount: number | null };
  forecast?: Array<{ day: string; bookings: number; expected: number | null }>;
  daily: Array<{ day: string; bookings: number; revenue: number | null; expected?: number | null; newClients: number; returning: number }>;
  monthly: Array<{ month: string; bookings: number; revenue: number | null; expected?: number | null }>;
  week: { current: WeekStats; previous: WeekStats };
  last30: { clients: number; newClients: number; returning: number };
  retention: { base: number; returned: number; rate: number };
  todayClients: Array<{ bookingId: string; clientId: string; name: string; start: string; status: string; barberName: string; serviceName: string; visits: number; noShows: number; cancellations: number; tags: string[] }>;
  atRisk: Array<{ clientId: string; name: string; visits: number; lastVisit: string; avgGapDays: number; daysSince: number; spent: number | null }>;
  topClients: Array<{ clientId: string; name: string; visits: number; spent: number | null }>;
};
export type ReportMeta = { kind: string; title: string; range: 'day' | 'period' | 'future' | 'months' };
export type ReportCol = { key: string; label: string; type: 'text' | 'int' | 'money' | 'pct' | 'date' | 'datetime' };
export type ReportBalance = { cash: number; card: number; other: number; closed: number; openCount: number; openAmount: number; all: number };
export type Report = { kind: string; title: string; from: string; to: string; columns: ReportCol[]; rows: Record<string, string | number | null>[]; totals: Record<string, string | number | null> | null; balance?: ReportBalance };

/** Programul frizerului într-o zi (AAAA-LL-ZZ): cel special pus pe dată, altfel cel săptămânal. */
export function hoursOn(b: Pick<StaffBarber, 'hours' | 'dayHours'>, day: string, weekday: number) {
  const own = b.dayHours?.find((x) => x.day === day);
  return own ? own.hours.map((h) => ({ weekday, start: h.start, end: h.end })) : b.hours.filter((h) => h.weekday === weekday);
}
