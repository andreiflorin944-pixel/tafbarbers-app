import { useEffect, useRef, useState } from 'react';
import { api, getToken, setToken, setUnauthorizedHandler, type Me } from './api';
import { Field, TopSlot, useAction } from './ui';
import { CalendarPage } from './pages/Calendar';
import { ClientsPage } from './pages/Clients';
import { ClientCleanupPage } from './pages/ClientCleanup';
import { ServicesPage } from './pages/Services';
import { BarbersPage } from './pages/Barbers';
import { TimeOffPage } from './pages/TimeOff';
import { PromosPage } from './pages/Promos';
import { SeasonCampaignPage } from './pages/SeasonCampaign';
import { GiftPromosPage } from './pages/GiftPromos';
import { RafflePage } from './pages/Raffle';
import { CampaignsPage } from './pages/Campaigns';
import { AccountPage, SettingsPage } from './pages/Settings';
import { LegalPage } from './pages/Legal';
import { AppearancePage } from './pages/Appearance';
import { ShopPage } from './pages/Shop';
import { ReferralsPage } from './pages/Referrals';
import { SubscriptionsPage } from './pages/Subscriptions';
import { BirthdaysPage } from './pages/Birthdays';
import { SocialPromoPage } from './pages/SocialPromo';
import { DashboardPage } from './pages/Dashboard';
import { ReportsPage } from './pages/Reports';
import { NotificationsPage } from './pages/Notifications';
import { GiftCardsPage } from './pages/GiftCards';
import { PaymentsPage } from './pages/Payments';
import { StockPage } from './pages/Stock';
import { NotesPage } from './pages/Notes';
import { SocialPage } from './pages/Social';
import { QrCodesPage } from './pages/QrCodes';
import { TemplatesPage } from './pages/Templates';
import { WaitlistPage } from './pages/Waitlist';
import { AppsPage } from './pages/Apps';
import { WebsitePage } from './pages/Website';
import { BarberlyPage } from './pages/Barberly';
import { DuplicatesPage } from './pages/Duplicates';
import { AppAccountsPage } from './pages/AppAccounts';
import { RequestsBell } from './Requests';
import { InstallButton } from './Install';

