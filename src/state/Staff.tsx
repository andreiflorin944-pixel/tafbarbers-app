import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError } from '@/api/client';
import { staffApi, type StaffMe } from '@/api/staff';
import { registerStaffPush, unregisterStaffPush } from '@/lib/push';
import { storage } from '@/lib/storage';

// Sesiunea de echipă (proprietar / frizer), separată de contul de client.
type StaffState = {
  staff: StaffMe | null;
  staffToken: string | null;
  /** true după ce s-a verificat sesiunea salvată. */
  staffReady: boolean;
  /** Există o sesiune salvată, dar serverul încă nu a răspuns (fără internet la pornire): nu cerem din nou parola. */
  staffPending: boolean;
  staffSignIn: (email: string, password: string) => Promise<void>;
  /** Intrare cu o sesiune primită deja (de ex. după „Am uitat parola”). */
  staffSignInToken: (token: string) => Promise<void>;
  staffSignOut: () => Promise<void>;
  /** Actualizează local datele contului (de ex. poza nouă), fără o cerere în plus. */
  staffPatch: (patch: Partial<StaffMe>) => void;
};

const KEY = 'taf.staff';
const Ctx = createContext<StaffState | null>(null);

export function StaffProvider({ children }: { children: ReactNode }) {
  const [staff, setStaff] = useState<StaffMe | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);

  // Sesiunea salvată rămâne pe telefon: proprietarul și frizerii intră o singură dată.
  // Doar un 401 (sesiune închisă sau expirată) o șterge; fără internet la pornire reîncercăm, fără să cerem parola.
  useEffect(() => {
    let stopped = false;
    storage.get(KEY).then(async (t) => {
      if (!t) return setReady(true);
      for (let i = 0; i < 10 && !stopped; i++) {
        try {
          const me = await staffApi.me(t);
          if (stopped || (await storage.get(KEY)) !== t) break;
          setStaff(me);
          setToken(t);
          void registerStaffPush(t);
          break;
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) {
            if ((await storage.get(KEY)) === t) await storage.set(KEY, null);
            break;
          }
          setPending(true);
          setReady(true);
          await new Promise((r) => setTimeout(r, Math.min(30_000, 2_000 * 2 ** i)));
        }
      }
      setPending(false);
      setReady(true);
    });
    return () => {
      stopped = true;
    };
  }, []);

  const signInWith = async (t: string) => {
    const me = await staffApi.me(t);
    await storage.set(KEY, t);
    setToken(t);
    setStaff(me);
    void registerStaffPush(t);
  };

  const value = useMemo<StaffState>(
    () => ({
      staff,
      staffToken: token,
      staffReady: ready,
      staffPending: pending && !staff,
      staffSignIn: async (email, password) => {
        const { token: t } = await staffApi.login(email.trim().toLowerCase(), password);
        await signInWith(t);
      },
      staffSignInToken: async (t) => signInWith(t),
      staffSignOut: async () => {
        if (token) {
          await unregisterStaffPush(token);
          await staffApi.logout(token);
        }
        await storage.set(KEY, null);
        setToken(null);
        setStaff(null);
      },
      staffPatch: (patch) => setStaff((s) => (s ? { ...s, ...patch } : s)),
    }),
    [staff, token, ready, pending],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStaff() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useStaff must be used inside StaffProvider');
  return ctx;
}
