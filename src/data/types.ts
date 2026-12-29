// Formele datelor, la fel ca în răspunsurile serverului nostru (backend/src/db.ts).

export type Service = {
  id: string;
  name: string;
  description: string;
  price: number; // lei
  durationMin: number;
  color: string;
  imageUrl?: string | null;
  /** Îl văd doar membrii TAF Club (serverul îl trimite doar lor). */
  membersOnly?: boolean;
  /** „Extra fără timp” (ex. Spălat, Ceară pe față): se adaugă la o programare, are preț, nu adaugă minute. */
  addon?: boolean;
  /** Reducerea din bannerul activ (ex. -15%); prețurile din aplicație o includ deja. */
  offer?: { percent: number; until: string | null };
  /** Pachetul de sezon (ex. Experiența TAF): doar cu voucherul pachetului, în zilele astea (YYYY-MM-DD). */
  giftPackage?: boolean;
  packageWindow?: { from: string; until: string | null };
  /** Pachetul se vinde acum, dar clientul nu are voucherul: îl vede cu prețul de cumpărare (lei), fără programare. */
  packageBuy?: { price: number; value: number };
};

export type Barber = {
  id: string;
  name: string;
  /** Rangul (Barber, Senior Barber, Master Barber...). */
  role: string;
  nickname?: string;
  bio?: string;
  initials: string;
  photoUrl?: string | null;
  serviceIds?: string[];
  /** Prețuri proprii (lei) pe serviciu, doar unde diferă de prețul standard. */
  prices?: Record<string, number>;
  /** Durate proprii (minute) pe serviciu, doar unde diferă de durata standard. */
  durations?: Record<string, number>;
  /** Locația în care lucrează (un frizer lucrează într-o singură locație). */
  locationId?: string | null;
  /** Albumul cu lucrări (pozele cu tunsorile făcute), cele mai noi întâi. */
  album?: AlbumPhoto[];
};

/** O poză din albumul cu lucrări al unui frizer; `url` e /v1/media/... */
export type AlbumPhoto = { id: string; url: string };

/** O locație a salonului: clientul o alege la primul pas al programării. */
export type Location = {
  id: string;
  name: string;
  address: string;
  /** Gol = telefonul salonului. */
  phone: string;
  photoUrl?: string | null;
};

export type Slot = {
  start: string; // ISO datetime
  barberId: string;
  /** Oră „Doar membri TAF Club”: o primesc doar membrii (și echipa). */
  membersOnly?: boolean;
};

// requested = cerere trimisă, în așteptarea confirmării salonului (când programările cer aprobare).
export type BookingStatus = 'requested' | 'confirmed' | 'cancelled' | 'completed' | 'no_show';

/** Serviciu adăugat la aceeași programare (ex. Vopsit barbă); timpul și prețul lui sunt incluse în end și price. */
export type BookingExtra = { id: string; serviceId: string; name: string; durationMin: number; price: number; addon?: boolean };

export type Booking = {
  id: string;
  serviceId: string;
  extras?: BookingExtra[];
  barberId: string;
  start: string; // ISO datetime
  end?: string;
  price?: number;
  status: BookingStatus;
  serviceName?: string;
  barberName?: string;
  locationId?: string | null;
  locationName?: string | null;
  payment?: 'paid' | 'subscription' | null;
  paidAmount?: number | null;
  onlinePaid?: number | null; // plătită cu cardul din aplicație
  onlineRefunded?: boolean;
  onlineCredited?: boolean; // anulată: plata a rămas sold în contul clientului
  payDue?: number | null; // echipa a cerut plata în aplicație: suma de plătit acum (null = nimic de plătit)
  requestOutcome?: 'accepted' | 'refused' | 'expired' | null;
  refuseReason?: string | null;
  /** „Întârzii”: clientul a anunțat echipa că ajunge cu atâtea minute mai târziu. */
  lateMin?: number | null;
  lateNote?: string | null;
  lateAt?: string | null;
};