const PAGES = [
  { key: 'calendar', label: 'Calendar', show: () => true, el: CalendarPage },
  { key: 'dashboard', label: 'Tablou de bord', show: (m: Me) => m.permissions.reports, el: DashboardPage },
  { key: 'reports', label: 'Rapoarte', show: (m: Me) => m.permissions.reports, el: ReportsPage },
  { key: 'waitlist', label: 'Listă de așteptare', show: () => true, el: WaitlistPage },
  { key: 'notes', label: 'Notițe echipă', show: () => true, el: NotesPage },
  { key: 'clients', label: 'Clienți', show: (m: Me) => m.permissions.clients, el: ClientsPage },
  { key: 'clients-cleanup', label: 'Curățenie conturi', show: (m: Me) => m.owner, el: ClientCleanupPage },
  { key: 'clients-duplicates', label: 'Posibile duplicate', show: (m: Me) => m.owner, el: DuplicatesPage },
  { key: 'clients-app-check', label: 'Verificare conturi aplicație', show: (m: Me) => m.owner, el: AppAccountsPage },
  { key: 'services', label: 'Servicii', show: (m: Me) => m.owner, el: ServicesPage },
  { key: 'barbers', label: 'Frizeri și program', show: (m: Me) => m.owner, el: BarbersPage },
  { key: 'shop', label: 'Magazin', show: (m: Me) => m.owner || m.permissions.shop, el: ShopPage },
  { key: 'stock', label: 'Stoc și NIR', show: (m: Me) => m.owner || m.permissions.shop, el: StockPage },
  { key: 'subscriptions', label: 'Abonamente', show: (m: Me) => m.owner, el: SubscriptionsPage },
  { key: 'giftcards', label: 'Carduri cadou și vouchere', show: (m: Me) => m.permissions.bookings_manage, el: GiftCardsPage },
  { key: 'payments', label: 'Plăți online', show: (m: Me) => m.owner || m.permissions.stats, el: PaymentsPage },
  { key: 'birthdays', label: 'Zile de naștere', show: (m: Me) => m.owner, el: BirthdaysPage },
  { key: 'referrals', label: 'Recomandări și bonusuri', show: (m: Me) => m.owner, el: ReferralsPage },
  { key: 'socialpromo', label: 'Promo rețele sociale', show: (m: Me) => m.owner, el: SocialPromoPage },
  { key: 'timeoff', label: 'Pauze și concedii', show: (m: Me) => m.permissions.timeoff, el: TimeOffPage },
  { key: 'apps', label: 'Aplicații iOS și Android', show: (m: Me) => m.owner, el: AppsPage },
  { key: 'website', label: 'Site web', show: (m: Me) => m.owner, el: WebsitePage },
  { key: 'barberly', label: 'Programări din Barberly', show: (m: Me) => m.owner, el: BarberlyPage },
  { key: 'appearance', label: 'Aspect aplicație', show: (m: Me) => m.owner, el: AppearancePage },
  { key: 'promos', label: 'Bannere aplicație', show: (m: Me) => m.owner, el: PromosPage },
  { key: 'season', label: 'Campanie de sezon', show: (m: Me) => m.owner, el: SeasonCampaignPage },
  { key: 'giftpromos', label: 'Coduri reducere card cadou', show: (m: Me) => m.owner, el: GiftPromosPage },
  { key: 'raffle', label: 'Tombola săptămânii', show: (m: Me) => m.owner, el: RafflePage },
  { key: 'campaigns', label: 'Campanii', show: (m: Me) => m.owner, el: CampaignsPage },
  { key: 'social', label: 'Postări pe rețele', show: (m: Me) => m.owner, el: SocialPage },
  { key: 'qr', label: 'Coduri QR', show: (m: Me) => m.owner, el: QrCodesPage },
  { key: 'legal', label: 'Regulamente și GDPR', show: (m: Me) => m.owner, el: LegalPage },
  { key: 'notifications', label: 'Notificări', show: (m: Me) => m.owner, el: NotificationsPage },
  { key: 'templates', label: 'Șabloane de mesaje', show: (m: Me) => m.owner, el: TemplatesPage },
  { key: 'settings', label: 'Setări', show: (m: Me) => m.owner, el: SettingsPage },
  { key: 'account', label: 'Contul meu', show: () => true, el: AccountPage },
];

