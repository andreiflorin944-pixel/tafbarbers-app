import { useEffect, useState, type ReactNode } from 'react';
import { api, errorText, setToken, uploadImageTo, PERM_LABELS, ROLE_HELP, ROLE_LABELS, type Barber, type Business, type Location, type Me, type Perm, type Role } from '../api';
import { emptyTr, Field, ImagePicker, Loading, TranslationFields, useAction, useLoad, useSub } from '../ui';
import { date, lei, time } from '../util';

// Fiecare link din meniu deschide doar secțiunea lui (#/settings/<secțiune>), nu toată pagina lungă.
// Datele salonului, ale firmei și regulile sunt un singur formular (un buton de salvare), deci se deschid împreună.
const SECTIONS: Array<{ subs: string[]; title: string; el: (me: Me) => ReactNode }> = [
  { subs: ['salon', 'firma', 'reguli'], title: 'Datele salonului', el: () => <BusinessForm /> },
  { subs: ['locatii'], title: 'Locații', el: () => <Locations /> },
  { subs: ['plati'], title: 'Plăți online', el: () => <OnlinePayments /> },
  { subs: ['antirobot'], title: 'Protecție anti-robot', el: () => <AntiRobot /> },
  { subs: ['traduceri'], title: 'Traduceri', el: () => <TranslateAll /> },
  { subs: ['consilier'], title: 'Consilier AI de tunsori', el: () => <HairAdvisor /> },
  { subs: ['echipa'], title: 'Utilizatori și drepturi', el: (me) => <Team me={me} /> },
  { subs: ['mesaje'], title: 'Mesaje trimise', el: () => <MessageLog /> },
  { subs: ['erori'], title: 'Erori din aplicație', el: () => <AppErrors /> },
];

export function SettingsPage({ me }: { me: Me }) {
  const sub = useSub();
  useScrollToSub(sub);
  const section = SECTIONS.find((x) => x.subs.includes(sub)) ?? SECTIONS[0];
  return (
    <>
      <div className="head">
        <h1>{section.title}</h1>
      </div>
      <div className="grid" style={{ gap: 18, maxWidth: 760 }}>
        {section.el(me)}
      </div>
    </>
  );
}

/** Contul meu (din avatarul din dreapta sus): profilul frizerului, parola și deconectarea de pe alte dispozitive. */
export function AccountPage({ me }: { me: Me }) {
  useScrollToSub(useSub());
  return (
    <>
      <div className="head">
        <h1>Contul meu</h1>
      </div>
      <div className="grid" style={{ gap: 18, maxWidth: 760 }}>
        {me.barberId ? <MyPhoto me={me} /> : null}
        <Password />
        <Sessions />
      </div>
    </>
  );
}

/** Derulează la #set-<sub> după ce secțiunea s-a încărcat. */
function useScrollToSub(sub: string) {
  useEffect(() => {
    if (!sub) return;
    let tries = 0;
    const t = setInterval(() => {
      const el = document.getElementById(`set-${sub}`);
      if (el || ++tries > 20) {
        clearInterval(t);
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 100);
    return () => clearInterval(t);
  }, [sub]);
}

type PayStatus = {
  on: boolean;
  missing: { STRIPE_SECRET_KEY: boolean; STRIPE_WEBHOOK_SECRET: boolean; PUBLIC_URL: boolean };
  mode: 'test' | 'live' | 'unknown' | null;
  base: string;
  webhookUrl: string;
  events: string[];
  lastWebhookAt: string | null;
  lastWebhookType: string | null;
  lastWebhookResult: string | null;
  lastBadSignatureAt: string | null;
  toRefund: { count: number; amount: number };
  provider: 'netopia' | 'stripe' | null;
  netopia: {
    on: boolean;
    mode: 'test' | 'live' | null;
    missing: { NETOPIA_API_KEY: boolean; NETOPIA_POS_SIGNATURE: boolean };
    ipnUrl: string;
    lastIpnAt: string | null;
    lastIpnResult: string | null;
    lastBadIpnAt: string | null;
    lastBadIpnReason: string | null;
  };
};

/** NETOPIA Payments (procesator din România): starea cheilor, ultima notificare și pașii de pornire. */
function NetopiaBlock({ s, when }: { s: PayStatus; when: (iso: string) => string }) {
  const n = s.netopia;
  const has = (missing: boolean) => (missing ? <span className="err small">lipsește</span> : <span className="success small">pusă</span>);
  return (
    <div className="grid" style={{ gap: 8, border: '1px solid var(--line)', borderRadius: 10, padding: 12 }}>
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        <b>NETOPIA Payments (România)</b>
        <span className={`pill ${n.on ? 'completed' : 'cancelled'}`}>{n.on ? 'Pornită' : 'Neconectată'}</span>
        {n.mode === 'test' ? <span className="pill confirmed">Mod test (sandbox): fără bani reali</span> : null}
        {n.mode === 'live' ? <span className="pill completed">Mod live: bani reali</span> : null}
      </div>
      <div className="muted small">
        {s.provider === 'netopia'
          ? 'Plățile noi (programări, comenzi, carduri cadou, abonamente) merg prin NETOPIA. Plățile vechi făcute prin Stripe se returnează tot prin Stripe, cât timp cheile Stripe rămân puse. Cu NETOPIA abonamentele se plătesc o dată pe lună (fără retragere automată); cele pornite deja în Stripe merg mai departe.'
          : 'Când pui ambele chei NETOPIA, plățile noi trec singure de la Stripe la NETOPIA. Ca să revii la Stripe, ștergi cheia NETOPIA_API_KEY.'}
      </div>
      <table>
        <tbody>
          <tr>
            <td>NETOPIA_API_KEY</td>
            <td>{has(n.missing.NETOPIA_API_KEY)}</td>
          </tr>
          <tr>
            <td>NETOPIA_POS_SIGNATURE</td>
            <td>{has(n.missing.NETOPIA_POS_SIGNATURE)}</td>
          </tr>
          <tr>
            <td>Ultima notificare (IPN)</td>
            <td className="small">{n.lastIpnAt ? `${when(n.lastIpnAt)}${n.lastIpnResult ? ` · ${n.lastIpnResult}` : ''}` : <span className="muted">niciuna încă</span>}</td>
          </tr>
          {n.lastBadIpnAt ? (
            <tr>
              <td>Notificare respinsă</td>
              <td className="small err">
                {when(n.lastBadIpnAt)} · {n.lastBadIpnReason}
                {n.lastBadIpnReason === 'bad_pos' ? ': semnătura POS pusă aici nu e cea a punctului de vânzare din NETOPIA.' : ''}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      <b className="small">Adresa de notificare (IPN), dacă NETOPIA ți-o cere</b>
      <Copy text={n.ipnUrl} />
      <b className="small">Pașii (în Terminal, în folderul backend)</b>
      <div className="small muted">1. Cheia API: NETOPIA → Profil (dreapta sus) → Securitate → Cheie API → Generează. O lipești când ți-o cere comanda:</div>
      <Copy text="npx wrangler secret put NETOPIA_API_KEY" />
      <div className="small muted">2. Semnătura POS: NETOPIA → Puncte de vânzare → Setări tehnice (XXXX-XXXX-XXXX-XXXX-XXXX):</div>
      <Copy text="npx wrangler secret put NETOPIA_POS_SIGNATURE" />
      <div className="small muted">Doar pentru probe în sandbox (fără bani reali) pui și „1” aici, iar după probă o ștergi cu „npx wrangler secret delete NETOPIA_SANDBOX”:</div>
      <Copy text="npx wrangler secret put NETOPIA_SANDBOX" />
    </div>
  );
}

/** O comandă de terminal sau o valoare de lipit, cu buton de copiere. */
function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="row" style={{ gap: 6, flexWrap: 'nowrap', alignItems: 'center' }}>
      <code style={{ flex: 1, padding: '6px 8px', background: 'var(--card-alt)', borderRadius: 6, overflowX: 'auto', whiteSpace: 'nowrap' }}>{text}</code>
      <button
        className="ghost sm"
        type="button"
        onClick={() => navigator.clipboard?.writeText(text).then(() => (setDone(true), setTimeout(() => setDone(false), 1500)), () => prompt('Copiază:', text))}
      >
        {done ? 'Copiat' : 'Copiază'}
      </button>
    </div>
  );
}

/**
 * Plata online cu cardul (Stripe): starea, ce lipsește și pașii de pornire. Cheile nu se văd niciodată aici (doar dacă există),
 * iar din cheia secretă se arată doar dacă e de test sau live.
 */
type PayAlert = { push: boolean; email: boolean; sms: boolean; phone: string; extraEmail: string };

/** „Anunță-mă la fiecare plată cu cardul”: notificare în aplicația echipei, e-mail și SMS pe numărul tău (nu apare la clienți). */
function PaymentAlert() {
  const st = useLoad(() => api<PayAlert>('GET', '/admin/payments/alert'));
  const [v, setV] = useState<PayAlert | null>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (st.data) setV(st.data);
  }, [st.data]);
  if (!v) return <Loading error={st.error} />;
  const set = (x: Partial<PayAlert>) => {
    setSaved(false);
    setV({ ...v, ...x });
  };
  const save = () =>
    run(async () => {
      setV(await api<PayAlert>('PUT', '/admin/payments/alert', v));
      setSaved(true);
    });
  return (
    <div className="card" style={{ background: 'var(--card-alt)', display: 'grid', gap: 8 }}>
      <b>Anunță-mă la fiecare plată cu cardul</b>
      <div className="muted small">
        Când un client plătește cu cardul (programare, card cadou, comandă, abonament), primești imediat anunțul. Programarea plătită are în calendar eticheta „💳 Plătit”.
      </div>
      <label className="row" style={{ gap: 8 }}>
        <input type="checkbox" checked={v.push} onChange={(e) => set({ push: e.target.checked })} />
        Notificare pe telefon (aplicația echipei; o primește și frizerul programării)
      </label>
      <label className="row" style={{ gap: 8 }}>
        <input type="checkbox" checked={v.email} onChange={(e) => set({ email: e.target.checked })} />
        E-mail (la adresa contului tău de proprietar)
      </label>
      <Field label="Încă un e-mail (opțional)">
        <input type="email" value={v.extraEmail} placeholder="ex. contact@tafbarbers.ro" onChange={(e) => set({ extraEmail: e.target.value })} />
      </Field>
      <label className="row" style={{ gap: 8 }}>
        <input type="checkbox" checked={v.sms} onChange={(e) => set({ sms: e.target.checked })} />
        SMS
      </label>
      <Field label="Numărul tău pentru SMS (nu apare nicăieri la clienți)">
        <input type="tel" value={v.phone} placeholder="07xx xxx xxx" onChange={(e) => set({ phone: e.target.value })} />
      </Field>
      {v.sms && !v.phone ? <div className="err small">Scrie numărul tău, altfel SMS-ul nu pleacă.</div> : null}
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        <button disabled={busy} onClick={save}>
          Salvează
        </button>
        {saved ? <span className="success small">Salvat.</span> : null}
        {error ? <span className="err small">{error}</span> : null}
      </div>
    </div>
  );
}