/** Versiunea cerută de salon pentru fiecare platformă (gol = nu cere nimic) și linkul spre magazin. */
export type AppVersionInfo = {
  ios: { min: string; latest: string; url: string };
  android: { min: string; latest: string; url: string };
  message: string;
};

/** Intervalul din zi pentru lista de așteptare. */
export type DayPart = 'any' | 'morning' | 'afternoon' | 'evening';

/** O înscriere pe lista de așteptare („Anunță-mă dacă se eliberează un loc”). */
export type WaitlistEntry = {
  id: string;
  serviceId: string;
  serviceName: string;
  barberId: string | null; // null = orice frizer
  barberName: string | null;
  locationId?: string | null; // „orice frizer” din această locație
  day: string; // AAAA-LL-ZZ
  part: DayPart;
  // waiting = încă nimic; notified = a primit mesaj; booked = s-a programat; expired = ziua a trecut; removed = scos
  status: 'waiting' | 'notified' | 'booked' | 'expired' | 'removed';
  notifyCount: number;
  maxNotices: number;
  active: boolean; // încă poate primi mesaj
  lastSlot: string | null;
  createdAt: string;
};

export type Me = {
  id: string;
  phone: string;
  name: string;
  email: string | null;
  lang: string;
  marketing: { sms: boolean; email: boolean; push: boolean };
  birthDate?: string | null; // AAAA-LL-ZZ
  photoUrl?: string | null;
  /** Contul are o parolă (pe lângă intrarea cu cod). */
  hasPassword?: boolean;
  /** Trebuie să citească și să semneze termenii și politica (cont vechi sau documente actualizate). */
  legalPending?: boolean;
  /** Și-a deblocat deja reducerea „Urmărește-ne pe rețele” (o singură dată pe cont). */
  socialPromoClaimed?: boolean;
  /** Sold din plăți cu cardul ale unor programări anulate (lei); se folosește singur la următoarea programare. */
  credit?: number;
};

/** O poză din TAF Identity. `addedBy` apare doar la pozele urcate de echipă. */
export type IdentityPhoto = { id: string; url: string; caption: string; createdAt?: string; addedBy?: string | null };
export type Bonus = {
  id: string;
  title: string;
  kind: 'percent' | 'amount' | 'free' | 'other';
  value: number | null;
  source: 'manual' | 'referral';
  status: 'active' | 'used' | 'expired';
  expiresAt: string | null;
  createdAt: string;
  usedAt: string | null;
  referralName?: string | null;
};
export type Plan = { id: string; name: string; description: string; price: number; periodDays: number; cuts: number | null; serviceIds: string[]; sort?: number; active?: boolean; photoUrl?: string | null };
export type Subscription = {
  id: string;
  planId: string | null;
  name: string;
  price: number;
  cutsTotal: number | null;
  cutsUsed: number;
  cutsLeft: number | null;
  serviceIds: string[];
  startsAt: string;
  endsAt: string;
  state: 'active' | 'upcoming' | 'expired' | 'used_up' | 'cancelled';
  createdAt: string;
  cancelledAt: string | null;
  note?: string;
  createdByName?: string | null;
  /** Plata automată cu cardul: null = plătit la salon sau o singură dată. `at` = următoarea plată; `ended` = abonamentul Stripe s-a încheiat. */
  renewal?: { on: boolean; at: string | null; price: number; failed: boolean; ended: boolean } | null;
  /** Clientul poate porni reînnoirea automată (plata online pornită, planul încă de vânzare). */
  renewable?: boolean;
  /** Abonament personalizat: serviciile alese, de câte ori și câte s-au folosit. null = abonament obișnuit. */
  items?: Array<{ serviceId: string; qty: number; used: number }> | null;
};
/** Abonamentul personalizat: reducerea (%) după numărul de vizite (`discounts['3'] = 10`), limitele și serviciile care pot intra (gol = toate). */
export type CustomSubConfig = { enabled: boolean; discounts: Record<string, number>; minVisits: number; maxVisits: number; periodDays: number; serviceIds: string[] };
export type CustomSubItem = { serviceId: string; qty: number };
/** Sugestia pentru clienții fideli: vizitele din ultimele 30 de zile și cât ar fi economisit cu abonament. */
export type CustomSubHint = { visits: number; items: CustomSubItem[]; fullPrice: number; price: number; save: number; discount: number };
export type CustomSubQuote = { items: Array<CustomSubItem & { name: string; price: number }>; visits: number; discount: number; fullPrice: number; price: number; periodDays: number };
export type Referrals = { enabled: boolean; code: string; referred: number; reward: string | null; welcome?: string | null; bonuses: Bonus[] };
/** Tombola săptămânii: premiile, ultimii câștigători și (cu cont) dacă ești înscris și ce ai câștigat. */
export type RaffleWin = { id: string; week: string; prize: string; drawnAt: string; status: 'active' | 'used' | 'expired'; expiresAt: string | null };
export type Raffle =
  | { enabled: false; wins?: RaffleWin[] }
  | {
      enabled: true;
      prizes: string[];
      winnersPerWeek: number;
      week: string;
      weekEnd: string;
      validDays: number;
      winners: Array<{ week: string; prize: string; name: string }>;
      rulesUrl: string;
      entered?: boolean;
      visits?: number;
      wins?: RaffleWin[];
    };