// Adresele vechi ale contului (#/settings/parola, poza, sesiuni) duc acum la „Contul meu”.
const redirectOld = () => {
  const m = location.hash.match(/^#\/?settings\/(parola|poza|sesiuni)\b/);
  if (m) location.replace(`#/account/${m[1]}`);
};
redirectOld();

const pageFromHash = () => location.hash.replace(/^#\/?/, '').split('?')[0].split('/')[0] || 'calendar';
const hashNow = () => location.hash.replace(/^#\/?/, '').split('?')[0];

type NavItem = { label: string; to: string };
type NavGroup = { title?: string; items: NavItem[] };
type NavSection = { key: string; label: string; icon: string; groups: NavGroup[] };

// Iconițe simple (contur, 24×24), ca să nu depindem de o bibliotecă.
const ICONS: Record<string, string> = {
  business: 'M3 7h18v13H3zM8 7V4h8v3M3 12h18',
  work: 'M4 5h16v15H4zM4 10h16M9 3v4M15 3v4',
  pay: 'M3 6h18v12H3zM3 10h18M7 15h4',
  clients: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 12 0v1M17 11a3 3 0 1 0 0-6M22 21v-1a5 5 0 0 0-4-4.9',
  marketing: 'M3 11v2a1 1 0 0 0 1 1h3l6 5V5L7 10H4a1 1 0 0 0-1 1zM17 8a5 5 0 0 1 0 8',
  notify: 'M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4',
  apps: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  shop: 'M5 8h14l-1 12H6zM9 8V6a3 3 0 0 1 6 0v2',
  reports: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.8 1.2V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.8-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3.2 14H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.2-2.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 3.2V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.8 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.8H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h11',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  chevron: 'M6 9l6 6 6-6',
};
function Icon({ name, size = 22 }: { name: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={ICONS[name]} />
    </svg>
  );
}

// Meniul compact, grupat ca în Barberly: o iconiță pe domeniu, iar la click se deschide lista cu subramuri.
// Regula: fiecare pagină apare o singură dată în meniu (fără dubluri între secțiuni). Rapoartele stau la Rapoarte,
// datele salonului la Setări, iar contul tău (parolă, poză, deconectare) la avatarul din dreapta sus.
const NAV: NavSection[] = [
  {
    key: 'work',
    label: 'Calendar',
    icon: 'work',
    groups: [
      {
        items: [
          { label: 'Calendarul zilei', to: 'calendar' },
          { label: 'Lista programărilor', to: 'reports/bookings' },
          { label: 'Rezervări viitoare', to: 'reports/upcoming' },
          { label: 'Listă de așteptare', to: 'waitlist' },
          { label: 'Notițe echipă', to: 'notes' },
        ],
      },
    ],
  },
  {
    key: 'clients',
    label: 'Clienți',
    icon: 'clients',
    groups: [
      { items: [{ label: 'Lista clienților (import / export)', to: 'clients' }, { label: 'Posibile duplicate', to: 'clients-duplicates' }, { label: 'Verificare conturi aplicație', to: 'clients-app-check' }, { label: 'Curățenie conturi', to: 'clients-cleanup' }] },
      { title: 'Analize', items: [{ label: 'Clienți TOP-100', to: 'reports/top100' }, { label: 'Păstrarea clienților', to: 'reports/retention' }, { label: 'Clienți noi vs. care revin', to: 'reports/new-returning' }] },
    ],
  },
  {
    key: 'pay',
    label: 'Plăți',
    icon: 'pay',
    groups: [
      { title: 'Încasări', items: [{ label: 'Registrul de încasări', to: 'reports/register' }, { label: 'Toate plățile', to: 'reports/payments' }, { label: 'Plăți pe frizer', to: 'reports/payments-member' }, { label: 'Bacșișuri', to: 'reports/tips-member' }] },
      { title: 'Online și cadouri', items: [{ label: 'Plăți online (Stripe)', to: 'payments' }, { label: 'Carduri cadou și vouchere', to: 'giftcards' }] },
    ],
  },
  {
    key: 'shop',
    label: 'Magazin',
    icon: 'shop',
    groups: [
      { items: [{ label: 'Produse și comenzi', to: 'shop' }] },
      { title: 'Stoc', items: [{ label: 'NIR (intrări de marfă)', to: 'stock/nir' }, { label: 'Ieșire din stoc', to: 'stock/iesire' }, { label: 'Situația stocului', to: 'stock/situatie' }, { label: 'Fișa de magazie', to: 'stock/fisa' }] },
    ],
  },
  {
    key: 'marketing',
    label: 'Marketing',
    icon: 'marketing',
    groups: [
      { items: [{ label: 'Campanii (SMS, e-mail, push)', to: 'campaigns' }, { label: 'Postări Facebook, Instagram, TikTok', to: 'social' }, { label: 'Campanie de sezon (Crăciun, Paște…)', to: 'season' }, { label: 'Coduri reducere card cadou', to: 'giftpromos' }, { label: 'Bannere în aplicație', to: 'promos' }, { label: 'Coduri QR pentru campanii', to: 'qr' }, { label: 'Ne urmărești? 50% reducere (rețele sociale)', to: 'socialpromo' }] },
      { title: 'Automatizări', items: [{ label: 'Ne e dor de tine', to: 'notifications/dor' }, { label: 'Ore libere azi', to: 'notifications/ore-libere' }, { label: 'Lângă salon', to: 'notifications/langa-salon' }, { label: 'Card cadou', to: 'notifications/card-cadou' }, { label: 'Recenzii Google', to: 'notifications/linkuri' }, { label: 'Zile de naștere', to: 'birthdays' }] },
      { title: 'Fidelizare', items: [{ label: 'Recomandări și bonusuri', to: 'referrals' }, { label: 'Tombola săptămânii', to: 'raffle' }] },
    ],
  },
  {
    key: 'reports',
    label: 'Rapoarte',
    icon: 'reports',
    groups: [
      { items: [{ label: 'Tablou de bord', to: 'dashboard' }, { label: 'Raportul zilei', to: 'reports/day' }] },
      { title: 'Vânzări', items: [{ label: 'Vânzări pe frizer', to: 'reports/sales-barber' }, { label: 'Vânzări pe servicii', to: 'reports/sales-service' }, { label: 'Extra fără timp', to: 'reports/sales-addons' }] },
      { title: 'Programări', items: [{ label: 'Rezervări pe frizer', to: 'reports/bookings-barber' }, { label: 'Anulări din partea echipei', to: 'reports/cancel-staff' }, { label: 'Anulări de către client', to: 'reports/cancel-client' }] },
      { items: [{ label: 'Toate rapoartele', to: 'reports' }] },
    ],
  },
  {
    key: 'business',
    label: 'Echipă și servicii',
    icon: 'business',
    groups: [
      { title: 'Echipa', items: [{ label: 'Frizeri, culori și ore de lucru', to: 'barbers' }, { label: 'Pauze, ore speciale și concedii', to: 'timeoff' }, { label: 'Utilizatori și drepturi', to: 'settings/echipa' }] },
      { title: 'Ce oferim', items: [{ label: 'Servicii și prețuri', to: 'services' }, { label: 'Abonamente', to: 'subscriptions' }] },
    ],
  },
  {
    key: 'notify',
    label: 'Notificări',
    icon: 'notify',
    groups: [{ items: [{ label: 'Ce se trimite și pe unde', to: 'notifications/canale' }, { label: 'Șabloane de mesaje', to: 'templates' }, { label: 'Mesaje trimise', to: 'settings/mesaje' }] }],
  },
  {
    key: 'apps',
    label: 'Aplicații și site',
    icon: 'apps',
    groups: [
      { title: 'Magazine și site', items: [{ label: 'Aplicații iOS și Android', to: 'apps' }, { label: 'Site web și rezervare online', to: 'website' }] },
      {
        title: 'Aplicația',
        items: [
          { label: 'Aspectul aplicației', to: 'appearance' },
          { label: 'Consilier AI de tunsori', to: 'settings/consilier' },
          { label: 'Butonul „Programează” și recenzii', to: 'notifications/linkuri' },
          { label: 'Erori din aplicație', to: 'settings/erori' },
        ],
      },
      { title: 'Mutarea din Barberly', items: [{ label: 'Programări din Barberly', to: 'barberly' }] },
    ],
  },
  {
    key: 'settings',
    label: 'Setări',
    icon: 'settings',
    groups: [
      { title: 'Salonul', items: [{ label: 'Datele salonului', to: 'settings/salon' }, { label: 'Locații', to: 'settings/locatii' }, { label: 'Datele firmei', to: 'settings/firma' }, { label: 'Reguli de programare', to: 'settings/reguli' }] },
      { title: 'Altele', items: [{ label: 'Plăți online (chei Stripe)', to: 'settings/plati' }, { label: 'Protecție anti-robot (coduri SMS)', to: 'settings/antirobot' }, { label: 'Traduceri (engleză, franceză)', to: 'settings/traduceri' }, { label: 'Regulamente și GDPR', to: 'legal' }] },
    ],
  },
];

// Bara laterală lată: domeniile grupate sub titluri mici, ca în machetă.
const AREAS: Array<{ title: string; keys: string[] }> = [
  { title: 'Activitate', keys: ['work', 'clients'] },
  { title: 'Afacere', keys: ['pay', 'shop', 'marketing', 'reports'] },
  { title: 'Administrare', keys: ['business', 'notify', 'apps', 'settings'] },
];

const THEME_KEY = 'taf-admin-theme';
function readTheme(): 'light' | 'dark' {
  try {
    return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [checked, setChecked] = useState(false);
  const [page, setPage] = useState(pageFromHash());
  const [hash, setHash] = useState(hashNow());
  const [flyout, setFlyout] = useState<string | null>(null);
  const [theme, setTheme] = useState(readTheme);
  // Cererile în așteptare (din clopoțel): bulina aurie de la Notificări.
  const [requests, setRequests] = useState(0);
  // Locul din bara de sus unde o pagină își pune titlul și comenzile (calendarul).
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setToken(null);
      setMe(null);
    });
    const onHash = () => {
      redirectOld();
      setPage(pageFromHash());
      setHash(hashNow());
      setFlyout(null);
    };
    window.addEventListener('hashchange', onHash);
    if (getToken()) {
      api<Me>('GET', '/admin/me')
        .then(setMe, () => setToken(null))
        .finally(() => setChecked(true));
    } else setChecked(true);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // fără stocare: tema rămâne doar pentru sesiunea asta
    }
  }, [theme]);

  useEffect(() => {
    if (!flyout) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setFlyout(null);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [flyout]);

  if (!checked) return null;
  if (!me) return <Login onIn={setMe} />;

  const visible = PAGES.filter((p) => p.show(me));
  const current = visible.find((p) => p.key === page) ?? visible[0];
  const Page = current.el;
  const allowed = new Set(visible.map((p) => p.key));
  // În meniu apare doar ce are conținut pentru contul ăsta: din Setări, echipa vede doar parola și deconectarea,
  // iar lista clienților doar cine vede datele de contact (fișa clientului se deschide în continuare din calendar).
  const inMenu = (to: string) => {
    const [base, sub] = to.split('/');
    if (!allowed.has(base)) return false;
    if (base === 'clients' && !me.owner) return me.permissions.contacts;
    return true;
  };
  const sections = NAV.map((s) => ({
    ...s,
    groups: s.groups.map((g) => ({ ...g, items: g.items.filter((i) => inMenu(i.to)) })).filter((g) => g.items.length),
  })).filter((s) => s.groups.length);
  // Secțiunea activă: cea care are exact adresa curentă, apoi cea cu același nume ca pagina, altfel prima care are pagina.
  const activeSection =
    sections.find((s) => s.groups.some((g) => g.items.some((i) => i.to === hash))) ??
    sections.find((s) => s.key === current.key && s.groups.some((g) => g.items.some((i) => i.to.split('/')[0] === current.key))) ??
    sections.find((s) => s.groups.some((g) => g.items.some((i) => i.to.split('/')[0] === current.key)));
  const open = sections.find((s) => s.key === flyout);
  const logout = async () => {
    await api('POST', '/admin/logout').catch(() => undefined);
    setToken(null);
    setMe(null);
  };

  const ordered = AREAS.map((a) => ({ ...a, items: a.keys.map((k) => sections.find((s) => s.key === k)).filter((s): s is (typeof sections)[number] => !!s) })).filter(
    (a) => a.items.length,
  );

  return (
    <div className="shell">
      <aside className="rail" aria-label="Meniu">
        <a className="rail-brand" href="#/calendar" title="TAF Barbers">
          <img src="/logo-taf.png" alt="" />
          <span>TAF Barbers</span>
        </a>
        <nav className="rail-nav">
          {ordered.map((a) => (
            <div key={a.title} className="rail-area">
              <div className="rail-area-title">{a.title}</div>
              {a.items.map((s) => (
                <button
                  key={s.key}
                  className={`rail-btn${activeSection?.key === s.key ? ' on' : ''}${flyout === s.key ? ' open' : ''}`}
                  onClick={() => setFlyout(flyout === s.key ? null : s.key)}
                  aria-expanded={flyout === s.key}
                  title={s.label}
                >
                  <span className="rail-ic">
                    <Icon name={s.icon} />
                    {s.key === 'notify' && requests ? <i className="rail-dot" aria-label={`${requests} cereri în așteptare`} /> : null}
                  </span>
                  <span>{s.label}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      {open ? (
        <>
          <div className="flyout-back" onClick={() => setFlyout(null)} />
          <div className="flyout" role="menu" aria-label={open.label}>
            <div className="flyout-title">{open.label}</div>
            {open.groups.map((g, i) => (
              <div key={i} className="flyout-group">
                {g.title ? <div className="flyout-sub">{g.title}</div> : null}
                {g.items.map((it) => (
                  <a key={it.to + it.label} href={`#/${it.to}`} className={it.to === hash ? 'on' : ''} onClick={() => setFlyout(null)} role="menuitem">
                    {it.label}
                  </a>
                ))}
              </div>
            ))}
          </div>
        </>
      ) : null}
      <main className="main">
        <div className="topbar">
          <div className="top-slot" ref={setSlot} />
          <span className="muted small crumb">
            {activeSection ? `${activeSection.label} · ` : ''}
            {current.label}
          </span>
          <span className="top-right">
            <InstallButton />
            <ThemeSwitch theme={theme} onChange={setTheme} />
            <RequestsBell me={me} onCount={setRequests} />
            <UserMenu me={me} onLogout={logout} />
          </span>
        </div>
        <div className="content">
          <TopSlot.Provider value={slot}>
            <Page me={me} />
          </TopSlot.Provider>
        </div>
      </main>
    </div>
  );
}

/** Comutatorul de temă din bara de sus: Luminos / Întunecat. */
function ThemeSwitch({ theme, onChange }: { theme: 'light' | 'dark'; onChange: (t: 'light' | 'dark') => void }) {
  return (
    <span className="seg theme-switch" role="group" aria-label="Tema panoului">
      <button className={theme === 'light' ? 'on' : ''} onClick={() => onChange('light')} aria-pressed={theme === 'light'} title="Temă luminoasă">
        <Icon name="sun" size={16} />
        <span>Luminos</span>
      </button>
      <button className={theme === 'dark' ? 'on' : ''} onClick={() => onChange('dark')} aria-pressed={theme === 'dark'} title="Temă întunecată">
        <Icon name="moon" size={16} />
        <span>Întunecat</span>
      </button>
    </span>
  );
}

/** Avatarul din dreapta sus, cu meniul mic: Contul meu și Ieși (tema e doar în comutatorul de alături). */
function UserMenu({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', out);
    window.addEventListener('keydown', k);
    return () => {
      document.removeEventListener('mousedown', out);
      window.removeEventListener('keydown', k);
    };
  }, [open]);
  const name = me.name || me.email;
  return (
    <span className="user" ref={box}>
      <button className="user-btn" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu" title={name}>
        <span className="user-av">{name.trim().charAt(0).toUpperCase()}</span>
        <span className="user-name">{name}</span>
        <Icon name="chevron" size={16} />
      </button>
      {open ? (
        <div className="user-menu" role="menu">
          <a href="#/account" role="menuitem" onClick={() => setOpen(false)}>
            <Icon name="settings" size={18} /> Contul meu
          </a>
          <button role="menuitem" onClick={onLogout}>
            <Icon name="logout" size={18} /> Ieși
          </button>
        </div>
      ) : null}
    </span>
  );
}

/** Bifa „nu sunt robot” (Cloudflare Turnstile), aceeași pagină ca în aplicație, pusă într-un iframe. Apare doar dacă proprietarul a pus cheile. */
function useCaptcha(active: boolean) {
  const [siteKey, setSiteKey] = useState<string | null>(null);
  const [token, setTok] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!active) return;
    api<{ captchaSiteKey?: string | null }>('GET', '/business')
      .then((b) => setSiteKey(b.captchaSiteKey ?? null))
      .catch(() => setSiteKey(null));
  }, [active]);
  useEffect(() => {
    const h = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      try {
        const m = JSON.parse(String(e.data)) as { type?: string; token?: string };
        if (m.type) setTok(m.type === 'token' && m.token ? m.token : null);
      } catch {
        // alt mesaj
      }
    };
    window.addEventListener('message', h);
    return () => window.removeEventListener('message', h);
  }, []);
  const reset = () => {
    setTok(null);
    setRound((n) => n + 1);
  };
  const element =
    active && siteKey ? (
      <iframe key={round} src="/v1/captcha?lang=ro&theme=dark" title="captcha" style={{ border: 0, width: '100%', height: 70, background: 'transparent' }} />
    ) : null;
  return { token, ready: !siteKey || !!token, required: !!siteKey, reset, element };
}

function Login({ onIn }: { onIn: (m: Me) => void }) {
  const [mode, setMode] = useState<'login' | 'setup' | 'forgot' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [setupKey, setSetupKey] = useState('');
  const [code, setCode] = useState('');
  const [info, setInfo] = useState<string | null>(null);
  const { busy, error, run, setError } = useAction();
  const captcha = useCaptcha(mode === 'forgot');

  const go = (m: typeof mode) => {
    setError(null);
    setInfo(null);
    setMode(m);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'forgot') {
      run(async () => {
        try {
          await api('POST', '/admin/password/forgot', { email, captcha: captcha.token ?? undefined });
        } finally {
          if (captcha.required) captcha.reset();
        }
        setCode('');
        setPassword('');
        setMode('reset');
        setInfo(`Am trimis un cod de 6 cifre pe ${email.trim()}. Uită-te și în Spam.`);
      });
      return;
    }
    run(async () => {
      const r =
        mode === 'login'
          ? await api<{ token: string }>('POST', '/admin/login', { email, password })
          : mode === 'reset'
            ? await api<{ token: string }>('POST', '/admin/password/reset', { email, code: code.trim(), password })
            : await api<{ token: string }>('POST', '/admin/setup', { email, password, name, setupKey });
      setToken(r.token);
      onIn(await api<Me>('GET', '/admin/me'));
    });
  };

  return (
    <div className="login">
      <form className="card" onSubmit={submit}>
        <div className="brand" style={{ padding: 0 }}>
          TAF <i>Barber’s</i> <span className="muted small">admin</span>
        </div>
        {mode === 'setup' ? (
          <p className="muted small" style={{ margin: 0 }}>
            Prima configurare: creezi contul de proprietar. Cheia de configurare e cea pusă în Cloudflare (ADMIN_SETUP_KEY).
          </p>
        ) : null}
        {mode === 'forgot' ? (
          <p className="muted small" style={{ margin: 0 }}>
            Scrie e-mailul contului tău din echipă. Îți trimitem pe el un cod cu care pui o parolă nouă.
          </p>
        ) : null}
        {info ? (
          <p className="muted small" style={{ margin: 0 }}>
            {info}
          </p>
        ) : null}
        {mode === 'setup' ? (
          <Field label="Numele tău">
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        ) : null}
        <Field label="E-mail">
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required readOnly={mode === 'reset'} />
        </Field>
        {mode === 'reset' ? (
          <Field label="Codul primit pe e-mail">
            <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required />
          </Field>
        ) : null}
        {mode !== 'forgot' ? (
          <Field label={mode === 'login' ? 'Parolă' : 'Parolă nouă (minim 10 caractere)'}>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required
            />
          </Field>
        ) : null}
        {mode === 'setup' ? (
          <Field label="Cheia de configurare">
            <input type="password" value={setupKey} onChange={(e) => setSetupKey(e.target.value)} required />
          </Field>
        ) : null}
        {captcha.element}
        {error ? <div className="err">{error}</div> : null}
        <button disabled={busy || (mode === 'forgot' && !captcha.ready) || (mode === 'reset' && code.length !== 6)}>
          {mode === 'login' ? 'Intră' : mode === 'setup' ? 'Creează contul' : mode === 'forgot' ? 'Trimite codul' : 'Salvează parola și intră'}
        </button>
        {mode === 'login' ? (
          <button type="button" className="link" onClick={() => go('forgot')}>
            Am uitat parola
          </button>
        ) : null}
        {mode === 'reset' ? (
          <button type="button" className="link" onClick={() => go('forgot')}>
            Nu a venit codul? Cere altul
          </button>
        ) : null}
        <button type="button" className="link" onClick={() => go(mode === 'login' ? 'setup' : 'login')}>
          {mode === 'login' ? 'Prima dată aici? Configurează contul' : 'Înapoi la intrare'}
        </button>
      </form>
    </div>
  );
}
