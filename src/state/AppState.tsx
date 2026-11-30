import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '@/api';
import type { Barber, Booking, Business, Location, Me, Promo, Service } from '@/data/types';
import { isLang, savedLang, useT } from '@/i18n';
import { unregisterPush } from '@/lib/push';
import { SESSION_KEY, storage } from '@/lib/storage';
import { LOOK_KEY, normalizeLook, readSavedLook, type SavedLook } from '@/theme';
import { AppState as RNAppState, Platform } from 'react-native';

type Draft = {
  locationId: string | null; // locația aleasă la primul pas
  serviceId: string | null;
  /** Servicii în plus la aceeași programare (ex. Vopsit barbă), alese după serviciul principal. */
  extraServiceIds: string[];
  /** „Extra fără timp” (ex. Spălat) alese la confirmare: doar prețul se adună. */
  addonIds?: string[];
  /** Serviciul a venit ales dinainte (pagina serviciului, un banner, un link): pasul „Serviciul” se sare. */
  presetService: boolean;
  barberId: string | null; // null = oricine
  start: string | null;
  slotBarberId: string | null; // frizerul liber efectiv la ora aleasă
};

type AppState = {
  business: Business | null;
  services: Service[];
  /** Pachetul de sezon pe care clientul încă nu-l are (ex. Experiența TAF): se vede la Servicii cu butonul de cumpărare, nu se programează. */
  packageOffers: Service[];
  /** „Extra fără timp” (ex. Spălat, Ceară pe față), care se pun în plus pe o programare. */
  addons: Service[];
  barbers: Barber[];
  /** Locațiile active, în ordinea din panou. */
  locations: Location[];
  promos: Promo[];
  loading: boolean;
  loadError: boolean;
  reload: () => void;
  draft: Draft;
  setDraft: (patch: Partial<Draft>) => void;
  resetDraft: () => void;
  user: Me | null;
  /** true după ce s-a verificat sesiunea salvată (până atunci nu știm dacă e logat). */
  sessionReady: boolean;
  token: string | null;
  /** Salvează sesiunea primită după verificarea codului SMS. */
  signIn: (token: string) => Promise<void>;
  signOut: () => Promise<void>;
  updateMe: (patch: Parameters<typeof api.updateMe>[1]) => Promise<void>;
  /** Citește din nou contul (ex. după semnarea termenilor). */
  refreshMe: () => Promise<void>;
  bookings: Booking[];
  refreshBookings: () => Promise<void>;
  addBooking: (b: Booking) => void;
  cancelBooking: (id: string) => Promise<void>;
  reportLate: (id: string, minutes: number | null, note?: string) => Promise<void>;
  serviceById: (id: string | null) => Service | undefined;
  barberById: (id: string | null) => Barber | undefined;
  locationById: (id: string | null | undefined) => Location | undefined;
};

const TOKEN_KEY = SESSION_KEY;
const emptyDraft: Draft = { locationId: null, serviceId: null, extraServiceIds: [], addonIds: [], presetService: false, barberId: null, start: null, slotBarberId: null };
const Ctx = createContext<AppState | null>(null);

