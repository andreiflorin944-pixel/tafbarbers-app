import type { Raffle, AppVersionInfo, BeforeAfter, DayPart, WaitlistEntry, GiftCards, GiftPromoQuote, Barber, Bonus, Location, Booking, Business, Identity, Referrals, IdentityPhoto, Plan, Subscription, CustomSubConfig, CustomSubHint, CustomSubItem, CustomSubQuote, Me, Order, Product, Promo, Service, Slot } from '@/data/types';

// Singura legătură dintre interfață și server. `http.ts` vorbește cu serverul nostru
// (Cloudflare Worker); `mock.ts` e varianta de test, folosită cât timp aplicația nu are
// adresa serverului configurată.
/** Ce s-a întâmplat cu codul de recomandare la intrare (lipsește dacă nu s-a scris niciun cod). */
export type ReferralResult = 'applied' | 'invalid' | 'existing_client' | 'off';

export type NearbyConfig = { enabled: boolean; radius: number; locations: Array<{ id: string; lat: number; lng: number }> };

export interface BookingApi {
  getBusiness(): Promise<Business>;
  /** Cu token-ul unui membru TAF Club apar și serviciile „doar membri”. */
  getServices(token?: string | null): Promise<Service[]>;
  /** „Extra fără timp” (ex. Spălat, Ceară pe față), care se pun în plus pe o programare. */
  getAddons(token?: string | null): Promise<Service[]>;
  getBarbers(): Promise<Barber[]>;
  /** Locațiile active (primul pas la programare). */
  getLocations(): Promise<Location[]>;
  getPromos(lang: string): Promise<Promo[]>;
  getAvailability(input: {
    serviceId: string;
    barberId: string | null; // null = oricine e liber
    /** Pentru „orice frizer”: doar frizerii din această locație. */
    locationId?: string | null;
    day: string; // YYYY-MM-DD
    /** Servicii în plus la aceeași programare: timpul lor se adună. */
    extraServiceIds?: string[];
    /** Cu contul clientului (membrii TAF Club văd și orele pentru membri) sau al echipei (le vede pe toate). */
    token?: string | null;
    /** La „Mută programarea”: programarea mutată (ora ei de acum contează ca liberă). */
    exclude?: string | null;
  }): Promise<Slot[]>;
  /** Prima oră liberă la orice frizer (cardul de pe prima pagină); fără serviciu, serverul îl alege. */
  getNextFree(input: { serviceId?: string | null; token?: string | null }): Promise<NextFree | null>;

  /** Trimite codul pe e-mail (principal) sau SMS (alternativă). `devCode` vine doar de la serverul de test. */
  requestCode(
    input: { phone: string; email?: string; channel: 'email' | 'sms'; captcha?: string },
    lang: string,
  ): Promise<{ phone: string; channel: 'email' | 'sms'; sentTo: string; newAccount?: boolean; devCode?: string }>;
  /** `signature` + versiunile: semnătura de la derularea termenilor și a politicii (contul nou). */
  verifyCode(input: { phone: string; code: string; name: string; lang: string; acceptTerms: boolean; marketing?: boolean; birthDate?: string; email?: string; ref?: string; qr?: string; socialTicket?: string; password?: string } & Partial<LegalSignature>): Promise<{ token: string; referral?: ReferralResult }>;
  /** Logare cu Apple / Google: intră direct dacă contul e legat, altfel cere telefonul (tichet pentru completare). */
  socialSignIn(input: { provider: 'apple' | 'google'; idToken: string; nonce?: string; name?: string }): Promise<{ token?: string; needsPhone?: boolean; ticket?: string; email?: string | null; name?: string }>;
  socialComplete(input: { ticket: string; phone: string; name: string; lang: string; acceptTerms: boolean; marketing?: boolean; birthDate?: string; ref?: string; qr?: string } & Partial<LegalSignature>): Promise<{ token: string; referral?: ReferralResult }>;
  /** Intrarea cu e-mail (sau telefon) și parolă. Erori precise: `no_account_email` / `no_account_phone`, `no_password`, `password_incorrect` (cu `attemptsLeft`), `login_locked` (cu `minutes`). */
  passwordLogin(input: { identifier: string; password: string }): Promise<{ token: string }>;
  /** „Am uitat parola”: codul pleacă pe e-mailul contului, dacă există contul (răspunsul e mereu la fel). */
  forgotPassword(input: { identifier: string; captcha?: string }, lang: string): Promise<{ ok: true; devCode?: string; channel?: 'email' | 'sms' | 'both'; sentTo?: string }>;
  /** Codul primit + parola nouă: celelalte dispozitive ies din cont, iar clientul intră. */
  resetPassword(input: { identifier: string; code: string; password: string; acceptTerms?: boolean; lang?: string }): Promise<{ token: string }>;
  /** Pune prima parolă sau o schimbă (cu parola de acum sau cu un cod proaspăt de pe e-mail). */
  setPassword(token: string, input: { password: string; current?: string; code?: string }): Promise<void>;
  /** Codul pentru schimbarea parolei, pe e-mailul contului. */
  passwordCode(token: string, lang: string): Promise<{ channel: 'email' | 'sms'; sentTo: string; devCode?: string }>;
  /** `version`: versiunea documentului, trimisă înapoi la semnare. */
  getLegal(doc: 'terms' | 'privacy', lang: string): Promise<{ title: string; body: string; updatedAt: string | null; version?: string; translated?: boolean }>;
  /** Semnarea termenilor și a politicii din cont (cont vechi sau documente actualizate). */
  signLegal(token: string, input: LegalSignature & { lang: string }): Promise<void>;
  exportMe(token: string): Promise<unknown>;
  deleteMe(token: string): Promise<void>;
  logout(token: string): Promise<void>;
  me(token: string): Promise<Me>;
  updateMe(
    token: string,
    patch: Partial<Pick<Me, 'name' | 'email' | 'lang' | 'birthDate'>> & { marketing?: Partial<Me['marketing']> },
  ): Promise<Me>;