export type Identity = { note: string; photos: IdentityPhoto[]; staffPhotos?: IdentityPhoto[] };

export type Business = {
  name: string;
  tagline: string;
  description?: string;
  address: string;
  phone: string;
  website: string;
  instagram: string;
  facebook?: string;
  tiktok?: string;
  youtube?: string;
  snapchat?: string;
  x?: string;
  googleRating?: number | null;
  googleReviews?: number | null;
  cancelHours?: number;
  /** Mutarea din aplicație: până cu atâtea ore înainte (Setări → Reguli de programare). */
  moveHours?: number;
  maxDaysAhead?: number; // cu câte zile înainte se poate programa (Setări → Reguli de programare)
  cancellationPolicy?: string;
  // 0 = duminică ... 6 = sâmbătă; null = închis
  hours: Array<{ open: string; close: string } | null>;
  /** Zile (AAAA-LL-ZZ) închise de obicei în care lucrează totuși cineva (program pe zile din panou, ex. o duminică). */
  openDays?: string[];
  appearance?: Appearance;
  onlinePayments?: boolean; // plata cu cardul în aplicație (NETOPIA sau Stripe) e pornită
  autoRenewPay?: boolean; // retragerea automată lunară de pe card e posibilă (doar cu Stripe; cu NETOPIA clientul plătește singur în fiecare lună)
  /** Consilierul AI de tunsori e pornit în panou (cardul „Ce tunsoare mi se potrivește?”). */
  advisor?: boolean;
  /** Versiunea pozelor de tunsori (se schimbă când sunt refăcute sau înlocuite din panou). */
  styleV?: number;
  otpSms?: boolean; // codul de intrare poate fi cerut și prin SMS
  /** Cheia Turnstile: verificarea „nu sunt robot” înainte de trimiterea unui cod (null = oprită). */
  captchaSiteKey?: string | null;
  // Logare cu Apple / Google (Google apare doar cu id-urile de client OAuth puse pe server).
  social?: { apple: boolean; google: { iosClientId: string | null; androidClientId: string | null; webClientId: string | null } | null };
  requireApproval?: boolean; // programările din aplicație intră ca cereri, confirmate de salon
  approvalBarberIds?: string[]; // doar la acești frizeri (listă goală = la toți)
  /** Promo „Urmărește-ne pe rețele și deblochezi X% reducere” (null = oprit în panou). */
  socialPromo?: SocialPromo | null;
  /** Linkul de recenzii Google (Panou → Marketing → Automatizări → Linkuri); null = nepus. */
  googleReviewUrl?: string | null;
  /** Statisticile anonime din aplicație sunt pornite în panou (aplicația îl întreabă pe client dacă e de acord). */
  analytics?: boolean;
  /** Decorul de Crăciun din panou (Aspect aplicație), doar în perioada aleasă; null = fără decor. */
  decor?: { hat: boolean; snow: boolean; message: string | null } | null;
};

