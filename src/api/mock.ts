import { barbers, business, locations, promos, services } from '@/data/mock';
import type { Booking, BookingExtra, Identity, Me, Slot, WaitlistEntry } from '@/data/types';
import { tr } from '@/i18n';
import { dayKey, formatTime, fromDayKey, parseHM } from '@/lib/dates';
import { ApiError, type BookingApi } from './client';

const STEP_MIN = 15;
// Varianta de test, fără server: totul stă în memorie, orice cod din 4 cifre e acceptat.
// Token-ul e chiar numărul de telefon.
const bookings: Array<Booking & { phone: string }> = [];
const users = new Map<string, Me>();
const passwords = new Map<string, string>();
const waitlist: Array<WaitlistEntry & { phone: string }> = [];

const delay = <T,>(value: T, ms = 250) => new Promise<T>((r) => setTimeout(() => r(value), ms));

// Deterministic "already booked" blocks so the calendar looks realistic.
function seededBusy(day: string, barberId: string) {
  let seed = 0;
  for (const ch of day + barberId) seed = (seed * 31 + ch.charCodeAt(0)) % 9973;
  const blocks: Array<[number, number]> = [];
  for (let i = 0; i < 4; i++) {
    seed = (seed * 7919 + 17) % 9973;
    const startHour = 10 + (seed % 9);
    const startMin = (seed % 4) * 15;
    const len = [30, 45, 30, 60][seed % 4];
    const start = startHour * 60 + startMin;
    blocks.push([start, start + len]);
  }
  return blocks;
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number) {
  return aStart < bEnd && bStart < aEnd;
}