  // Poza de profil și TAF Identity. `uri` = poza locală aleasă de pe telefon.
  setProfilePhoto(token: string, uri: string): Promise<{ photoUrl: string }>;
  removeProfilePhoto(token: string): Promise<void>;
  getIdentity(token: string): Promise<Identity>;
  getReferrals(token: string): Promise<Referrals>;
  /** Tombola săptămânii; cu token-ul clientului, și dacă e înscris și premiile câștigate. */
  getRaffle(token: string | null | undefined, lang: string): Promise<Raffle>;
  /** Deblochează reducerea „Urmărește-ne pe rețele” (o singură dată pe cont). */
  claimSocialPromo(token: string): Promise<{ claimed: boolean; already: boolean; bonus: Bonus | null }>;
  getSubscriptions(token: string): Promise<{ plans: Plan[]; subscriptions: Subscription[] }>;
  saveIdentityNote(token: string, note: string): Promise<Identity>;
  addIdentityPhoto(token: string, uri: string): Promise<IdentityPhoto>;
  removeIdentityPhoto(token: string, id: string): Promise<void>;
  /** Poza tunsorii recomandate de consilier, salvată în TAF Identity. */
  saveStyleToIdentity(token: string, key: string): Promise<IdentityPhoto>;

  // Carduri cadou (plata la salon) și pozele înainte/după puse de frizer.
  getGiftCards(token: string, lang?: string): Promise<GiftCards>;
  buyGiftCard(token: string, input: { amount: number; recipientName: string; recipientPhone?: string; message?: string; promoCode?: string }): Promise<{ id: string }>;
  /** Prețul cu un cod de reducere pentru cardul cadou. */
  quoteGiftPromo(code: string, amount: number): Promise<GiftPromoQuote>;
  cancelGiftCard(token: string, id: string): Promise<void>;
  /** Adresa paginii de plată online (Stripe). */
  payGiftCard(token: string, id: string): Promise<{ url: string }>;
  getBeforeAfter(token: string): Promise<BeforeAfter[]>;
  /** Clientul nu mai vrea ca perechea să fie arătată altor clienți (consilierul AI). */
  hideBeforeAfterExample(token: string, id: string): Promise<void>;

  listBookings(token: string): Promise<Booking[]>;
  createBooking(
    token: string,
    input: { serviceId: string; extraServiceIds?: string[]; barberId: string | null; locationId?: string | null; start: string; note?: string },
  ): Promise<Booking>;
  cancelBooking(token: string, id: string): Promise<Booking>;
  /** Adaugă un serviciu la o programare viitoare (dacă frizerul are timp după) sau îl scoate. */
  /** „Mută programarea”: altă zi sau oră, la același frizer și pentru același serviciu. */
  moveBooking(token: string, id: string, start: string): Promise<Booking>;
  addBookingExtra(token: string, id: string, serviceId: string): Promise<Booking>;
  removeBookingExtra(token: string, id: string, extraId: string): Promise<Booking>;
  /** Mesaj către frizer despre programare, cu „întârzii `minutes` min” opțional (5, 10, 15, 20 sau 30). */
  reportLate(token: string, id: string, minutes: number | null, note?: string): Promise<Booking>;
  /** Ce versiune a aplicației cere salonul (ecranul „Actualizare disponibilă / obligatorie”). */
  getAppVersion(): Promise<AppVersionInfo>;
  /** Lista de așteptare: înscrierile clientului, înscriere când ziua e plină, scoatere. */
  getWaitlist(token: string): Promise<WaitlistEntry[]>;
  joinWaitlist(token: string, input: { serviceId: string; barberId: string | null; locationId?: string | null; day: string; part: DayPart }): Promise<WaitlistEntry>;
  leaveWaitlist(token: string, id: string): Promise<void>;
  registerPushToken(token: string, pushToken: string, platform: string): Promise<void>;
  /** La ieșirea din cont: telefonul nu mai primește notificările clientului. */
  unregisterPushToken(token: string, pushToken: string): Promise<void>;
  /** „Ești lângă salon”: zonele urmărite (locațiile cu coordonate) și anunțul că telefonul a intrat într-una. */
  getNearby(): Promise<NearbyConfig>;
  nearbyEnter(token: string, locationId: string): Promise<{ sent: boolean }>;