export type SocialLinks = { facebook: string | null; instagram: string | null; tiktok: string | null };
export type SocialPromo = { percent: number; validDays: number | null; requireTaps: boolean; links: SocialLinks };

export type Appearance = {
  accent: string;
  background?: string;
  logoUrl: string | null;
  title: string;
  welcome: { ro: string; en: string; fr: string; ar?: string };
  buttonText?: string | null;
  text?: string;
  muted?: string;
  card?: string | null;
  backgroundImage?: string | null;
  backgroundDim?: number;
};

export type Promo = {
  id: string;
  kicker: string;
  title: string;
  text: string;
  cta: string;
  icon: 'pricetag' | 'flame' | 'school' | 'bag-handle' | 'cut' | 'sparkles' | 'star' | 'diamond' | 'gift' | 'water' | 'hourglass' | 'trophy' | 'people' | 'ribbon' | 'flash' | 'heart';
  imageUrl?: string | null; // poză de fundal a bannerului
  color?: string | null; // culoarea bannerului; null = alternativ culoarea principală / închis
  popup?: boolean; // campania de sezon: apare și ca pop-up la intrarea în aplicație (o dată pe campanie)
  theme?: string; // campania de sezon: christmas, easter, valentine, fathers, custom
  // ce face butonul
  action: { type: 'service'; serviceId: string } | { type: 'url'; url: string } | { type: 'shop'; productId: string | null } | { type: 'book' } | { type: 'custom_sub' } | { type: 'gift_card' };
};

export type Product = {
  id: string;
  name: string;
  description: string;
  price: number;
  imageUrl: string | null;
  stock: number | null; // null = fără limită
};

export type OrderStatus = 'new' | 'ready' | 'picked_up' | 'cancelled';
export type Order = {
  id: string;
  code: string; // codul spus la ridicare
  status: OrderStatus;
  total: number;
  note: string;
  paidAt?: string | null;
  payMethod?: string | null; // cash | card | transfer | online
  onlineStatus?: 'paid' | 'refunded' | 'to_refund' | null; // plata online: returnată pe card după anulare
  createdAt: string;
  items: Array<{ productId: string; name: string; price: number; qty: number }>;
};

export type GiftCard = {
  id: string;
  code: string | null; // apare după ce cardul e plătit la salon
  amount: number;
  balance: number;
  recipientName: string;
  recipientPhone: string | null;
  message: string;
  status: 'pending' | 'active' | 'used' | 'cancelled' | 'expired';
  paidAt: string | null;
  payMethod?: string | null;
  expiresAt: string | null;
  createdAt: string;
  buyerName?: string | null;
  /** Cât s-a plătit (mai puțin decât valoarea dacă s-a folosit un cod de reducere). */
  price?: number;
  promoCode?: string | null;
  packageName?: string | null;
  packageItems?: string | null;
  validFrom?: string | null;
};
/** Prețul cardului cadou cu un cod de reducere. */
export type GiftPromoQuote = { code: string; amount: number; discount: number; price: number };
/** Campania de sezon a cardului cadou (ex. Crăciun), setată din panou; null = nu e în desfășurare. */
export type GiftSeason = { kicker: string; title: string; text: string; cta: string; wish: string; imageUrl: string | null; amount?: number | null; packageName?: string; packageItems?: string; packagePrice?: number | null };
export type GiftCards = { enabled: boolean; amounts: number[]; validMonths: number; season?: GiftSeason | null; bought: GiftCard[]; received: GiftCard[] };
export type BeforeAfter = { id: string; before: string; after: string; barberName: string | null; createdAt: string; showExample?: boolean };