function OnlinePayments() {
  const st = useLoad(() => api<PayStatus>('GET', '/admin/payments/status'));
  const s = st.data;
  const when = (iso: string) => `${date(iso)}, ${time(iso)}`;
  return (
    <div className="card grid">
      <h2 id="set-plati" style={{ margin: 0, scrollMarginTop: 16 }}>Plăți online (card, Apple Pay, Google Pay)</h2>
      {!s ? (
        <Loading error={st.error} />
      ) : (
        <>
          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <span className={`pill ${s.on ? 'completed' : 'cancelled'}`}>{s.on ? 'Pornită' : 'Oprită'}</span>
            {s.mode === 'test' ? <span className="pill confirmed">Mod test: plăți de probă, fără bani reali</span> : null}
            {s.mode === 'live' ? <span className="pill completed">Mod live: bani reali</span> : null}
            {s.mode === 'unknown' ? <span className="pill cancelled">Cheia nu pare o cheie secretă Stripe (sk_test_… sau sk_live_…)</span> : null}
            <button className="ghost sm" onClick={st.reload}>
              Verifică din nou
            </button>
          </div>
          <div className="muted small">
            {s.on
              ? 'Clienții pot plăti din aplicație programările, comenzile, cardurile cadou și abonamentele, iar echipa poate cere plata în aplicație. La orice anulare (programare, comandă, card cadou, abonament) banii rămân sold în contul clientului (se folosesc la următoarea programare); doar tu îi returnezi pe card, din Plăți online.'
              : 'Până pornește, totul se plătește la salon și butoanele de plată online nu apar în aplicație.'}
          </div>
          {s.netopia ? <NetopiaBlock s={s} when={when} /> : null}
          {s.provider === 'netopia' ? <b>Stripe (rămâne doar pentru plățile vechi și abonamentele recurente pornite deja)</b> : null}
          <table>
            <tbody>
              <tr>
                <td>STRIPE_SECRET_KEY</td>
                <td>{s.missing.STRIPE_SECRET_KEY ? <span className="err small">lipsește</span> : <span className="success small">pusă</span>}</td>
              </tr>
              <tr>
                <td>STRIPE_WEBHOOK_SECRET</td>
                <td>{s.missing.STRIPE_WEBHOOK_SECRET ? <span className="err small">lipsește</span> : <span className="success small">pusă</span>}</td>
              </tr>
              <tr>
                <td>PUBLIC_URL (opțională)</td>
                <td className="small">{s.missing.PUBLIC_URL ? <span className="muted">nu e pusă: se folosește {s.base}</span> : <span className="success">pusă: {s.base}</span>}</td>
              </tr>
              <tr>
                <td>Ultimul webhook primit</td>
                <td className="small">
                  {s.lastWebhookAt ? (
                    <>
                      {when(s.lastWebhookAt)} · <code>{s.lastWebhookType}</code>
                      {s.lastWebhookResult ? ` · ${s.lastWebhookResult}` : ''}
                    </>
                  ) : (
                    <span className="muted">niciunul încă</span>
                  )}
                </td>
              </tr>
              {s.lastBadSignatureAt ? (
                <tr>
                  <td>Webhook cu semnătură greșită</td>
                  <td className="small err">
                    {when(s.lastBadSignatureAt)}: secretul webhook-ului (whsec_…) nu e cel al acestui webhook din Stripe. Pune-l din nou (pasul 5).
                  </td>
                </tr>
              ) : null}
              {s.toRefund.count ? (
                <tr>
                  <td>De returnat</td>
                  <td className="small err">
                    {s.toRefund.count} plăți, {lei(s.toRefund.amount)} · <a href="#/payments">vezi Plăți online</a>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>

          <PaymentAlert />

          <b>Adresa webhook-ului (o lipești în Stripe)</b>
          <Copy text={s.webhookUrl} />
          <b>Evenimentele de bifat</b>
          {s.events.map((e) => (
            <Copy key={e} text={e} />
          ))}

          <details open={!s.on}>
            <summary>
              <b>Pașii de pornire (o singură dată)</b>
            </summary>
            <ol className="grid small" style={{ gap: 10, paddingLeft: 18, marginTop: 10 }}>
              <li>
                Intră pe <a href="https://dashboard.stripe.com" target="_blank" rel="noreferrer">dashboard.stripe.com</a> și fă-ți cont (sau intră în cel existent).
                Completează datele firmei și contul bancar în lei, ca să primești banii. Pentru început lasă comutatorul „Test mode” pornit: plățile sunt de probă.
              </li>
              <li>
                <b>Developers → API keys</b>: la „Secret key” apasă „Reveal” și copiaz-o (începe cu <code>sk_test_</code> în test, cu <code>sk_live_</code> pentru bani
                reali). N-o trimite nimănui și n-o scrie nicăieri altundeva.
              </li>
              <li>
                Pe laptop, deschide Terminal și scrie pe rând (după a doua comandă lipești cheia când ți-o cere și apeși Enter):
                <Copy text="cd ~/tafbarbers-app/backend" />
                <Copy text="npx wrangler secret put STRIPE_SECRET_KEY" />
              </li>
              <li>
                În Stripe: <b>Developers → Webhooks → Add endpoint</b> (sau „Add destination” → Webhook endpoint). La „Endpoint URL” lipești adresa de mai sus, iar
                la evenimente bifezi toate cele {s.events.length} de mai sus: <code>checkout.session.completed</code> și{' '}
                <code>checkout.session.async_payment_succeeded</code> (plățile), plus <code>invoice.paid</code>, <code>invoice.payment_failed</code>,{' '}
                <code>customer.subscription.updated</code> și <code>customer.subscription.deleted</code> (abonamentele care se reînnoiesc singure cu cardul).
                Salvează. Apoi, în pagina webhook-ului, la „Signing secret” apasă „Reveal” și copiază-l (începe cu <code>whsec_</code>).
                <div className="muted" style={{ marginTop: 6 }}>
                  Ai deja webhook-ul făcut (doar cu primele două evenimente)? Deschide-l în <b>Developers → Webhooks</b>, apasă „…” → „Update details” (sau „Edit
                  destination”) → „Select events” și bifează și cele patru noi. Adresa și secretul rămân aceleași, deci nu trebuie schimbat nimic aici.
                </div>
              </li>
              <li>
                Înapoi în Terminal (tot în folderul backend):
                <Copy text="npx wrangler secret put STRIPE_WEBHOOK_SECRET" />
                Lipești secretul și apeși Enter. Nu trebuie publicat nimic din nou: secretele intră imediat.
              </li>
              <li>
                În Stripe: <b>Settings → Payment methods</b>: lasă pornite Cards, Apple Pay și Google Pay. Pagina de plată Stripe le arată singură clienților care le au pe
                telefon. La <b>Settings → Business → Public details</b> pune numele salonului (apare pe extrasul clientului).
              </li>
              <li>
                Pentru abonamentele care se reînnoiesc singure: în Stripe, la <b>Settings → Billing → Customer portal</b>, apasă „Activate” / „Save” (o dată în
                test și o dată în live). Așa merge butonul „Schimbă cardul” din aplicație. Tot la Billing, la <b>Revenue recovery → Retries</b>, lasă pornite
                reîncercările automate pentru plățile căzute (Stripe încearcă din nou câteva zile); clientul primește de la noi SMS și e-mail să-și schimbe cardul.
              </li>
              <li>
                Apasă „Verifică din nou” mai sus: trebuie să scrie „Pornită” și „Mod test”. Fă o plată de probă din aplicație (de ex. un card cadou) cu cardul{' '}
                <code>4242 4242 4242 4242</code>, orice dată din viitor și orice CVC. După câteva secunde, „Ultimul webhook primit” trebuie să arate ora plății.
              </li>
              <li>
                Pentru bani reali: în Stripe oprește „Test mode”, apoi repetă pașii 2–5 și 7 cu cheia <code>sk_live_</code> și un webhook nou, creat în modul live (are alt{' '}
                <code>whsec_</code>). Aici trebuie să apară „Mod live”.
              </li>
              <li className="muted">
                Opțional, când aveți un domeniu propriu (ex. app.tafbarbers.ro): <code>npx wrangler secret put PUBLIC_URL</code> cu adresa întreagă, apoi actualizează
                adresa webhook-ului în Stripe. Până atunci se folosește automat {s.base}.
              </li>
            </ol>
          </details>
        </>
      )}
    </div>
  );
}

/**
 * Locațiile salonului. Clientul alege întâi locația, apoi frizerul din ea; fiecare frizer lucrează într-o singură locație
 * (se alege în fișa frizerului). O locație dezactivată nu mai apare în aplicație.
 */
type CaptchaView = { siteKey: string; hasSecret: boolean; secretHint: string; enforce: boolean; savedAt: string | null; lastFailAt: string | null };

/**
 * Verificarea „nu sunt robot” (Cloudflare Turnstile, gratuită) înainte de trimiterea unui cod pe SMS sau e-mail,
 * ca nimeni să nu poată consuma SMS-urile cerând coduri la nesfârșit. Cheia secretă nu se mai arată după salvare.
 */
function AntiRobot() {
  const st = useLoad(() => api<CaptchaView>('GET', '/admin/captcha'));
  const [siteKey, setSiteKey] = useState<string | null>(null);
  const [secret, setSecret] = useState('');
  const [msg, setMsg] = useState('');
  const { busy, error, run } = useAction();
  const s = st.data;
  const save = (body: Record<string, unknown>, done: string) =>
    run(async () => {
      await api('PUT', '/admin/captcha', body);
      setSecret('');
      setSiteKey(null);
      setMsg(done);
      st.reload();
    });
  return (
    <div className="card grid">
      <h2 id="set-antirobot" style={{ margin: 0, scrollMarginTop: 16 }}>Protecție anti-robot la codurile SMS</h2>
      <p className="muted small" style={{ margin: 0 }}>
        Înainte să plece un cod de intrare (SMS sau e-mail), clientul trece printr-o verificare „nu sunt robot” de la Cloudflare (gratuită). De obicei se bifează singură
        într-o secundă. Așa nimeni nu-ți poate consuma SMS-urile cerând coduri la nesfârșit. Merge în aplicație, pe site și pe pagina de ștergere a contului.
      </p>
      {!s ? (
        <Loading />
      ) : (
        <>
          <div className="row" style={{ gap: 8 }}>
            <span className={s.enforce ? 'pill completed' : 'pill off'}>{s.enforce ? 'Pornită: fără bifă nu pleacă niciun cod' : s.siteKey && s.hasSecret ? 'Cheile sunt puse, verificarea e oprită' : 'Oprită (lipsesc cheile)'}</span>
            {s.lastFailAt ? <span className="muted small">Ultimul robot oprit: {date(s.lastFailAt)}, {time(s.lastFailAt)}</span> : null}
          </div>
          <div className="grid two">
            <Field label="Cheia de site (Site Key)">
              <input value={siteKey ?? s.siteKey} placeholder="0x4AAAAAAA…" onChange={(e) => setSiteKey(e.target.value)} autoComplete="off" />
            </Field>
            <Field label={s.hasSecret ? `Cheia secretă (salvată, se termină în …${s.secretHint})` : 'Cheia secretă (Secret Key)'}>
              <input type="password" value={secret} placeholder={s.hasSecret ? 'Lasă gol ca să rămână cea salvată' : '0x4AAAAAAA…'} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
            </Field>
          </div>
          {error ? <div className="err">{error}</div> : null}
          <div className="row">
            <button disabled={busy || (siteKey === null && !secret)} onClick={() => save({ ...(siteKey !== null && { siteKey }), ...(secret && { secret }) }, 'Cheile au fost salvate.')}>
              Salvează cheile
            </button>
            {s.enforce ? (
              <button className="ghost" disabled={busy} onClick={() => save({ enforce: false }, 'Verificarea e oprită. Codurile pleacă fără bifă.')}>
                Oprește verificarea
              </button>
            ) : (
              <button className="ghost" disabled={busy || !s.siteKey || !s.hasSecret} onClick={() => save({ enforce: true }, 'Verificarea e pornită.')}>
                Pornește verificarea
              </button>
            )}
            {msg ? <span className="success small">{msg}</span> : null}
          </div>
          <p className="muted small" style={{ margin: 0 }}>
            Cât timp verificarea e oprită, bifa apare deja în aplicație și pe site, dar codurile pleacă și fără ea. Porneșt-o după ce versiunea nouă a aplicației e
            în App Store și Google Play (versiunile vechi nu au bifa și n-ar mai putea cere cod).
          </p>
        </>
      )}
    </div>
  );
}

function Locations() {
  const list = useLoad(() => api<Location[]>('GET', '/admin/locations'));
  const [edit, setEdit] = useState<(Partial<Location> & { coords?: string }) | null>(null);
  const { busy, error, run } = useAction();
  const save = () =>
    run(async () => {
      if (!edit) return;
      const body = { name: edit.name ?? '', address: edit.address ?? '', phone: edit.phone ?? '', photoUrl: edit.photoUrl ?? null, sort: edit.sort ?? 0, coords: edit.coords ?? '' };
      if (edit.id) await api('PATCH', `/admin/locations/${edit.id}`, body);
      else await api('POST', '/admin/locations', body);
      setEdit(null);
      list.reload();
    });
  const toggle = (l: Location) =>
    run(async () => {
      const future = l.futureBookings
        ? `\n\nAtenție: locația are ${l.futureBookings === 1 ? 'o programare viitoare' : `${l.futureBookings} programări viitoare`}. Ele rămân valabile și clienții primesc în continuare memento-urile; dacă nu mai lucrați acolo, anulează-le din Calendar (filtrul de locație) sau mută frizerii în altă locație.`
        : '';
      if (l.active && !confirm(`Dezactivezi „${l.name}”? Nu mai apare în aplicație, iar frizerii de acolo nu mai primesc programări noi. Programările deja făcute rămân.${future}`)) return;
      await api('PATCH', `/admin/locations/${l.id}`, { active: !l.active });
      list.reload();
    });
  const set = (patch: Partial<Location> & { coords?: string }) => setEdit((e) => ({ ...e, ...patch }));
  return (
    <div className="card grid">
      <h2 id="set-locatii" style={{ margin: 0, scrollMarginTop: 16 }}>Locații</h2>
      <div className="muted small">
        La o programare nouă, clientul alege întâi locația, apoi frizerul, serviciul și ora. Fiecare frizer lucrează într-o singură locație: o alegi în
        Afaceri → Frizeri, în fișa frizerului. Cât timp ai o singură locație, ea e deja aleasă pentru client.
      </div>
      {!list.data ? (
        <Loading error={list.error} />
      ) : (
        list.data.map((l) => (
          <div key={l.id} className="row" style={{ justifyContent: 'space-between', borderBottom: '1px solid var(--border)', paddingBottom: 10, flexWrap: 'wrap' }}>
            <span>
              <b>{l.name}</b> {l.active ? null : <span className="pill off">dezactivată</span>}
              <div className="muted small">
                {[l.address || 'fără adresă', l.phone, `${l.barbers ?? 0} ${l.barbers === 1 ? 'frizer' : 'frizeri'}`].filter(Boolean).join(' · ')}
              </div>
              {l.active && !l.barbers ? <div className="muted small">Nu apare încă în aplicație: adaugă cel puțin un frizer în ea (Afaceri → Frizeri).</div> : null}
            </span>
            <span className="row" style={{ gap: 6 }}>
              <button className="ghost sm" disabled={busy} onClick={() => setEdit({ ...l, coords: l.lat != null && l.lng != null ? `${l.lat}, ${l.lng}` : '' })}>
                Editează
              </button>
              <button className="ghost sm" disabled={busy} onClick={() => toggle(l)}>
                {l.active ? 'Dezactivează' : 'Activează'}
              </button>
            </span>
          </div>
        ))
      )}
      {edit ? (
        <div className="grid" style={{ background: 'var(--card-alt)', borderRadius: 12, padding: 12 }}>
          <b>{edit.id ? `Editează: ${edit.name}` : 'Locație nouă'}</b>
          <div className="grid two">
            <Field label="Nume (ex. TAFBarbers Rediu)">
              <input value={edit.name ?? ''} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <Field label="Adresă">
              <input value={edit.address ?? ''} onChange={(e) => set({ address: e.target.value })} placeholder="Strada, numărul, orașul" />
            </Field>
            <Field label="Telefon (opțional; gol = telefonul salonului)">
              <input value={edit.phone ?? ''} onChange={(e) => set({ phone: e.target.value })} placeholder="07xx xxx xxx" />
            </Field>
            <Field label="Ordine în aplicație">
              <input type="number" value={edit.sort ?? 0} onChange={(e) => set({ sort: Number(e.target.value) })} />
            </Field>
          </div>
          <Field label="Coordonate (din Google Maps: clic dreapta pe salon, apoi clic pe numerele de sus)">
            <input value={edit.coords ?? ''} onChange={(e) => set({ coords: e.target.value })} placeholder="47.1585, 27.6014" />
          </Field>
          <div className="muted small" style={{ marginTop: -6 }}>
            Folosite doar pentru notificarea „ești lângă salon” (Notificări → Lângă salon). Gol = locația nu trimite notificarea.
          </div>
          <Field label="Poză (opțional)">
            <ImagePicker value={edit.photoUrl ?? null} onChange={(u) => set({ photoUrl: u })} maxPx={1200} />
          </Field>
          <div className="row">
            <button disabled={busy || !(edit.name ?? '').trim()} onClick={save}>
              Salvează
            </button>
            <button className="ghost" disabled={busy} onClick={() => setEdit(null)}>
              Renunță
            </button>
          </div>
        </div>
      ) : null}
      {error ? <div className="err">{error}</div> : null}
      {!edit ? (
        <div className="row">
          <button className="ghost" onClick={() => setEdit({ name: '', address: '', phone: '', photoUrl: null, sort: (list.data?.length ?? 0) + 1 })}>
            + Locație nouă
          </button>
        </div>
      ) : null}
    </div>
  );
}

function BusinessForm() {
  const biz = useLoad(() => api<Business>('GET', '/admin/settings'));
  const barbers = useLoad(() => api<Barber[]>('GET', '/admin/barbers'));
  const [v, setV] = useState<Business | null>(null);
  const { busy, error, run } = useAction();
  const [saved, setSaved] = useState(false);
  useEffect(() => setV(biz.data), [biz.data]);
  if (!v) return <Loading error={biz.error} />;
  const set = (patch: Partial<Business>) => {
    setSaved(false);
    setV({ ...v, ...patch });
  };
  const text = (k: keyof Business, label: string, ph = '') => (
    <Field label={label}>
      <input value={(v[k] as string) ?? ''} onChange={(e) => set({ [k]: e.target.value })} placeholder={ph} />
    </Field>
  );

  return (
    <div className="card grid">
      <h2 id="set-salon" style={{ margin: 0, scrollMarginTop: 16 }}>Salonul</h2>
      <div className="grid two">
        {text('name', 'Nume')}
        {text('tagline', 'Slogan scurt')}
        {text('address', 'Adresă')}
        {text('phone', 'Telefon salon', '07xx xxx xxx')}
        {text('website', 'Site', 'https://')}
        {text('instagram', 'Instagram (doar numele)', 'tafbarbers')}
        {text('facebook', 'Facebook (link)', 'https://facebook.com/…')}
        {text('tiktok', 'TikTok (link)', 'https://tiktok.com/@…')}
        {text('youtube', 'YouTube (link)', 'https://youtube.com/@…')}
        {text('snapchat', 'Snapchat (link)', 'https://snapchat.com/add/…')}
        {text('x', 'X / Twitter (link)', 'https://x.com/…')}
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        Rețelele completate apar ca butoane în aplicație (Despre noi) și pe site. Nota Google de mai jos o scrieți de mână (o vedeți în Google Maps) și o
        actualizați din când în când; butonul „Recenzii Google” folosește linkul din Marketing → Automatizări → Linkuri.
      </p>
      <div className="grid two">
        <Field label="Nota pe Google (ex. 4,9; gol = nu se arată)">
          <input inputMode="decimal" value={v.googleRating ?? ''} placeholder="4,9" onChange={(e) => set({ googleRating: e.target.value })} />
        </Field>
        <Field label="Câte recenzii aveți pe Google (ex. 145)">
          <input inputMode="numeric" value={v.googleReviews ?? ''} placeholder="145" onChange={(e) => set({ googleReviews: e.target.value })} />
        </Field>
      </div>
      <GoogleRatingBox onSynced={(googleRating, googleReviews) => set({ googleRating, googleReviews })} />
      <Field label="Descriere (pagina Despre din aplicație)">
        <textarea value={v.description ?? ''} onChange={(e) => set({ description: e.target.value })} />
      </Field>
      <h2 id="set-firma" style={{ margin: '6px 0 0', scrollMarginTop: 16 }}>Datele firmei</h2>
      <p className="muted small" style={{ margin: 0 }}>
        Apar în Termeni și condiții și în Politica de confidențialitate (obligatoriu pentru Apple și Google). Le găsești în certificatul de înregistrare al firmei.
      </p>
      <div className="grid two">
        {text('legalName', 'Denumirea firmei', 'ex. TAF BARBERS SRL')}
        {text('cui', 'CUI', 'ex. RO12345678')}
        {text('regCom', 'Nr. Registrul Comerțului', 'ex. J40/1234/2020')}
        {text('legalEmail', 'E-mail pentru clienți și date personale', 'contact@tafbarbers.ro')}
      </div>
      {text('legalAddress', 'Sediul social (din certificat)', 'Str., nr., oraș, județ')}
      <h2 id="set-reguli" style={{ margin: '6px 0 0', scrollMarginTop: 16 }}>Reguli de programare</h2>
      <div className="grid two">
        <Field label="Pasul orelor în aplicație (minute)">
          <select value={v.slotStepMin} onChange={(e) => set({ slotStepMin: Number(e.target.value) })}>
            {[5, 10, 15, 20, 30, 60].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Anulare din aplicație cu cel puțin (ore înainte)">
          <input type="number" min={0} value={v.cancelHours} onChange={(e) => set({ cancelHours: Number(e.target.value) })} />
        </Field>
        <Field label="Mutare din aplicație cu cel puțin (ore înainte)">
          <input type="number" min={0} value={v.moveHours ?? 2} onChange={(e) => set({ moveHours: Number(e.target.value) })} />
        </Field>
        <Field label="Programare cu cel puțin (minute înainte)">
          <input type="number" min={0} step={15} value={v.minLeadMin ?? 0} onChange={(e) => set({ minLeadMin: Number(e.target.value) })} />
        </Field>
        <Field label="Cât de departe în viitor (zile)">
          <input type="number" min={1} max={365} value={v.maxDaysAhead ?? 30} onChange={(e) => set({ maxDaysAhead: Number(e.target.value) })} />
        </Field>
      </div>
      <div className="card" style={{ background: 'var(--card-alt)', display: 'grid', gap: 8 }}>
        <label className="row" style={{ gap: 8, fontWeight: 600 }}>
          <input type="checkbox" checked={!!v.requireApproval} onChange={(e) => set({ requireApproval: e.target.checked })} />
          Programările din aplicație cer aprobare
        </label>
        <div className="muted small">
          Când e bifat, programarea făcută de client intră ca cerere: ora rămâne rezervată pentru el, iar voi o acceptați sau o refuzați din clopoțelul din
          colțul de sus (sună și apare un mesaj când vine una nouă). Clientul primește „Am primit cererea ta”, apoi confirmarea sau refuzul. Dacă nu răspunde
          nimeni până la ora programării, cererea se anulează singură și clientul e anunțat. Programările puse din panou sunt confirmate direct.
        </div>
        {v.requireApproval ? (
          <>
            <label className="row" style={{ gap: 8 }}>
              <input type="radio" checked={!v.approvalBarberIds?.length} onChange={() => set({ approvalBarberIds: [] })} />
              La toți frizerii
            </label>
            <label className="row" style={{ gap: 8 }}>
              <input
                type="radio"
                checked={!!v.approvalBarberIds?.length}
                onChange={() => {
                  const first = (barbers.data ?? []).find((b) => b.active);
                  if (first) set({ approvalBarberIds: [first.id] });
                }}
               
              />
              Doar la anumiți frizeri
            </label>
            {v.approvalBarberIds?.length ? (
              <div className="row" style={{ gap: 12, paddingLeft: 26 }}>
                {(barbers.data ?? [])
                  .filter((b) => b.active || v.approvalBarberIds?.includes(b.id))
                  .map((b) => {
                    const on = !!v.approvalBarberIds?.includes(b.id);
                    return (
                      <label key={b.id} className="row" style={{ gap: 6 }}>
                        <input
                          type="checkbox"
                          checked={on}
                          // Măcar un frizer rămâne bifat; pentru niciunul se debifează aprobarea de sus.
                          disabled={on && v.approvalBarberIds!.length === 1}
                          onChange={(e) => set({ approvalBarberIds: e.target.checked ? [...v.approvalBarberIds!, b.id] : v.approvalBarberIds!.filter((x) => x !== b.id) })}
                         
                        />
                        {b.name}
                      </label>
                    );
                  })}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
      <Field label="Politica de anulare (apare la confirmarea programării)">
        <textarea value={v.cancellationPolicy ?? ''} onChange={(e) => set({ cancellationPolicy: e.target.value })} />
      </Field>
      <TranslationFields
        fields={[
          { key: 'tagline', label: 'Slogan scurt' },
          { key: 'description', label: 'Descriere', multiline: true },
          { key: 'cancellationPolicy', label: 'Politica de anulare', multiline: true },
        ]}
        ro={{ tagline: v.tagline, description: v.description, cancellationPolicy: v.cancellationPolicy }}
        initialRo={{ tagline: biz.data?.tagline, description: biz.data?.description, cancellationPolicy: biz.data?.cancellationPolicy }}
        value={v.translations ?? emptyTr()}
        onChange={(translations) => set({ translations })}
      />
      {error ? <div className="err">{error}</div> : null}
      <div className="row">
        <button
          disabled={busy}
          onClick={() =>
            run(async () => {
              const next = await api<Business>('PUT', '/admin/settings', v);
              setV(next);
              biz.setData(next);
              setSaved(true);
            })
          }
        >
          Salvează
        </button>
        {saved ? <span className="success small">Salvat.</span> : null}
      </div>
    </div>
  );
}

type TrStats = { translated: number; failed: number; remaining: number; aiDown: boolean };

/**
 * „Tradu tot conținutul acum”: traduce în engleză, franceză și arabă ce s-a scris în panou înainte de traducerea automată
 * (servicii, frizeri, produse, abonamente, bannere, despre salon, regulamente, mesaje). Merge pe bucăți, până termină.
 */
function TranslateAll() {
  const status = useLoad(() => api<TrStats>('GET', '/admin/translations/status'));
  const [progress, setProgress] = useState<{ done: number; left: number } | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const { busy, error, run } = useAction();
  const start = () =>
    run(async () => {
      setResult(null);
      let done = 0;
      let failed = 0;
      let r = await api<TrStats>('POST', '/admin/translations/run', { fresh: true });
      done += r.translated;
      failed = r.failed;
      setProgress({ done, left: r.remaining });
      // Câte o bucată, cât timp mai rămâne ceva și se avansează.
      for (let i = 0; i < 60 && r.remaining > 0 && !r.aiDown && r.translated + r.failed > 0; i++) {
        r = await api<TrStats>('POST', '/admin/translations/run', {});
        done += r.translated;
        failed += r.failed;
        setProgress({ done, left: r.remaining });
      }
      setProgress(null);
      if (r.aiDown)
        setResult({ ok: false, text: `Traducerea automată nu merge acum (serviciul de traducere nu răspunde). Am tradus ${done} texte; restul se traduc singure mai târziu.` });
      else
        setResult({
          ok: true,
          text: `Gata. Am tradus ${done} texte.${failed ? ` ${failed} nu s-au putut traduce automat și apar în română; le poți traduce de mână, la „Engleză, franceză și arabă”, în fiecare formular.` : ''}`,
        });
      status.reload();
    });
  const left = status.data?.remaining ?? 0;
  return (
    <div className="card grid">
      <h2 id="set-traduceri" style={{ margin: 0, scrollMarginTop: 16 }}>Traduceri</h2>
      <div className="muted small">
        Tot ce scrii în panou (servicii, frizeri, produse, abonamente, bannere, despre salon, regulamente, mesaje) se traduce singur în engleză, franceză și arabă
        când salvezi. Clienții cu aplicația în engleză, franceză sau arabă văd traducerea. Cu butonul de mai jos se traduce acum și ce era scris de dinainte.
      </div>
      <div className="small">
        {!status.data ? <Loading error={status.error} /> : left ? `Mai sunt ${left} texte netraduse.` : 'Tot conținutul e tradus.'}
      </div>
      {error ? <div className="err">{error}</div> : null}
      {result ? <div className={result.ok ? 'success small' : 'err'}>{result.text}</div> : null}
      <div className="row">
        <button disabled={busy} onClick={start}>
          {busy ? (progress ? `Se traduce… (${progress.done} gata, mai sunt ${progress.left})` : 'Se traduce…') : 'Tradu tot conținutul acum'}
        </button>
      </div>
    </div>
  );
}

type AdvisorInfo = { on: boolean; aiReady: boolean; today: number; last30: number; total: number };

/**
 * Consilierul AI de tunsori din aplicație („Ce tunsoare mi se potrivește?”): pornit sau oprit, și câte analize s-au făcut.
 * Pozele clienților nu se păstrează, deci aici apare doar numărul.
 */
function HairAdvisor() {
  const info = useLoad(() => api<AdvisorInfo>('GET', '/admin/advisor'));
  const { busy, error, run } = useAction();
  const [saved, setSaved] = useState(false);
  const d = info.data;
  return (
    <div className="card grid">
      <h2 id="set-consilier" style={{ margin: 0, scrollMarginTop: 16 }}>Consilier AI de tunsori</h2>
      <div className="muted small">
        În aplicație, clientul face o poză, iar AI-ul îi recomandă 2-4 tunsori potrivite pentru el, fiecare cu o poză de exemplu (generată cu AI), ce să-i
        spună frizerului, poze înainte/după de la salon și butonul „Programează”. Poza se folosește doar pentru analiză și se șterge imediat. Fiecare client poate face cel mult 5 analize pe zi. Ca exemple apar doar
        perechile înainte/după bifate în fișa clientului („Arată ca exemplu”).
      </div>
      {!d ? (
        <Loading error={info.error} />
      ) : (
        <>
          <label className="row" style={{ gap: 8 }}>
            <input
              type="checkbox"
              checked={d.on}
              disabled={busy}
              onChange={(e) =>
                run(async () => {
                  setSaved(false);
                  info.setData(await api<AdvisorInfo>('PUT', '/admin/advisor', { on: e.target.checked }));
                  setSaved(true);
                })
              }
            />
            <b>{d.on ? 'Pornit: clienții văd „Ce tunsoare mi se potrivește?”' : 'Oprit: clienții nu văd consilierul'}</b>
          </label>
          {saved ? <span className="success small">Salvat.</span> : null}
          {!d.aiReady ? <div className="err">AI-ul nu e legat la server, deci consilierul nu apare în aplicație chiar dacă e pornit.</div> : null}
          <div className="small">
            Analize făcute: <b>{d.today}</b> azi · <b>{d.last30}</b> în ultimele 30 de zile · <b>{d.total}</b> în total
          </div>
        </>
      )}
      {error ? <div className="err">{error}</div> : null}
      <StylePhotos />
    </div>
  );
}

type StyleRow = { key: string; name: string; photo: string | null; onHome: boolean; bundled?: boolean };

/**
 * Pozele tunsorilor: cele 3 din cardul TAF Identity de pe Acasă (alb-negru) și cele din recomandările consilierului.
 * Le face AI-ul o dată; aici le poți reface sau pune în locul lor o poză reală de la salon.
 */
function StylePhotos() {
  const list = useLoad(() => api<{ v: number; styles: StyleRow[] }>('GET', '/admin/advisor/styles'));
  const { busy, error, run } = useAction();
  const [all, setAll] = useState(false);
  const d = list.data;
  const rows = d ? d.styles.filter((x) => all || x.onHome).sort((a, b) => Number(b.onHome) - Number(a.onHome)) : [];
  return (
    <div className="grid" style={{ marginTop: 8 }}>
      <h3 style={{ margin: 0 }}>Pozele tunsorilor</h3>
      <div className="muted small">
        Primele 3 apar pe prima pagină a aplicației, în cardul TAF Identity, cu pozele TAF în stil Gen Z (din salon); toate apar la recomandările consilierului. „Refă cu AI” face o poză nouă. O poză
        proprie (de la salon) apare în locul celei făcute cu AI, la fel și pe prima pagină. Pe telefoane se vede după ce clientul redeschide aplicația.
      </div>
      {!d ? (
        <Loading error={list.error} />
      ) : (
        rows.map((x) => (
          <div key={x.key} className="row" style={{ alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ minWidth: 170 }}>
              <b>{x.name}</b>
              {x.onHome ? <div className="muted small">pe prima pagină</div> : null}
            </div>
            {!x.photo ? (
              <>
                <div className="thumb">
                  <img src={`/v1/advisor/style/${x.key}${x.onHome ? '?bw=1&' : '?'}v=${d.v}`} alt="" />
                </div>
                {x.bundled ? (
                  <span className="muted small">poză TAF (stil Gen Z)</span>
                ) : (
                  <button className="ghost sm" disabled={busy} onClick={() => run(async () => list.setData(await api('POST', `/admin/advisor/styles/${x.key}/regenerate`)))}>
                    Refă cu AI
                  </button>
                )}
              </>
            ) : null}
            <ImagePicker value={x.photo} maxPx={1200} onChange={(photo) => run(async () => list.setData(await api('PUT', `/admin/advisor/styles/${x.key}`, { photo })))} />
          </div>
        ))
      )}
      {d ? (
        <button className="ghost sm" style={{ justifySelf: 'start' }} onClick={() => setAll((v) => !v)}>
          {all ? 'Arată doar cele de pe prima pagină' : `Arată toate cele ${d.styles.length} tunsori`}
        </button>
      ) : null}
      {error ? <div className="err">{error}</div> : null}
    </div>
  );
}

type TeamMember = { id: string; email: string; name: string; barberId: string | null; role: Role; locationId?: string | null; permissions: Record<Perm, boolean>; sessions?: number };

function Team({ me }: { me: Me }) {
  const data = useLoad(() =>
    Promise.all([api<TeamMember[]>('GET', '/admin/admins'), api<Barber[]>('GET', '/admin/barbers'), api<Location[]>('GET', '/admin/locations')]),
  );
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('barber');
  const [barberId, setBarberId] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const { busy, error, run } = useAction();
  const [admins, barbers, locations] = data.data ?? [[], [], []];
  const patch = (id: string, body: object) => run(async () => (await api('PATCH', `/admin/admins/${id}`, body), data.reload()));

  return (
    <div className="card grid">
      <h2 id="set-echipa" style={{ margin: 0, scrollMarginTop: 16 }}>Utilizatori și roluri</h2>
      <p className="muted small" style={{ margin: 0 }}>
        Fiecare cont are un rol, iar drepturile rolului le poți schimba pe fiecare om în parte. Același cont merge în panou și în aplicație, la Cont → Echipă.
        Legătura cu un frizer arată în ce coloană din calendar lucrează contul.
      </p>
      {admins.map((a) => (
        <div key={a.id} style={{ borderBottom: '1px solid var(--border)', paddingBottom: 10 }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <span>
              {a.name || a.email} <span className="muted small">{a.email}</span>{' '}
              <span className="muted small">· {a.sessions ? `conectat pe ${a.sessions === 1 ? 'un dispozitiv' : `${a.sessions} dispozitive`}` : 'deconectat'}</span>
            </span>
            {a.id !== me.id ? (
              <span className="row" style={{ gap: 6 }}>
                {a.sessions ? (
                  <button
                    className="ghost sm"
                    disabled={busy}
                    onClick={() =>
                      confirm(`Deconectezi ${a.name || a.email} de pe toate dispozitivele? Va trebui să intre din nou cu parola.`) &&
                      run(async () => (await api('POST', `/admin/admins/${a.id}/logout`), data.reload()))
                    }
                  >
                    Deconectează
                  </button>
                ) : null}
                <button className="danger sm" onClick={() => confirm(`Ștergi contul de acces ${a.email}? Se șterge doar intrarea în panou și aplicație. Frizerul din calendar, cu programările, prețurile și albumul lui, rămâne; îi poți face oricând un cont nou.`) && run(async () => (await api('DELETE', `/admin/admins/${a.id}`), data.reload()))}>
                  Șterge
                </button>
              </span>
            ) : (
              <span className="muted small">tu</span>
            )}
          </div>
          {editing === a.id ? (
            <div className="grid two" style={{ marginTop: 8 }}>
              <Field label="Nume">
                <input value={editName} onChange={(e) => setEditName(e.target.value)} />
              </Field>
              <Field label="E-mail (cu el intră în panou și în aplicație)">
                <input type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} />
              </Field>
              <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                <button
                  className="sm"
                  disabled={busy || !editEmail.trim()}
                  onClick={() =>
                    run(async () => {
                      await api('PATCH', `/admin/admins/${a.id}`, { name: editName, email: editEmail });
                      setEditing(null);
                      data.reload();
                    })
                  }
                >
                  Salvează
                </button>
                <button className="ghost sm" disabled={busy} onClick={() => setEditing(null)}>
                  Renunță
                </button>
              </div>
              <div className="muted small">
                Parola rămâne aceeași. Dacă n-o mai știe, apasă „Am uitat parola” în panou sau în aplicație și primește un cod pe e-mailul nou.
              </div>
            </div>
          ) : (
            <button
              className="link small"
              style={{ marginTop: 4 }}
              disabled={busy}
              onClick={() => {
                setEditing(a.id);
                setEditName(a.name);
                setEditEmail(a.email);
              }}
            >
              Schimbă numele sau e-mailul
            </button>
          )}
          <div className="grid two" style={{ marginTop: 8 }}>
            <Field label="Rol">
              <select value={a.role} disabled={a.id === me.id || busy} onChange={(e) => patch(a.id, { role: e.target.value, permissions: {} })}>
                {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Frizer în calendar">
              <select value={a.barberId ?? ''} disabled={busy} onChange={(e) => patch(a.id, { barberId: e.target.value || null })}>
                <option value="">Niciunul</option>
                {barbers.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </Field>
            {a.role === 'location_admin' ? (
              <Field label="Locația lui">
                <select value={a.locationId ?? ''} disabled={busy} onChange={(e) => patch(a.id, { locationId: e.target.value || null })}>
                  <option value="">Toate locațiile</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
          </div>
          <div className="muted small">{ROLE_HELP[a.role]}</div>
          {a.role !== 'org_admin' ? (
            <div className="grid" style={{ gap: 4, marginTop: 8 }}>
              {(Object.keys(PERM_LABELS) as Perm[]).map((p) => (
                <label key={p} className="check small">
                  <input type="checkbox" checked={a.permissions[p]} disabled={busy} onChange={(e) => patch(a.id, { permissions: { ...a.permissions, [p]: e.target.checked } })} />
                  {PERM_LABELS[p]}
                </label>
              ))}
            </div>
          ) : null}
        </div>
      ))}
      <h3 style={{ margin: '6px 0 0' }}>Cont nou</h3>
      <div className="grid two">
        <Field label="Nume">
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="E-mail">
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Parolă inițială (minim 10 caractere)">
          <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="Rol">
          <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Frizer în calendar">
          <select value={barberId} onChange={(e) => setBarberId(e.target.value)}>
            <option value="">Niciunul</option>
            {barbers.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="muted small">{ROLE_HELP[role]}</div>
      {error ? <div className="err">{error}</div> : null}
      <div>
        <button
          disabled={busy || !email || password.length < 10}
          onClick={() =>
            run(async () => {
              await api('POST', '/admin/admins', { email, name, password, role, barberId: barberId || null });
              setEmail('');
              setName('');
              setPassword('');
              data.reload();
            })
          }
        >
          Adaugă cont
        </button>
      </div>
    </div>
  );
}

/** Poza de profil a frizerului legat de cont: o vede clientul când alege frizerul, și apare în calendar. */
function MyPhoto({ me }: { me: Me }) {
  const [url, setUrl] = useState<string | null>(me.barberPhotoUrl ?? null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const upload = async (f: File) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = (await uploadImageTo('/v1/admin/me/photo', f, { maxPx: 600 })) as { photoUrl: string };
      setUrl(r.photoUrl);
      setMsg({ ok: true, text: 'Gata, poza nouă apare în aplicație și în calendar.' });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!confirm('Scoți poza de profil?')) return;
    try {
      await api('DELETE', '/admin/me/photo');
      setUrl(null);
      setMsg({ ok: true, text: 'Poza a fost scoasă.' });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    }
  };
  const [bio, setBio] = useState(me.barberProfile?.bio ?? '');
  const [nickname, setNickname] = useState(me.barberProfile?.nickname ?? '');
  const save = useAction();
  const [saved, setSaved] = useState(false);
  const saveText = () =>
    save.run(async () => {
      setSaved(false);
      await api('PATCH', '/admin/me/profile', { bio, nickname });
      setSaved(true);
    });
  return (
    <div className="card grid">
      <h2 id="set-poza" style={{ margin: 0, scrollMarginTop: 16 }}>Profilul meu</h2>
      <div className="muted small">
        Clienții îl văd când își aleg frizerul în aplicație. O poză cu fața, luminoasă, arată cel mai bine.
        {me.barberProfile?.rank ? ` Rangul tău: ${me.barberProfile.rank} (îl schimbă patronul).` : ''}
      </div>
      <div className="row" style={{ alignItems: 'center', gap: 14 }}>
        <div className="thumb round" style={{ width: 88, height: 88 }}>{url ? <img src={url} alt="" /> : <span className="muted small">fără poză</span>}</div>
        <label className={`btn ghost sm${busy ? ' disabled' : ''}`}>
          {busy ? 'Se urcă…' : url ? 'Schimbă poza' : 'Încarcă poză'}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            hidden
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) upload(f);
            }}
          />
        </label>
        {url ? (
          <button className="ghost sm" onClick={remove} disabled={busy}>
            Scoate
          </button>
        ) : null}
      </div>
      {msg ? <div className={msg.ok ? 'small' : 'err small'} style={msg.ok ? { color: 'var(--success)' } : undefined}>{msg.text}</div> : null}
      <Field label="Poreclă (opțional, apare lângă nume)">
        <input value={nickname} onChange={(e) => (setNickname(e.target.value), setSaved(false))} placeholder="ex. Flo" maxLength={40} style={{ maxWidth: 260 }} />
      </Field>
      <Field label="Despre mine">
        <textarea
          value={bio}
          onChange={(e) => (setBio(e.target.value), setSaved(false))}
          maxLength={1000}
          style={{ minHeight: 80 }}
          placeholder="ex. 8 ani de experiență, specializat pe fade și barbă."
        />
      </Field>
      <div className="row">
        <button disabled={save.busy} onClick={saveText}>
          Salvează
        </button>
        {saved ? <span className="small" style={{ color: 'var(--success)' }}>Salvat.</span> : null}
        {save.error ? <span className="err small">{save.error}</span> : null}
      </div>
    </div>
  );
}

function Password() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <div className="card grid">
      <h2 id="set-parola" style={{ margin: 0, scrollMarginTop: 16 }}>Schimbă parola</h2>
      <div className="grid two">
        <Field label="Parola actuală">
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label="Parola nouă (minim 10 caractere)">
          <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
      </div>
      {error ? <div className="err">{error}</div> : null}
      <div className="row">
        <button
          disabled={busy || !current || next.length < 10}
          onClick={() =>
            run(async () => {
              await api('POST', '/admin/me/password', { current, next });
              setCurrent('');
              setNext('');
              setDone(true);
            })
          }
        >
          Schimbă
        </button>
        {done ? <span className="success small">Parola a fost schimbată. Celelalte dispozitive au fost deconectate.</span> : null}
      </div>
    </div>
  );
}

function Sessions() {
  const [msg, setMsg] = useState('');
  const { busy, error, run } = useAction();
  return (
    <div className="card grid">
      <h2 id="set-sesiuni" style={{ margin: 0, scrollMarginTop: 16 }}>Deconectare</h2>
      <p className="muted small" style={{ margin: 0 }}>
        Ai uitat contul deschis pe alt calculator sau telefon? Îl poți închide de aici.
      </p>
      {error ? <div className="err">{error}</div> : null}
      <div className="row">
        <button
          className="ghost"
          onClick={async () => {
            await api('POST', '/admin/logout').catch(() => undefined);
            setToken(null);
            location.hash = '';
            location.reload();
          }}
        >
          Ieși din cont
        </button>
        <button
          className="ghost"
          disabled={busy}
          onClick={() =>
            run(async () => {
              const r = await api<{ loggedOut: number }>('POST', '/admin/me/logout-others');
              setMsg(r.loggedOut ? `Am închis ${r.loggedOut === 1 ? 'o sesiune' : `${r.loggedOut} sesiuni`} pe alte dispozitive.` : 'Nu erai conectat pe alte dispozitive.');
            })
          }
        >
          Ieși de pe celelalte dispozitive
        </button>
        {msg ? <span className="success small">{msg}</span> : null}
      </div>
    </div>
  );
}

type Msg = { id: number; channel: string; kind: string; recipient: string; status: string; error: string | null; created_at: string };
const KIND: Record<string, string> = {
  otp: 'Cod login',
  confirm: 'Confirmare',
  cancel: 'Anulare',
  reminder_24h: 'Reminder 24h',
  reminder_2h: 'Reminder 2h',
  campaign: 'Campanie',
  server_error: 'Alertă erori server',
};

function MessageLog() {
  const log = useLoad(() => api<Msg[]>('GET', '/admin/messages'));
  return (
    <div className="card">
      <h2 id="set-mesaje" style={{ scrollMarginTop: 16 }}>Mesaje trimise (ultimele 200)</h2>
      {!log.data ? (
        <Loading error={log.error} />
      ) : log.data.length === 0 ? (
        <p className="muted small">Niciun mesaj încă.</p>
      ) : (
        <div className="table-wrap" style={{ maxHeight: 360, overflowY: 'auto' }}>
          <table>
            <tbody>
              {log.data.map((m) => (
                <tr key={m.id}>
                  <td className="small">
                    {date(m.created_at.replace(' ', 'T') + (m.created_at.endsWith('Z') ? '' : 'Z'))},{' '}
                    {time(m.created_at.replace(' ', 'T') + (m.created_at.endsWith('Z') ? '' : 'Z'))}
                  </td>
                  <td className="small">{m.channel.toUpperCase()}</td>
                  <td className="small">{KIND[m.kind] ?? m.kind}</td>
                  <td className="small">{m.recipient}</td>
                  <td className="small">
                    {m.status === 'sent' ? (m.error === 'test-mode' ? <span className="muted">test (neconectat)</span> : <span className="success">trimis</span>) : <span className="danger" title={m.error ?? ''}>eșuat</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

type AppError = { at: string; platform: string; version: string; fatal: boolean; message: string; stack: string; client: string | null };

/** Erorile trimise de aplicația de pe telefoane (după o închidere neașteptată), ca să le putem repara. */
function AppErrors() {
  const list = useLoad(() => api<AppError[]>('GET', '/admin/app-errors'));
  const [open, setOpen] = useState<number | null>(null);
  return (
    <div className="card grid">
      <h2 id="set-erori" style={{ margin: 0, scrollMarginTop: 16 }}>Erori din aplicație</h2>
      <p className="muted small" style={{ margin: 0 }}>
        Când aplicația se închide neașteptat sau un ecran nu se poate afișa, eroarea apare aici (fără date personale, doar numele contului dacă era logat).
      </p>
      {!list.data ? (
        <Loading error={list.error} />
      ) : !list.data.length ? (
        <div className="muted small">Nicio eroare.</div>
      ) : (
        list.data.map((e, i) => (
          <div key={i} style={{ borderBottom: '1px solid var(--border)', paddingBottom: 8 }}>
            <div className="small">
              <b>{new Date(e.at).toLocaleString('ro-RO')}</b> · {e.platform} {e.version} {e.fatal ? '· a închis aplicația' : ''} {e.client ? `· ${e.client}` : ''}
            </div>
            <div style={{ wordBreak: 'break-word' }}>{e.message}</div>
            {e.stack ? (
              <button className="ghost sm" onClick={() => setOpen(open === i ? null : i)}>
                {open === i ? 'Ascunde detaliile' : 'Detalii'}
              </button>
            ) : null}
            {open === i ? <pre className="small" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{e.stack}</pre> : null}
          </div>
        ))
      )}
    </div>
  );
}

type GooglePlace = { placeId: string; name: string; mapsUrl: string; rating: number | null; count: number | null; updatedAt: string | null; error: string | null; hasKey: boolean };

/** Nota de pe Google citită automat (de două ori pe zi), cu buton de actualizare acum și, la nevoie, salonul ales după Place ID. */
function GoogleRatingBox({ onSynced }: { onSynced: (rating: number | null, count: number | null) => void }) {
  const st = useLoad(() => api<GooglePlace>('GET', '/admin/google-rating'));
  const [g, setG] = useState<GooglePlace | null>(null);
  const [placeId, setPlaceId] = useState('');
  const { busy, error, run } = useAction();
  useEffect(() => {
    setG(st.data);
    setPlaceId(st.data?.placeId ?? '');
  }, [st.data]);
  if (!g) return null;
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 12 }}>
      <b>Nota din Google, actualizată automat</b>
      {!g.hasKey ? (
        <p className="muted small" style={{ margin: 0 }}>
          Oprită: lipsește cheia Google Places pe server (GOOGLE_PLACES_KEY). Până atunci se folosesc cifrele scrise mai sus.
        </p>
      ) : (
        <>
          <p className="small" style={{ margin: 0 }}>
            {g.rating ? `★ ${String(g.rating).replace('.', ',')} · ${g.count ?? 0} recenzii` : 'Încă necitită'}
            {g.name ? ` · ${g.name}` : ''}
            {g.updatedAt ? ` · verificată ${new Date(g.updatedAt).toLocaleString('ro-RO', { timeZone: 'Europe/Bucharest' })}` : ''}
            {g.mapsUrl ? (
              <>
                {' · '}
                <a href={g.mapsUrl} target="_blank" rel="noreferrer">
                  vezi pe Google
                </a>
              </>
            ) : null}
          </p>
          {g.error ? <div className="err small">Google a răspuns: {g.error}</div> : null}
          <p className="muted small" style={{ margin: 0 }}>
            Se actualizează singură de două ori pe zi și înlocuiește cifrele de mai sus. Dacă a găsit alt salon, lipiți aici Place ID-ul vostru (îl găsiți
            căutând „Place ID Finder” Google) și apăsați Actualizează.
          </p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input value={placeId} placeholder="Place ID (opțional)" style={{ flex: '1 1 220px' }} onChange={(e) => setPlaceId(e.target.value)} />
            <button
              className="ghost"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const r = await api<GooglePlace>('POST', '/admin/google-rating/refresh', { placeId });
                  setG(r);
                  if (r.rating) onSynced(r.rating, r.count);
                })
              }
            >
              Actualizează acum
            </button>
          </div>
          {error ? <div className="err small">{error}</div> : null}
        </>
      )}
    </div>
  );
}
