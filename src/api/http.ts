import { ApiError, type AdvisorResult, type BookingApi } from './client';
import { currentLang } from '@/i18n';

// Fiecare cerere spune limba aplicației (`lang`): serverul trimite textele din panou traduse (servicii, frizeri, produse…).
export const withLang = (path: string) => (/[?&]lang=/.test(path) ? path : `${path}${path.includes('?') ? '&' : '?'}lang=${currentLang()}`);

export function httpApi(baseUrl: string): BookingApi {
  const base = baseUrl.replace(/\/+$/, '') + '/v1';

  async function call<T>(method: string, path: string, opts: { token?: string; body?: unknown } = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetch(base + withLang(path), {
        method,
        headers: {
          Accept: 'application/json',
          ...(opts.body !== undefined && { 'Content-Type': 'application/json' }),
          ...(opts.token && { Authorization: `Bearer ${opts.token}` }),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
    } catch {
      throw new ApiError('network', 0);
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(json?.error ?? 'server_error', res.status, json ?? {});
    return json as T;
  }

  /** Trimite o poză locală (deja micșorată) ca fișier în corpul cererii. */
  async function upload<T>(method: string, path: string, token: string, uri: string): Promise<T> {
    let res: Response;
    try {
      const blob = await (await fetch(uri)).blob();
      res = await fetch(base + path, { method, headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${token}` }, body: blob });
    } catch {
      throw new ApiError('network', 0);
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(json?.error ?? 'server_error', res.status, json ?? {});
    return json as T;
  }

  return {
    getBusiness: () => call('GET', '/business'),
    getServices: (token) => call('GET', '/services', { token: token ?? undefined }),
    getAddons: (token) => call('GET', '/services?addons=1', { token: token ?? undefined }),
    getBarbers: () => call('GET', '/barbers'),
    getLocations: () => call('GET', '/locations'),
    getPromos: (lang) => call('GET', `/promos?lang=${encodeURIComponent(lang)}`),
    getAvailability: ({ serviceId, barberId, locationId, day, token, extraServiceIds, exclude }) =>
      call(
        'GET',
        `/availability?serviceId=${encodeURIComponent(serviceId)}&barberId=${encodeURIComponent(barberId ?? '')}&locationId=${encodeURIComponent(locationId ?? '')}&day=${day}${extraServiceIds?.length ? `&extra=${extraServiceIds.map(encodeURIComponent).join(',')}` : ''}${exclude ? `&exclude=${encodeURIComponent(exclude)}` : ''}`,
        { token: token ?? undefined },
      ),

    getNextFree: ({ serviceId, token }) => call('GET', `/next-free${serviceId ? `?serviceId=${encodeURIComponent(serviceId)}` : ''}`, { token: token ?? undefined }),

    requestCode: (input, lang) => call('POST', `/auth/otp?lang=${lang}`, { body: input }),
    verifyCode: (input) => call('POST', '/auth/verify', { body: input }),
    socialSignIn: (input) => call('POST', '/auth/social', { body: input }),
    socialComplete: (input) => call('POST', '/auth/social/complete', { body: input }),
    passwordLogin: (input) => call('POST', '/auth/password/login', { body: input }),
    forgotPassword: (input, lang) => call('POST', `/auth/password/forgot?lang=${lang}`, { body: input }),
    resetPassword: (input) => call('POST', '/auth/password/reset', { body: input }),
    setPassword: async (token, input) => {
      await call('POST', '/me/password', { token, body: input });
    },
    passwordCode: (token, lang) => call('POST', `/me/password/code?lang=${lang}`, { token }),
    logout: async (token) => {
      await call('POST', '/auth/logout', { token }).catch(() => undefined);
    },
    me: (token) => call('GET', '/me', { token }),
    getLegal: (doc, lang) => call('GET', `/legal/${doc}?lang=${lang}`),
    signLegal: async (token, input) => {
      await call('POST', '/me/legal-sign', { token, body: input });
    },
    exportMe: (token) => call('GET', '/me/export', { token }),
    deleteMe: async (token) => {
      await call('DELETE', '/me', { token });
    },
    updateMe: (token, patch) => call('PATCH', '/me', { token, body: patch }),
    setProfilePhoto: (token, uri) => upload('PUT', '/me/photo', token, uri),
    removeProfilePhoto: async (token) => {
      await call('DELETE', '/me/photo', { token });
    },
    getIdentity: (token) => call('GET', '/me/identity', { token }),
    getReferrals: (token) => call('GET', '/me/referrals', { token }),
    getRaffle: (token, lang) => call('GET', `${token ? '/me/raffle' : '/raffle'}?lang=${encodeURIComponent(lang)}`, token ? { token } : {}),
    claimSocialPromo: (token) => call('POST', '/me/social-promo', { token }),
    getSubscriptions: (token) => call('GET', '/me/subscriptions', { token }),
    getGiftCards: (token, lang) => call('GET', `/me/gift-cards${lang ? `?lang=${encodeURIComponent(lang)}` : ''}`, { token }),
    buyGiftCard: (token, input) => call('POST', '/me/gift-cards', { token, body: input }),
    quoteGiftPromo: (code, amount) => call('POST', '/gift-promo/quote', { body: { code, amount } }),
    cancelGiftCard: async (token, id) => {
      await call('POST', `/me/gift-cards/${encodeURIComponent(id)}/cancel`, { token });
    },
    payGiftCard: (token, id) => call('POST', `/me/gift-cards/${encodeURIComponent(id)}/pay`, { token }),
    getBeforeAfter: async (token) =>
      (await call<Array<{ id: string; before: string; after: string; barberName: string | null; createdAt: string; showExample?: boolean }>>('GET', '/me/before-after', { token })).map((x) => ({
        ...x,
        before: x.before.startsWith('/') ? baseUrl.replace(/\/+$/, '') + x.before : x.before,
        after: x.after.startsWith('/') ? baseUrl.replace(/\/+$/, '') + x.after : x.after,
      })),
    hideBeforeAfterExample: async (token, id) => {
      await call('POST', `/me/before-after/${encodeURIComponent(id)}/hide-example`, { token });
    },
    saveIdentityNote: (token, note) => call('PUT', '/me/identity', { token, body: { note } }),
    addIdentityPhoto: (token, uri) => upload('POST', '/me/identity/photos', token, uri),
    saveStyleToIdentity: (token, key) => call('POST', `/me/identity/photos/style/${encodeURIComponent(key)}`, { token }),
    removeIdentityPhoto: async (token, id) => {
      await call('DELETE', `/me/identity/photos/${encodeURIComponent(id)}`, { token });
    },

    listBookings: (token) => call('GET', '/me/bookings', { token }),
    createBooking: (token, input) => call('POST', '/bookings', { token, body: input }),
    cancelBooking: (token, id) => call('POST', `/bookings/${encodeURIComponent(id)}/cancel`, { token }),
    moveBooking: (token, id, start) => call('POST', `/bookings/${encodeURIComponent(id)}/move`, { token, body: { start } }),
    addBookingExtra: (token, id, serviceId) => call('POST', `/bookings/${encodeURIComponent(id)}/extras`, { token, body: { serviceId } }),
    removeBookingExtra: (token, id, extraId) => call('DELETE', `/bookings/${encodeURIComponent(id)}/extras/${encodeURIComponent(extraId)}`, { token }),
    reportLate: (token, id, minutes, note) => call('POST', `/bookings/${encodeURIComponent(id)}/late`, { token, body: { minutes, note } }),
    getAppVersion: () => call('GET', '/app-version'),
    getWaitlist: (token) => call('GET', '/me/waitlist', { token }),
    joinWaitlist: (token, input) => call('POST', '/me/waitlist', { token, body: input }),
    leaveWaitlist: async (token, id) => {
      await call('DELETE', `/me/waitlist/${encodeURIComponent(id)}`, { token });
    },
    registerPushToken: async (token, pushToken, platform) => {
      await call('POST', '/push-tokens', { token, body: { token: pushToken, platform } });
    },
    unregisterPushToken: async (token, pushToken) => {
      await call('DELETE', '/push-tokens', { token, body: { token: pushToken } }).catch(() => undefined);
    },
    getNearby: () => call('GET', '/nearby'),
    nearbyEnter: (token, locationId) => call('POST', '/me/nearby', { token, body: { locationId } }),

    getProducts: () => call('GET', '/products'),
    listOrders: (token) => call('GET', '/me/orders', { token }),
    createOrder: (token, input) => call('POST', '/orders', { token, body: input }),
    cancelOrder: (token, id) => call('POST', `/orders/${encodeURIComponent(id)}/cancel`, { token }),
    payOrder: (token, id) => call('POST', `/orders/${encodeURIComponent(id)}/pay`, { token }),
    qrOpen: (token, code) => call('POST', '/me/qr', { token, body: { code } }),
    payBooking: (token, id) => call('POST', `/bookings/${encodeURIComponent(id)}/pay`, { token }),
    paySubscription: (token, planId) => call('POST', `/me/subscriptions/${encodeURIComponent(planId)}/pay`, { token }),
    getCustomSub: () => call('GET', '/custom-sub'),
    quoteCustomSub: (items, barberId) => call('POST', '/custom-sub/quote', { body: { items, barberId } }),
    customSubHint: (token) => call('GET', '/me/custom-sub/hint', { token }),
    payCustomSub: (token, items, autoRenew, barberId) => call('POST', '/me/custom-sub/pay', { token, body: { items, autoRenew, barberId } }),
    setSubscriptionRenewal: (token, id, on) => call('POST', `/me/subscriptions/${encodeURIComponent(id)}/renewal`, { token, body: { on } }),
    changeSubscriptionCard: (token) => call('POST', '/me/subscriptions/card', { token }),
    assistant: (input, token) => call('POST', '/assistant', { body: input, token: token ?? undefined }),
    assistantVoice: async (uri, lang, token) => {
      let res: Response;
      try {
        const blob = await (await fetch(uri)).blob();
        res = await fetch(`${base}/assistant/voice?lang=${lang}`, {
          method: 'POST',
          headers: { 'Content-Type': blob.type || 'audio/m4a', ...(token && { Authorization: `Bearer ${token}` }) },
          body: blob,
        });
      } catch {
        throw new ApiError('network', 0);
      }
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new ApiError(json?.error ?? 'server_error', res.status, json ?? {});
      return json as { text: string };
    },
    advisor: async (uri, lang, token) => {
      let res: Response;
      try {
        const blob = await (await fetch(uri)).blob();
        // consent=1: clientul a acceptat că poza e folosită doar pentru analiză și se șterge imediat.
        res = await fetch(`${base}/advisor?lang=${lang}&consent=1`, {
          method: 'POST',
          headers: { 'Content-Type': blob.type || 'image/jpeg', Authorization: `Bearer ${token}` },
          body: blob,
        });
      } catch {
        throw new ApiError('network', 0);
      }
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new ApiError(json?.error ?? 'server_error', res.status, json ?? {});
      return json as AdvisorResult;
    },
  };
}