export function AppStateProvider({ children }: { children: ReactNode }) {
  const { lang, setLang } = useT();
  const [business, setBusiness] = useState<Business | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [packageOffers, setPackageOffers] = useState<Service[]>([]);
  const [addons, setAddons] = useState<Service[]>([]);
  const [barbers, setBarbers] = useState<Barber[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [promos, setPromos] = useState<Promo[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // La revenirea în aplicație se reîncarcă prețurile, serviciile și frizerii: ce schimbă salonul în panou se vede imediat.
  const [fresh, setFresh] = useState(0);
  const loaded = useRef(false);
  useEffect(() => {
    let last = Date.now();
    const sub = RNAppState.addEventListener('change', (st) => {
      if (st !== 'active' || Date.now() - last < 30_000) return;
      last = Date.now();
      setFresh((n) => n + 1);
    });
    return () => sub.remove();
  }, []);
  const [draft, setDraftState] = useState<Draft>(emptyDraft);
  const [user, setUser] = useState<Me | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [bookings, setBookings] = useState<Booking[]>([]);

  useEffect(() => {
    setLoadError(false);
    // Extra-urile fără timp nu opresc pornirea: un server vechi sau o eroare înseamnă doar listă goală.
    api.getAddons(token).then((a) => setAddons(a.filter((x) => x.addon)), () => undefined);
    Promise.all([api.getBusiness(), api.getServices(token), api.getBarbers(), api.getLocations()])
      .then(([b, s, br, loc]) => {
        setBusiness(b);
        rememberLook(b.appearance);
        setServices(s.filter((x) => !x.packageBuy));
        setPackageOffers(s.filter((x) => x.packageBuy));
        setBarbers(br);
        setLocations(loc);
        loaded.current = true;
      })
      // O reîncărcare la revenirea în aplicație fără internet păstrează ce era afișat (fără ecranul de eroare).
      .catch(() => !loaded.current && setLoadError(true))
      .finally(() => setLoading(false));
    // Altă limbă: serviciile, frizerii și textele salonului se reîncarcă traduse. Alt cont: membrii TAF Club văd și serviciile lor.
  }, [attempt, lang, token, fresh]);

  useEffect(() => {
    api.getPromos(lang).then(setPromos, () => setPromos([]));
  }, [lang, attempt, fresh]);

  // Sesiunea salvată de data trecută (Keychain / Keystore, localStorage pe web): clientul rămâne în cont după repornire.
  // Doar un 401 de la server (sesiune expirată sau închisă) o șterge; fără internet sau cu serverul căzut reîncercăm.
  useEffect(() => {
    let stopped = false;
    storage.get(TOKEN_KEY).then(async (t) => {
      if (!t) return setSessionReady(true);
      for (let i = 0; i < 10 && !stopped; i++) {
        try {
          const me = await api.me(t);
          // Între timp clientul a intrat din nou (alt token) sau a ieșit: nu-l suprascriem.
          if (stopped || (await storage.get(TOKEN_KEY)) !== t) break;
          // Limba aleasă pe telefon rămâne (ex. araba: aplicația repornește imediat după alegere, înainte ca limba nouă
          // să ajungă în cont); limba din cont se folosește doar pe un telefon unde nu s-a ales încă nicio limbă.
          if (!(await savedLang()) && isLang(me.lang)) setLang(me.lang);
          setUser(me);
          setToken(t);
          break;
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) {
            if ((await storage.get(TOKEN_KEY)) === t) await storage.set(TOKEN_KEY, null);
            break;
          }
          setSessionReady(true);
          await new Promise((r) => setTimeout(r, Math.min(30_000, 2_000 * 2 ** i)));
        }
      }
      setSessionReady(true);
    });
    return () => {
      stopped = true;
    };
  }, []);

  // SMS-urile și reminder-ele pleacă în limba aleasă în aplicație.
  useEffect(() => {
    if (token && user && user.lang !== lang) api.updateMe(token, { lang }).then(setUser, () => undefined);
  }, [lang, token, user]);

  const refreshBookings = useCallback(async () => {
    if (!token) return setBookings([]);
    try {
      setBookings(await api.listBookings(token));
    } catch {
      // păstrăm lista veche
    }
  }, [token]);

  useEffect(() => {
    refreshBookings();
  }, [refreshBookings, lang]);

  const value = useMemo<AppState>(
    () => ({
      business,
      services,
      packageOffers,
      addons,
      barbers,
      locations,
      promos,
      loading,
      loadError,
      reload: () => setAttempt((n) => n + 1),
      draft,
      setDraft: (patch) => setDraftState((d) => ({ ...d, ...patch })),
      resetDraft: () => setDraftState(emptyDraft),
      user,
      token,
      sessionReady,
      signIn: async (t) => {
        const me = await api.me(t);
        await storage.set(TOKEN_KEY, t);
        setToken(t);
        setUser(me);
      },
      signOut: async () => {
        if (token) await unregisterPush(token);
        if (token) await api.logout(token);
        await storage.set(TOKEN_KEY, null);
        setToken(null);
        setUser(null);
      },
      updateMe: async (patch) => {
        if (!token) return;
        setUser(await api.updateMe(token, patch));
      },
      refreshMe: async () => {
        if (!token) return;
        setUser(await api.me(token));
      },
      bookings,
      refreshBookings,
      addBooking: (b) => setBookings((prev) => [...prev.filter((x) => x.id !== b.id), b]),
      cancelBooking: async (id) => {
        if (!token) return;
        const updated = await api.cancelBooking(token, id);
        setBookings((prev) => prev.map((b) => (b.id === id ? { ...b, ...updated } : b)));
      },
      reportLate: async (id, minutes, note) => {
        if (!token) return;
        const updated = await api.reportLate(token, id, minutes, note);
        setBookings((prev) => prev.map((b) => (b.id === id ? { ...b, ...updated } : b)));
      },
      serviceById: (id) => services.find((s) => s.id === id) ?? addons.find((s) => s.id === id) ?? packageOffers.find((s) => s.id === id),
      barberById: (id) => barbers.find((b) => b.id === id),
      locationById: (id) => locations.find((l) => l.id === id),
    }),
    [business, services, packageOffers, addons, barbers, locations, promos, loading, loadError, draft, user, token, sessionReady, bookings, refreshBookings],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Ține minte aspectul din panou pentru pornirea următoare. Pe web reîncarcă o dată pagina, ca să se vadă imediat. */
async function rememberLook(look: SavedLook | undefined) {
  if (!look) return;
  const next = JSON.stringify(normalizeLook(look));
  if (next === JSON.stringify(normalizeLook(readSavedLook()))) return;
  await storage.set(LOOK_KEY, next);
  // Doar dacă s-a salvat, altfel s-ar reîncărca la nesfârșit.
  if (Platform.OS === 'web' && JSON.stringify(normalizeLook(readSavedLook())) === next) globalThis.location?.reload();
}

export function useApp() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useApp must be used inside AppStateProvider');
  return ctx;
}