const identities = new Map<string, Identity>();
const identityOf = (token: string) => {
  if (!identities.has(token)) identities.set(token, { note: '', photos: [] });
  return identities.get(token)!;
};
export const mockApi: BookingApi = {
  getBusiness: () => delay(business),
  getServices: () => delay(services),
  getAddons: () => delay([]),
  getBarbers: () => delay(barbers),
  getLocations: () => delay(locations),

  async getNextFree({ serviceId }) {
    const id = serviceId ?? services[0]?.id;
    if (!id) return null;
    for (let i = 0; i < 14; i++) {
      const slot = (await mockApi.getAvailability({ serviceId: id, barberId: null, day: dayKey(new Date(Date.now() + i * 86_400_000)) }))[0];
      if (slot) return { serviceId: id, barberId: slot.barberId, start: slot.start, membersOnly: !!slot.membersOnly };
    }
    return null;
  },

  async getAvailability({ serviceId, barberId, locationId, day }) {
    const service = services.find((s) => s.id === serviceId);
    const date = fromDayKey(day);
    const hours = business.hours[date.getDay()];
    if (!service || !hours) return delay([]);

    const open = parseHM(date, hours.open);
    const close = parseHM(date, hours.close);
    const now = Date.now();
    const candidates = barberId ? barbers.filter((b) => b.id === barberId) : barbers.filter((b) => !locationId || b.locationId === locationId);
    const byTime = new Map<string, Slot>();

    for (const barber of candidates) {
      const busy = seededBusy(day, barber.id);
      for (const b of bookings) {
        if (b.status !== 'confirmed' || b.barberId !== barber.id) continue;
        const s = new Date(b.start);
        if (s.toDateString() !== date.toDateString()) continue;
        const dur = services.find((x) => x.id === b.serviceId)?.durationMin ?? 30;
        const m = s.getHours() * 60 + s.getMinutes();
        busy.push([m, m + dur]);
      }

      for (let t = open.getTime(); t + service.durationMin * 60000 <= close.getTime(); t += STEP_MIN * 60000) {
        if (t < now) continue;
        const d = new Date(t);
        const m = d.getHours() * 60 + d.getMinutes();
        if (busy.some(([bs, be]) => overlaps(m, m + service.durationMin, bs, be))) continue;
        const key = formatTime(d);
        if (!byTime.has(key)) byTime.set(key, { start: d.toISOString(), barberId: barber.id });
      }
    }

    return delay([...byTime.values()].sort((a, b) => a.start.localeCompare(b.start)));
  },

  getPromos: () => delay(promos),

  requestCode: ({ phone, email, channel }) => {
    const p = phone.replace(/\s/g, '');
    return delay({ phone: p, channel, sentTo: channel === 'email' && email ? email : p, devCode: undefined });
  },
  async verifyCode({ phone, code, name, lang }) {
    if (!/^\d{6}$/.test(code)) throw new ApiError('wrong_code', 400);
    const p = phone.replace(/\s/g, '');
    if (!users.has(p))
      users.set(p, { id: p, phone: p, name, email: null, lang, marketing: { sms: false, email: false, push: true } });
    return delay({ token: p });
  },
  socialSignIn: () => Promise.reject(new ApiError('social_unavailable', 400)),
  socialComplete: () => Promise.reject(new ApiError('social_unavailable', 400)),
  // Parola în varianta de test: ținută în memorie, în clar (nu pleacă nicăieri).
  async passwordLogin({ identifier, password }) {
    const id = identifier.trim().toLowerCase();
    const u = [...users.values()].find((x) => x.phone === id.replace(/\s/g, '') || (x.email ?? '').toLowerCase() === id);
    if (!u || passwords.get(u.id) !== password) throw new ApiError(u ? 'password_incorrect' : 'no_account_email', u ? 401 : 404);
    return delay({ token: u.id });
  },
  forgotPassword: () => delay({ ok: true as const }),
  async resetPassword({ identifier, code, password }) {
    if (!/^\d{6}$/.test(code)) throw new ApiError('wrong_code', 400);
    if (password.length < 8) throw new ApiError('password_too_short', 400);
    const id = identifier.trim().toLowerCase();
    const u = [...users.values()].find((x) => x.phone === id.replace(/\s/g, '') || (x.email ?? '').toLowerCase() === id);
    if (!u) throw new ApiError('code_expired', 400);
    passwords.set(u.id, password);
    users.set(u.id, { ...u, hasPassword: true });
    return delay({ token: u.id });
  },
  async setPassword(token, { password, current, code }) {
    const u = users.get(token);
    if (!u) throw new ApiError('unauthorized', 401);
    if (password.length < 8) throw new ApiError('password_too_short', 400);
    if (passwords.has(token) && current !== passwords.get(token) && !(code && /^\d{6}$/.test(code))) throw new ApiError(current ? 'wrong_password' : 'current_password_required', 400);
    passwords.set(token, password);
    users.set(token, { ...u, hasPassword: true });
    return delay(undefined);
  },
  passwordCode: (token) => delay({ channel: 'email' as const, sentTo: users.get(token)?.email ?? token }),
  logout: () => delay(undefined),
  getLegal: (doc) =>
    delay({
      title: tr(doc === 'terms' ? 'mock.terms' : 'mock.privacy'),
      body: tr('mock.legalBody'),
      updatedAt: null,
      version: '2026-10-27',
    }),
  signLegal: () => delay(undefined),
  async exportMe(token) {
    return delay({ profile: users.get(token), bookings: bookings.filter((b) => b.phone === token) });
  },
  async deleteMe(token) {
    users.delete(token);
    return delay(undefined);
  },
  async me(token) {
    const u = users.get(token);
    if (!u) throw new ApiError('unauthorized', 401);
    return delay({ ...u });
  },
  async setProfilePhoto(token, uri) {
    const u = users.get(token);
    if (u) users.set(token, { ...u, photoUrl: uri });
    return delay({ photoUrl: uri });
  },
  async removeProfilePhoto(token) {
    const u = users.get(token);
    if (u) users.set(token, { ...u, photoUrl: null });
    return delay(undefined);
  },
  getIdentity: (token) => delay(identityOf(token)),
  getRaffle: () => delay({ enabled: false as const }),
  claimSocialPromo: (token) => {
    const u = users.get(token);
    if (u) users.set(token, { ...u, socialPromoClaimed: true });
    // i18n-ok: conținut de probă
    return delay({ claimed: true, already: false, bonus: { id: 'bn-social', title: '50% reducere la o ședință', kind: 'percent' as const, value: 50, source: 'manual' as const, status: 'active' as const, expiresAt: null, createdAt: new Date().toISOString(), usedAt: null } });
  },
  getReferrals: () =>
    delay({
      enabled: true,
      code: 'DEMO42',
      referred: 1,
      // Conținut de probă, ca cel scris de proprietar în panou (pe server se traduce singur). i18n-ok
      reward: '10% reducere la următoarea tunsoare',
      bonuses: [
        // i18n-ok: conținut de probă
        { id: 'bn-demo', title: '10% reducere la următoarea tunsoare', kind: 'percent', value: 10, source: 'referral', status: 'active', expiresAt: null, createdAt: new Date().toISOString(), usedAt: null },
      ],
    }),
  getSubscriptions: () =>
    delay({
      plans: [
        // Abonamente de probă, ca cele din panou (pe server se traduc singure). i18n-ok
        { id: 'pl-4', name: 'Lunar 4 tunsori', description: 'Patru tunsori clasice într-o lună.', price: 150, periodDays: 30, cuts: 4, serviceIds: ['svc-classic'] },
        // i18n-ok: abonament de probă
        { id: 'pl-u', name: 'Nelimitat', description: 'Tunsori și barbă oricât de des într-o lună.', price: 250, periodDays: 30, cuts: null, serviceIds: [] },
      ],
      subscriptions: [],
    }),
  getGiftCards: () => delay({ enabled: true, amounts: [50, 100, 150, 200], validMonths: 12, season: null, bought: [], received: [] }),
  buyGiftCard: () => delay({ id: `gc-${Date.now()}` }),
  quoteGiftPromo: (code, amount) => delay({ code: code.toUpperCase(), amount, discount: Math.round(amount / 10), price: amount - Math.round(amount / 10) }),
  cancelGiftCard: () => delay(undefined),
  payGiftCard: () => Promise.reject(new ApiError('payments_off', 409)),
  getBeforeAfter: () => delay([]),
  hideBeforeAfterExample: () => delay(undefined),
  async saveIdentityNote(token, note) {
    identityOf(token).note = note;
    return delay(identityOf(token));
  },
  async addIdentityPhoto(token, uri) {
    const id = identityOf(token);
    if (id.photos.length >= 10) throw new ApiError('too_many_photos', 409);
    const p = { id: `ph-${Date.now()}`, url: uri, caption: '' };
    id.photos.push(p);
    return delay(p);
  },
  async saveStyleToIdentity(token, key) {
    const id = identityOf(token);
    if (id.photos.length >= 10) throw new ApiError('too_many_photos', 409);
    const p = { id: `ph-${Date.now()}`, url: `/v1/advisor/style/${key}`, caption: key };
    id.photos.push(p);
    return delay(p);
  },
  async removeIdentityPhoto(token, pid) {
    const id = identityOf(token);
    id.photos = id.photos.filter((p) => p.id !== pid);
    return delay(undefined);
  },
  async updateMe(token, patch) {
    const u = users.get(token);
    if (!u) throw new ApiError('unauthorized', 401);
    const next = { ...u, ...patch, marketing: { ...u.marketing, ...patch.marketing } };
    users.set(token, next);
    return delay({ ...next });
  },

  async createBooking(token, input) {
    const service = services.find((s) => s.id === input.serviceId);
    const slots = await mockApi.getAvailability({ serviceId: input.serviceId, barberId: input.barberId, locationId: input.locationId, day: dayKey(new Date(input.start)) });
    const slot = slots.find((s) => s.start === input.start);
    if (!slot || !service) throw new ApiError('slot_unavailable', 409);
    const booking = {
      id: `bk-${Date.now()}`,
      serviceId: input.serviceId,
      barberId: slot.barberId,
      start: input.start,
      price: service.price,
      status: 'confirmed' as const,
      phone: token,
    };
    bookings.push(booking);
    return delay({ ...booking }, 500);
  },

  listBookings: (token) => delay(bookings.filter((b) => b.phone === token).map((b) => ({ ...b }))),

  async cancelBooking(token, id) {
    const b = bookings.find((x) => x.id === id && x.phone === token);
    if (!b) throw new ApiError('booking_not_found', 404);
    b.status = 'cancelled';
    return delay({ ...b });
  },
  async moveBooking(token, id, start) {
    const b = bookings.find((x) => x.id === id && x.phone === token);
    if (!b) throw new ApiError('booking_not_found', 404);
    b.start = start;
    return delay({ ...b });
  },
  async addBookingExtra(token, id, serviceId) {
    const b = bookings.find((x) => x.id === id && x.phone === token) as (typeof bookings)[number] & { extras?: BookingExtra[]; end?: string };
    const s = services.find((x) => x.id === serviceId);
    if (!b || !s) throw new ApiError('booking_not_found', 404);
    b.extras = [...(b.extras ?? []), { id: `bx-${Date.now()}`, serviceId, name: s.name, durationMin: s.durationMin, price: s.price }];
    b.price = (b.price ?? 0) + s.price;
    return delay({ ...b });
  },
  async removeBookingExtra(token, id, extraId) {
    const b = bookings.find((x) => x.id === id && x.phone === token) as (typeof bookings)[number] & { extras?: BookingExtra[] };
    const x = b?.extras?.find((e) => e.id === extraId);
    if (!b || !x) throw new ApiError('extra_not_found', 404);
    b.extras = b.extras!.filter((e) => e.id !== extraId);
    b.price = (b.price ?? 0) - x.price;
    return delay({ ...b });
  },
  async reportLate(token, id, minutes, note) {
    const b = bookings.find((x) => x.id === id && x.phone === token);
    if (!b) throw new ApiError('booking_not_found', 404);
    Object.assign(b, { lateMin: minutes ?? b.lateMin ?? null, lateNote: note || null, lateAt: new Date().toISOString() });
    return delay({ ...b });
  },
  getAppVersion: () => delay({ ios: { min: '', latest: '', url: '' }, android: { min: '', latest: '', url: '' }, message: '' }),
  // Lista de așteptare în modul de test: se ține minte, dar nu pleacă niciun mesaj.
  getWaitlist: (token) => delay(waitlist.filter((w) => w.phone === token && w.status !== 'removed').map(({ phone: _p, ...w }) => w)),
  async joinWaitlist(token, input) {
    const service = services.find((s) => s.id === input.serviceId);
    if (!service) throw new ApiError('service_not_found', 404);
    const same = waitlist.find((w) => w.phone === token && w.active && w.serviceId === input.serviceId && w.barberId === input.barberId && w.day === input.day && w.part === input.part);
    if (same) return delay({ ...same });
    const entry = {
      id: `wl-${Date.now()}`,
      serviceId: service.id,
      serviceName: service.name,
      barberId: input.barberId,
      barberName: barbers.find((b) => b.id === input.barberId)?.name ?? null,
      locationId: input.barberId ? null : (input.locationId ?? null),
      day: input.day,
      part: input.part,
      status: 'waiting' as const,
      notifyCount: 0,
      maxNotices: 3,
      active: true,
      lastSlot: null,
      createdAt: new Date().toISOString(),
      phone: token,
    };
    waitlist.push(entry);
    return delay({ ...entry });
  },
  async leaveWaitlist(token, id) {
    const w = waitlist.find((x) => x.id === id && x.phone === token);
    if (!w) throw new ApiError('not_found', 404);
    Object.assign(w, { status: 'removed', active: false });
    return delay(undefined);
  },
  registerPushToken: () => delay(undefined),
  unregisterPushToken: () => delay(undefined),
  getNearby: () => delay({ enabled: false, radius: 200, locations: [] }),
  nearbyEnter: () => delay({ sent: false }),

  // Magazinul există doar cu serverul real; în modul de test lista e goală și secțiunea nu apare.
  getProducts: () => delay([]),
  listOrders: () => delay([]),
  createOrder: () => Promise.reject(new ApiError('no_server', 0)),
  cancelOrder: () => Promise.reject(new ApiError('no_server', 0)),
  payOrder: () => Promise.reject(new ApiError('payments_off', 409)),
  qrOpen: async () => ({ ok: true as const }),
  payBooking: () => Promise.reject(new ApiError('payments_off', 409)),
  paySubscription: () => Promise.reject(new ApiError('payments_off', 409)),
  setSubscriptionRenewal: () => Promise.reject(new ApiError('payments_off', 409)),
  getCustomSub: () => delay({ enabled: true, discounts: { '2': 5, '3': 10, '4': 15 }, minVisits: 2, maxVisits: 4, periodDays: 30, serviceIds: [] }),
  quoteCustomSub: (items) => {
    const visits = items.reduce((a, i) => a + i.qty, 0);
    const discount = visits >= 4 ? 15 : visits === 3 ? 10 : visits === 2 ? 5 : 0;
    const prices: Record<string, number> = Object.fromEntries(services.map((s) => [s.id, s.price]));
    const fullPrice = items.reduce((a, i) => a + (prices[i.serviceId] ?? 0) * i.qty, 0);
    if (visits < 2) return Promise.reject(new ApiError('too_few_visits', 400));
    if (visits > 4) return Promise.reject(new ApiError('too_many_visits', 400));
    return delay({ items: items.map((i) => ({ ...i, name: i.serviceId, price: prices[i.serviceId] ?? 0 })), visits, discount, fullPrice, price: Math.floor((fullPrice * (100 - discount)) / 100), periodDays: 30 });
  },
  payCustomSub: () => Promise.reject(new ApiError('payments_off', 409)),
  customSubHint: () => delay(null),
  changeSubscriptionCard: () => Promise.reject(new ApiError('payments_off', 409)),
  assistant: () => Promise.resolve({ reply: tr('mock.assistant') }),
  assistantVoice: () => Promise.reject(new ApiError('assistant_off', 409)),
  advisor: () => Promise.reject(new ApiError('advisor_off', 409)),
};