  // Magazin: plata la ridicare din salon.
  getProducts(): Promise<Product[]>;
  listOrders(token: string): Promise<Order[]>;
  createOrder(token: string, input: { items: Array<{ productId: string; qty: number }>; note?: string }): Promise<Order>;
  cancelOrder(token: string, id: string): Promise<Order>;
  payOrder(token: string, id: string): Promise<{ url: string }>;
  payBooking(token: string, id: string): Promise<{ url: string }>;
  /** Cumpără online un abonament (se activează după plată; `recurring` = se plătește singur la fiecare perioadă). */
  paySubscription(token: string, planId: string): Promise<{ url: string; recurring?: boolean }>;
  /** Abonamentul personalizat: setările, prețul unei combinații și plata (`autoRenew` = retragere automată lunară de pe card). */
  getCustomSub(): Promise<CustomSubConfig>;
  /** `barberId`: prețurile frizerului ales (abonamentul e valabil la el). */
  quoteCustomSub(items: CustomSubItem[], barberId?: string | null): Promise<CustomSubQuote>;
  payCustomSub(token: string, items: CustomSubItem[], autoRenew: boolean, barberId?: string | null): Promise<{ url: string; recurring?: boolean }>;
  customSubHint(token: string): Promise<CustomSubHint | null>;
  /** Oprește sau pornește reînnoirea automată; pornită după ce s-a încheiat, întoarce pagina de plată (`url`). */
  setSubscriptionRenewal(token: string, id: string, on: boolean): Promise<{ ok: true; on: boolean; url?: string }>;
  /** „Schimbă cardul” pentru plățile automate: pagina Stripe. */
  changeSubscriptionCard(token: string): Promise<{ url: string }>;
  /** Clientul din cont a deschis aplicația dintr-un cod QR de campanie. */
  qrOpen(token: string, code: string): Promise<{ ok: true }>;
  /** Asistentul: istoricul conversației → răspunsul și, poate, o programare propusă. */
  assistant(input: { messages: AssistantMsg[]; lang: string }, token?: string | null): Promise<{ reply: string; proposal?: AssistantProposal }>;
  /** Înregistrarea vocală (fișier local) → text. */
  assistantVoice(uri: string, lang: string, token?: string | null): Promise<{ text: string }>;
  /** Consilierul de tunsori: poza (fișier local, nu se păstrează pe server) → 2-3 servicii potrivite ale salonului. */
  advisor(uri: string, lang: string, token: string): Promise<AdvisorResult>;
}

/** Semnătura de la termeni și politică: numele scris și versiunile documentelor citite. */
export type LegalSignature = { signature: string; termsVersion: string; privacyVersion: string };

/** Eroare de la server, cu codul lui (ex. `slot_unavailable`). */
export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
    /** Amănunte trimise de server lângă cod (ex. `minutes`, `attemptsLeft`, `seconds`), pentru un mesaj precis. */
    public data: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

/** O tunsoare recomandată de consilier (din lista fixă a serverului), cu poza ei de exemplu. */
export type NextFree = { serviceId: string; barberId: string; start: string; membersOnly: boolean };

export type AdvisorStyle = {
  key: string;
  name: string;
  reason: string;
  /** Ce să-i spună clientul frizerului. */
  ask: string;
  /** Poza de exemplu, generată cu AI (o dată pentru fiecare tunsoare). */
  imageUrl: string;
  /** Serviciul salonului la care se programează pentru tunsoarea asta (null = alege el la programare). */
  service: { id: string; name: string; price: number; durationMin: number } | null;
  /** Poze înainte/după reale ale serviciului (doar cele arătate ca exemplu, cu acordul clientului). */
  examples: Array<{ before: string; after: string }>;
};
export type AdvisorResult = { summary: string; styles: AdvisorStyle[]; left: number };

export type AssistantMsg = { role: 'user' | 'assistant'; content: string };
export type AssistantProposal = {
  serviceId: string;
  barberId: string;
  locationId?: string | null;
  start: string;
  serviceName: string;
  barberName: string;
  locationName?: string | null;
  price: number;
  when: string;
};
