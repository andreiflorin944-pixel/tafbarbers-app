import { useEffect, useState, type ReactNode } from 'react';
import { api, getToken, uploadImageTo, type Barber, type Client, type ClientPhoto, type Me, type Service } from '../api';
import { Field, Loading, Modal, useAction, useLoad, useSub } from '../ui';
import { excelDate, readTable } from '../sheet';
import { date, lei, STATUS, time } from '../util';
import { ClientBonuses } from './Referrals';
import { ClientSubscriptions } from './Subscriptions';
import { ClientDebts, ClientFreeServices, ClientGiftCards } from './ClientWallet';
import { DuplicatesNotice, MergeWithOther } from './Duplicates';

async function download(ext: 'csv' | 'xlsx') {
  const res = await fetch(`/v1/admin/clients.${ext}`, { headers: { Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) return alert('Exportul nu a mers.');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = `clienti-tafbarbers-${new Date().toISOString().slice(0, 10)}.${ext}`;
  a.click();
  URL.revokeObjectURL(url);
}

type Seg = 'all' | 'new' | 'top' | 'risk' | 'expired' | 'booked' | 'birthday' | 'club';
type SortKey = 'rank' | 'spent' | 'last' | 'name' | 'visits' | 'newest';
type Item = {
  id: string;
  rank: number | null;
  name: string;
  phone: string;
  email: string | null;
  birthDate: string | null;
  photoUrl: string | null;
  app: boolean;
  barberId: string | null;
  visits: number;
  spent: number;
  cancelled: number;
  cancelledAmount: number;
  noShows: number;
  noShowAmount: number;
  avg: number;
  interval: number | null;
  upcoming: number;
  upcomingAmount: number;
  firstVisit: string | null;
  lastVisit: string | null;
  nextVisit: string | null;
  clubVia: 'sub' | 'manual' | null;
  tags: Record<Exclude<Seg, 'all'>, boolean>;
};
type ListRes = { counts: Record<Seg, number>; total: number; rows: Item[] };

const SEGS: Array<{ k: Seg; label: string; hint: string; dot?: string }> = [
  { k: 'all', label: 'Toți clienții', hint: 'în baza ta' },
  { k: 'new', label: 'Nou', hint: 'prima vizită în ultimele 30 de zile', dot: '#3fae5a' },
  { k: 'top', label: 'Top 100', hint: 'după cât au cheltuit în total', dot: '#3b6fe0' },
  { k: 'risk', label: 'În situație de risc', hint: 'neprezentări sau multe anulări', dot: '#e5625e' },
  { k: 'expired', label: 'Expirat', hint: 'ar fi trebuit să revină de mult în vizită', dot: '#f0a020' },
  { k: 'booked', label: 'Rezervat', hint: 'au o programare viitoare', dot: '#8a8a90' },
  { k: 'birthday', label: 'Zi de naștere', hint: 'în următoarele 7 zile', dot: '#c45ad6' },
  { k: 'club', label: 'Membri TAF Club', hint: 'abonament activ sau puși de mână', dot: '#F5C542' },
];
const CLUB_VIA = { sub: 'abonament', manual: 'pus de mână' } as const;
const SORT_LABEL: Record<SortKey, string> = {
  rank: 'Clasament – primul loc',
  spent: 'Suma cheltuită – de la cea mai mare',
  last: 'Ultima vizită – cele mai recente',
  name: 'Nume – de la A la Z',
  visits: 'Vizite – cele mai multe',
  newest: 'Cei mai noi clienți',
};
const PAGE = 50;
const VIEW_KEY = 'taf-clients-view';
const DAY_MS = 86_400_000;

function readView(): { dense: boolean; table: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}');
    return { dense: !!v.dense, table: !!v.table };
  } catch {
    return { dense: false, table: false };
  }
}
/** 37685 → „37,7k lei” (pe carduri); sub o mie, suma întreagă. */
const kLei = (n: number) => (n >= 1000 ? `${(n / 1000).toLocaleString('ro-RO', { maximumFractionDigits: 1 })}k lei` : `${Math.round(n).toLocaleString('ro-RO')} lei`);
const fullLei = (n: number) => `${n.toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei`;
const daysSince = (iso: string) => Math.floor((Date.now() - Date.parse(iso)) / DAY_MS);
function ago(iso: string) {
  const d = daysSince(iso);
  if (d < 1) return 'azi';
  if (d < 30) return `acum ${d}z`;
  if (d < 365) return `acum ${Math.floor(d / 30)}l`;
  return `acum ${Math.floor(d / 365)}a`;
}
function until(iso: string) {
  const d = Math.round((new Date(iso).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / DAY_MS);
  return d <= 0 ? 'Azi' : d === 1 ? 'Mâine' : `în ${d}z`;
}
const bday = (b: string) => `${b.slice(8, 10)}.${b.slice(5, 7)}`;
const dmy = (iso: string) => new Date(iso).toLocaleDateString('ro-RO', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Bucharest' });

export function ClientsPage({ me }: { me: Me }) {
  const [open, setOpen] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [reload, setReload] = useState(0);
  // #/clients/<id> deschide direct fișa (de ex. din calendar).
  const sub = useSub();
  useEffect(() => {
    if (sub) setOpen(sub);
  }, [sub]);
  const refresh = () => setReload((n) => n + 1);

  return (
    <>
      <div className="head">
        <h1>Clienți</h1>
        <div className="row">
          {me.owner ? (
            <>
              <button className="ghost" onClick={() => setImporting(true)}>
                ⤒ Import clienți
              </button>
              <button className="ghost" onClick={() => download('xlsx')} title="Descarcă lista în Excel">
                ⤓ Export
              </button>
              <button className="ghost sm" onClick={() => download('csv')} title="Descarcă lista în CSV">
                CSV
              </button>
            </>
          ) : null}
          {me.permissions.contacts ? (
            <button className="cl-add" onClick={() => setAdding(true)} title="Client nou" aria-label="Client nou">
              +
            </button>
          ) : null}
        </div>
      </div>
      {me.owner ? <DuplicatesNotice key={reload} /> : null}
      {me.permissions.contacts ? <ClientList reload={reload} onOpen={setOpen} /> : <SearchOnly onOpen={setOpen} reload={reload} />}
      {open ? (
        <ClientModal
          id={open}
          canDelete={me.owner}
          canConsents={me.owner || me.permissions.contacts}
          onClose={() => {
            setOpen(null);
            if (sub) location.hash = '#/clients';
          }}
          onChange={refresh}
          onOpen={setOpen}
        />
      ) : null}
      {importing ? <ImportModal onClose={() => setImporting(false)} onDone={refresh} /> : null}
      {adding ? (
        <NewClient
          onClose={() => setAdding(false)}
          onDone={(id) => {
            setAdding(false);
            refresh();
            setOpen(id);
          }}
        />
      ) : null}
    </>
  );
}

/** Lista ca în Barberly: carduri de filtrare, căutare, frizer, sortare, compact/complet, carduri sau tabel. */
function ClientList({ reload, onOpen }: { reload: number; onOpen: (id: string) => void }) {
  const [seg, setSeg] = useState<Seg>('all');
  const [barber, setBarber] = useState('');
  const [sort, setSort] = useState<SortKey>('rank');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [view, setView] = useState(readView);
  const [limit, setLimit] = useState(PAGE);
  const barbers = useLoad(() => api<Barber[]>('GET', '/admin/barbers'));
  const params = new URLSearchParams({ segment: seg, sort, q: query, barber, limit: String(limit) }).toString();
  const list = useLoad(() => api<ListRes>('GET', `/admin/clients/list?${params}`), [params, reload]);
  const data = list.data;
  // Cât timp sosesc rândurile cerute cu „Arată încă”.
  const loading = !!data && data.rows.length < Math.min(limit, data.total);
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q.trim());
      setLimit(PAGE);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const setV = (v: Partial<typeof view>) => {
    const n = { ...view, ...v };
    setView(n);
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(n));
    } catch {
      /* fără memorare */
    }
  };
  const byId = new Map((barbers.data ?? []).map((b) => [b.id, b]));

  return (
    <>
      <div className="cl-segs">
        {SEGS.map((x) => (
          <button key={x.k} className={`cl-seg${seg === x.k ? ' on' : ''}`} onClick={() => (setSeg(x.k), setLimit(PAGE))}>
            <span className="cl-seg-label">
              {x.dot ? <i style={{ background: x.dot }} /> : null}
              {x.label}
            </span>
            <b>{data ? data.counts[x.k].toLocaleString('ro-RO') : '…'}</b>
            <span className="cl-seg-hint">{x.hint}</span>
          </button>
        ))}
      </div>
      <div className="card cl-bar">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Caută după nume, telefon sau e-mail" className="cl-search" />
        <label className="cl-pick">
          <span>Frizerul:</span>
          <select value={barber} onChange={(e) => (setBarber(e.target.value), setLimit(PAGE))}>
            <option value="">Oricare</option>
            {(barbers.data ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <span style={{ flex: 1 }} />
        <label className="cl-pick">
          <span>Sortare:</span>
          <select value={sort} onChange={(e) => (setSort(e.target.value as SortKey), setLimit(PAGE))} disabled={seg === 'birthday'} title={seg === 'birthday' ? 'La zile de naștere: cine își serbează primul' : undefined}>
            {(Object.keys(SORT_LABEL) as SortKey[]).map((k) => (
              <option key={k} value={k}>
                {SORT_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
        <div className="cl-toggle">
          <button className={view.dense ? 'on' : ''} onClick={() => setV({ dense: true })}>
            Compact
          </button>
          <button className={view.dense ? '' : 'on'} onClick={() => setV({ dense: false })}>
            Complet
          </button>
        </div>
        <div className="cl-toggle">
          <button className={view.table ? '' : 'on'} onClick={() => setV({ table: false })} title="Carduri" aria-label="Carduri">
            ▦
          </button>
          <button className={view.table ? 'on' : ''} onClick={() => setV({ table: true })} title="Tabel" aria-label="Tabel">
            ☰
          </button>
        </div>
      </div>
      {!data ? (
        <Loading error={list.error} />
      ) : data.rows.length === 0 ? (
        <p className="muted">{query || seg !== 'all' || barber ? 'Niciun client găsit.' : 'Încă nu există clienți. Apar aici după prima programare sau după un import.'}</p>
      ) : view.table ? (
        <ClientTable rows={data.rows} onOpen={onOpen} />
      ) : (
        <div className="grid" style={{ gap: 10 }}>
          {data.rows.map((c) => (
            <ClientCard key={c.id} c={c} dense={view.dense} barber={c.barberId ? byId.get(c.barberId) : undefined} onOpen={() => onOpen(c.id)} />
          ))}
        </div>
      )}
      {data && data.total > data.rows.length ? (
        <div className="row" style={{ justifyContent: 'center', marginTop: 14 }}>
          <button className="ghost" disabled={loading} onClick={() => setLimit((n) => n + PAGE)}>
            {loading ? 'Se încarcă…' : `Arată încă ${Math.min(PAGE, data.total - data.rows.length)} (din ${data.total.toLocaleString('ro-RO')})`}
          </button>
        </div>
      ) : data && data.total ? (
        <div className="muted small" style={{ textAlign: 'center', marginTop: 12 }}>
          {data.total.toLocaleString('ro-RO')} {data.total === 1 ? 'client' : 'clienți'}
        </div>
      ) : null}
    </>
  );
}

function Stat({ label, value, sub, danger }: { label: string; value: ReactNode; sub?: ReactNode; danger?: boolean }) {
  return (
    <div className="cl-stat">
      <span className={danger ? 'cl-danger' : undefined}>{label}</span>
      <b className={danger ? 'cl-danger' : undefined}>{value}</b>
      {sub !== undefined ? <small className={danger ? 'cl-danger' : undefined}>{sub}</small> : null}
    </div>
  );
}

function ClientCard({ c, dense, barber, onOpen }: { c: Item; dense: boolean; barber?: Barber; onOpen: () => void }) {
  const bd = c.birthDate && c.tags.birthday;
  return (
    <button className={`cl-card${dense ? ' dense' : ''}`} onClick={onOpen}>
      <div className="cl-rank">
        <b>{c.rank ? `#${c.rank}` : '–'}</b>
        <span>loc</span>
      </div>
      <div className="cl-main">
        <div className="cl-name">
          <span>{c.name || <span className="muted">fără nume</span>}</span>
          {c.tags.top ? <span className="cl-tag top">♛ Top 100</span> : null}
          {c.tags.new ? <span className="cl-tag new">Nou</span> : null}
          {c.tags.risk ? <span className="cl-tag risk">⚠ În situație de risc</span> : null}
          {c.tags.expired ? <span className="cl-tag exp">◷ Expirat</span> : null}
          {c.clubVia ? <span className="cl-tag club">★ TAF Club · {CLUB_VIA[c.clubVia]}</span> : null}
          {c.lastVisit ? <span className={`cl-when${c.tags.expired ? ' late' : ''}`}>↺ {ago(c.lastVisit)}</span> : null}
          {c.nextVisit ? <span className="cl-when next">▣ {until(c.nextVisit)}</span> : null}
        </div>
        <div className="cl-line">
          {c.phone ? <span>☏ {c.phone}</span> : null}
          {c.email ? <span>✉ {c.email}</span> : null}
          {c.birthDate ? <span className={bd ? 'cl-bday' : undefined}>🎂 {bday(c.birthDate)}</span> : null}
          {c.app ? <span className="cl-app" title="Are cont în aplicație">📱 aplicație</span> : null}
          {barber ? (
            <span className="cl-barber">
              {barber.photoUrl ? <img src={barber.photoUrl} alt="" /> : <i>{barber.initials}</i>}
              {barber.name}
            </span>
          ) : null}
        </div>
        {dense ? null : (
          <div className="cl-line muted">
            <span>
              Prima vizită <b>{c.firstVisit ? dmy(c.firstVisit) : '—'}</b>
            </span>
            <span>
              Ultima <b>{c.lastVisit ? dmy(c.lastVisit) : '—'}</b>
            </span>
            <span>
              Următoarea <b>{c.nextVisit ? dmy(c.nextVisit) : '—'}</b>
            </span>
          </div>
        )}
      </div>
      <div className="cl-stats">
        <Stat label="Finalizate" value={c.visits} sub={kLei(c.spent)} />
        <Stat label="Anulate" value={c.cancelled} sub={kLei(c.cancelledAmount)} />
        <Stat label="Neprezentări" value={c.noShows || '—'} sub={c.noShows ? kLei(c.noShowAmount) : ''} danger={c.noShows > 0} />
        <Stat label="Cheltuiala medie" value={c.visits ? kLei(c.avg) : '—'} sub="pe vizită" />
        {dense ? null : (
          <>
            <Stat label="Interval" value={c.interval ? `${c.interval}z` : '—'} sub="între vizite" />
            <Stat label="Urmează" value={c.upcoming || '—'} sub={c.upcoming ? kLei(c.upcomingAmount) : ''} />
          </>
        )}
      </div>
      <span className="cl-chev">›</span>
    </button>
  );
}

function ClientTable({ rows, onOpen }: { rows: Item[]; onOpen: (id: string) => void }) {
  return (
    <div className="card table-wrap" style={{ padding: 0 }}>
      <table className="cl-table">
        <thead>
          <tr>
            <th>Loc</th>
            <th>Nume</th>
            <th>Telefon</th>
            <th>E-mail</th>
            <th>Zi de naștere</th>
            <th className="num">Vizite</th>
            <th className="num">Total</th>
            <th className="num">Cheltuială medie</th>
            <th className="num">Anulate</th>
            <th className="num">Neprezentări</th>
            <th>Ultima vizită</th>
            <th className="num">Interval</th>
            <th className="num">Urmează</th>
            <th>Prima vizită</th>
            <th>Următoarea</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id} className="click" onClick={() => onOpen(c.id)}>
              <td className="muted">{c.rank ? `#${c.rank}` : '–'}</td>
              <td>
                <b>{c.name || <span className="muted">fără nume</span>}</b>
                {c.tags.top ? ' ♛' : ''}
                {c.tags.risk ? <span className="cl-danger"> ⚠</span> : ''}
                {c.clubVia ? <span className="cl-club" title={`Membru TAF Club (${CLUB_VIA[c.clubVia]})`}> ★</span> : ''}
              </td>
              <td>{c.phone || '—'}</td>
              <td>{c.email || '—'}</td>
              <td>{c.birthDate ? dmy(c.birthDate + 'T12:00:00Z') : '—'}</td>
              <td className="num">{c.visits}</td>
              <td className="num">{fullLei(c.spent)}</td>
              <td className="num">{c.visits ? fullLei(c.avg) : '—'}</td>
              <td className="num">{c.cancelled ? `${c.cancelled} (${fullLei(c.cancelledAmount)})` : '—'}</td>
              <td className={`num${c.noShows ? ' cl-danger' : ''}`}>{c.noShows ? `${c.noShows} (${fullLei(c.noShowAmount)})` : '—'}</td>
              <td>{c.lastVisit ? dmy(c.lastVisit) : '—'}</td>
              <td className="num">{c.interval ? `${c.interval}z` : '—'}</td>
              <td className="num">{c.upcoming ? `${c.upcoming} (${fullLei(c.upcomingAmount)})` : '—'}</td>
              <td>{c.firstVisit ? dmy(c.firstVisit) : '—'}</td>
              <td>{c.nextVisit ? dmy(c.nextVisit) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Fără dreptul de a vedea contactele: doar căutare după nume sau după tot numărul de telefon. */
function SearchOnly({ onOpen, reload }: { onOpen: (id: string) => void; reload: number }) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const list = useLoad(() => api<Client[]>('GET', `/admin/clients?q=${encodeURIComponent(query)}`), [query, reload]);
  useEffect(() => {
    const t = setTimeout(() => setQuery(q), 300);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Caută după nume sau numărul complet" style={{ maxWidth: 360, marginBottom: 14 }} />
      {!list.data ? (
        <Loading error={list.error} />
      ) : list.data.length === 0 ? (
        <p className="muted">{query ? 'Niciun client găsit.' : 'Scrie numele clientului sau tot numărul lui de telefon.'}</p>
      ) : (
        <div className="card table-wrap" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th>Nume</th>
                <th>Telefon</th>
                <th>Vizite</th>
                <th>Ultima</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((c) => (
                <tr key={c.id} className="click" onClick={() => onOpen(c.id)}>
                  <td>{c.name || <span className="muted">fără nume</span>}</td>
                  <td>{c.phone}</td>
                  <td>{c.visits ?? 0}</td>
                  <td>{c.lastVisit ? date(c.lastVisit) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** Client nou adăugat de mână. */
function NewClient({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const [f, setF] = useState({ name: '', phone: '', email: '', birthDate: '', notes: '' });
  const { busy, error, run } = useAction();
  const save = () =>
    run(async () => {
      const r = await api<{ id: string }>('POST', '/admin/clients', { ...f, birthDate: f.birthDate || null });
      onDone(r.id);
    });
  return (
    <Modal title="Client nou" onClose={onClose}>
      <div className="grid">
        <div className="grid two">
          <Field label="Nume">
            <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
          </Field>
          <Field label="Telefon">
            <input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="07xx xxx xxx" />
          </Field>
          <Field label="E-mail (opțional)">
            <input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          </Field>
          <Field label="Data nașterii (opțional)">
            <input type="date" value={f.birthDate} onChange={(e) => setF({ ...f, birthDate: e.target.value })} />
          </Field>
        </div>
        <Field label="Notițe (opțional)">
          <textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </Field>
        <p className="muted small" style={{ margin: 0 }}>
          Clientul nu primește oferte până nu își dă singur acordul, din aplicație.
        </p>
        {error ? <div className="err">{error}</div> : null}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="ghost" onClick={onClose}>
            Renunță
          </button>
          <button disabled={busy || !f.name.trim() || !f.phone.trim()} onClick={save}>
            Adaugă clientul
          </button>
        </div>
      </div>
    </Modal>
  );
}

const FIELDS = [
  { key: 'name', label: 'Nume (sau prenume)', match: /^(?!nume de familie)(nume|name|client|nume (complet|client)|full ?name|first ?name|prenume)/i },
  { key: 'lastName', label: 'Nume de familie (se lipește după)', match: /^(last ?name|surname|nume de familie)/i },
  { key: 'phone', label: 'Telefon', match: /(telefon|phone|mobil|tel\b|nr\.? ?tel)/i },
  { key: 'email', label: 'E-mail', match: /(e-?mail|mail)/i },
  { key: 'birthDate', label: 'Data nașterii', match: /(na[șs]ter|birth|zi(ua)? de)/i },
  { key: 'notes', label: 'Notițe', match: /(noti[țt]|note|observa|comentari)/i },
  // Istoricul din exportul Barberly (opțional): se vede în lista de clienți, adunat cu programările de la noi.
  { key: 'visits', label: 'Vizite', match: /^(visits|vizite)$/i, hist: true },
  { key: 'spent', label: 'Total cheltuit', match: /^(total spent|total cheltuit|suma total)/i, hist: true },
  { key: 'cancelled', label: 'Anulări', match: /^(cancell?ed|anulat[ei]?|anulări)$/i, hist: true },
  { key: 'cancelledAmount', label: 'Suma anulărilor', match: /^(cancell?ed amount|suma anul)/i, hist: true },
  { key: 'noShows', label: 'Neprezentări', match: /^(no-?shows?|neprezentări)$/i, hist: true },
  { key: 'noShowAmount', label: 'Suma neprezentărilor', match: /^(no-?show amount|suma neprezent)/i, hist: true },
  { key: 'firstVisit', label: 'Prima vizită', match: /^(first visit|prima vizit)/i, hist: true },
  { key: 'lastVisit', label: 'Ultima vizită', match: /^(last visit|ultima vizit)/i, hist: true },
  { key: 'barber', label: 'Frizerul', match: /^(barber|frizer|bărbier)/i, hist: true },
] as const;
type FieldKey = (typeof FIELDS)[number]['key'];
const HIST = FIELDS.filter((f) => 'hist' in f).map((f) => f.key);
const noMap = () => Object.fromEntries(FIELDS.map((f) => [f.key, -1])) as Record<FieldKey, number>;
type ImportResult = { created: number; updated: number; unchanged: number; skipped: Array<{ row: number; reason: string }>; skippedCount: number };

/** Import de clienți din Excel sau CSV: alegi fișierul, verifici coloanele, apoi îi adaugi. Telefonul nu se dublează. */
function ImportModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState<string[][] | null>(null);
  const [fileName, setFileName] = useState('');
  const [header, setHeader] = useState(true);
  const [map, setMap] = useState<Record<FieldKey, number>>(noMap);
  const [result, setResult] = useState<ImportResult | null>(null);
  const { busy, error, run, setError } = useAction();

  const pick = async (f: File) => {
    setError(null);
    setResult(null);
    try {
      const t = await readTable(f);
      if (!t.length) throw new Error('Fișierul e gol.');
      setRows(t);
      setFileName(f.name);
      // Ghicim coloanele după antet; dacă primul rând arată ca un telefon, nu e antet.
      const first = t[0];
      const looksHeader = !first.some((c) => /^\+?\d[\d\s.-]{7,}$/.test(c.trim()));
      setHeader(looksHeader);
      const m = noMap();
      if (looksHeader) for (const fd of FIELDS) m[fd.key] = first.findIndex((c, i) => fd.match.test(c.trim()) && !Object.values(m).includes(i));
      else {
        m.phone = first.findIndex((c) => /^\+?\d[\d\s.-]{7,}$/.test(c.trim()));
        m.name = first.findIndex((c, i) => i !== m.phone && /[a-zăâîșț]/i.test(c) && !c.includes('@'));
        m.email = first.findIndex((c) => c.includes('@'));
      }
      setMap(m);
    } catch (e) {
      setRows(null);
      setError(e instanceof Error ? e.message : 'Fișierul nu a putut fi citit.');
    }
  };

  const data = rows ? (header ? rows.slice(1) : rows) : [];
  const cols = rows ? Math.max(...rows.slice(0, 50).map((r) => r.length)) : 0;
  const colName = (i: number) => (header && rows?.[0][i]?.trim()) || `Coloana ${String.fromCharCode(65 + (i % 26))}`;
  const cell = (r: string[], k: FieldKey) => (map[k] >= 0 ? (r[map[k]] ?? '').trim() : '');
  const out = data.map((r) => ({
    name: [cell(r, 'name'), cell(r, 'lastName')].filter(Boolean).join(' '),
    phone: cell(r, 'phone'),
    email: cell(r, 'email'),
    birthDate: excelDate(cell(r, 'birthDate')),
    notes: cell(r, 'notes'),
    ...(HIST.some((k) => map[k] >= 0) && { history: Object.fromEntries(HIST.map((k) => [k, cell(r, k)])) }),
  }));

  // Trimitem pe bucăți, ca serverul să nu depășească limita de interogări pe cerere; rezultatele se adună.
  const [done, setDone] = useState(0);
  const submit = () =>
    run(async () => {
      const total: ImportResult = { created: 0, updated: 0, unchanged: 0, skipped: [], skippedCount: 0 };
      const CHUNK = 40;
      setDone(0);
      for (let i = 0; i < out.length; i += CHUNK) {
        const r = await api<ImportResult>('POST', '/admin/clients/import', { rows: out.slice(i, i + CHUNK), offset: i });
        total.created += r.created;
        total.updated += r.updated;
        total.unchanged += r.unchanged;
        total.skippedCount += r.skippedCount;
        total.skipped.push(...r.skipped);
        setDone(Math.min(out.length, i + CHUNK));
      }
      total.skipped = total.skipped.slice(0, 200);
      setResult(total);
      onDone();
    });

  return (
    <Modal title="Importă clienți" onClose={onClose}>
      <div className="grid">
        <p className="muted small" style={{ margin: 0 }}>
          Alege un fișier Excel (.xlsx) sau CSV cu clienții, de exemplu exportul din Barberly. Ai nevoie cel puțin de telefon. Un număr care există deja nu se dublează: se
          completează doar ce lipsea, iar istoricul din Barberly (vizite, sume) se actualizează. Clienții importați nu primesc oferte până nu își dau singuri acordul (GDPR).
        </p>
        <label className="btn ghost" style={{ justifySelf: 'start' }}>
          {fileName ? `Fișier: ${fileName} (alege altul)` : 'Alege fișierul'}
          <input type="file" accept=".xlsx,.csv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={(e) => e.target.files?.[0] && pick(e.target.files[0])} />
        </label>
        {rows && !result ? (
          <>
            <label className="check small">
              <input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} /> Primul rând e antetul (numele coloanelor)
            </label>
            <div className="grid two">
              {FIELDS.filter((fd) => !('hist' in fd)).map((fd) => (
                <Field key={fd.key} label={fd.label + (fd.key === 'phone' ? ' (obligatoriu)' : '')}>
                  <select value={map[fd.key]} onChange={(e) => setMap({ ...map, [fd.key]: Number(e.target.value) })}>
                    <option value={-1}>nu importa</option>
                    {Array.from({ length: cols }, (_, i) => (
                      <option key={i} value={i}>
                        {colName(i)}
                      </option>
                    ))}
                  </select>
                </Field>
              ))}
            </div>
            <details open={HIST.some((k) => map[k] >= 0)}>
              <summary className="small">Istoricul din Barberly (vizite, sume, anulări){HIST.some((k) => map[k] >= 0) ? ' – găsit în fișier' : ''}</summary>
              <div className="grid two" style={{ marginTop: 8 }}>
                {FIELDS.filter((fd) => 'hist' in fd).map((fd) => (
                  <Field key={fd.key} label={fd.label}>
                    <select value={map[fd.key]} onChange={(e) => setMap({ ...map, [fd.key]: Number(e.target.value) })}>
                      <option value={-1}>nu importa</option>
                      {Array.from({ length: cols }, (_, i) => (
                        <option key={i} value={i}>
                          {colName(i)}
                        </option>
                      ))}
                    </select>
                  </Field>
                ))}
              </div>
              <div className="muted small" style={{ marginTop: 6 }}>
                La reimport, istoricul clienților existenți se actualizează cu cel din fișier.
              </div>
            </details>
            <div className="table-wrap card" style={{ padding: 0 }}>
              <table>
                <thead>
                  <tr>
                    <th>Nume</th>
                    <th>Telefon</th>
                    <th>E-mail</th>
                    <th>Naștere</th>
                  </tr>
                </thead>
                <tbody>
                  {out.slice(0, 5).map((r, i) => (
                    <tr key={i}>
                      <td>{r.name || <span className="muted">–</span>}</td>
                      <td>{r.phone || <span className="err">lipsă</span>}</td>
                      <td>{r.email || <span className="muted">–</span>}</td>
                      <td>{r.birthDate || <span className="muted">–</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="muted small">
              {data.length} rânduri în fișier{data.length > 5 ? ', mai sus vezi primele 5' : ''}.
            </div>
          </>
        ) : null}
        {result ? (
          <div className="card grid" style={{ gap: 4 }}>
            <b>Gata.</b>
            <div>{result.created} clienți noi adăugați.</div>
            {result.updated ? <div>{result.updated} clienți existenți actualizați (istoricul din fișier sau nume, e-mail, zi de naștere care lipseau).</div> : null}
            {result.unchanged ? <div className="muted">{result.unchanged} existau deja, neschimbați.</div> : null}
            {result.skippedCount ? (
              <details>
                <summary className="err">{result.skippedCount} rânduri sărite</summary>
                {result.skipped.map((x) => (
                  <div key={x.row} className="small muted">
                    Rândul {x.row + (header ? 1 : 0)}: {x.reason}
                  </div>
                ))}
              </details>
            ) : null}
          </div>
        ) : null}
        {error ? <div className="err">{error}</div> : null}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="ghost" onClick={onClose}>
            {result ? 'Închide' : 'Renunță'}
          </button>
          {rows && !result ? (
            <button disabled={busy || map.phone < 0 || !data.length} onClick={submit}>
              {busy ? `Se importă… ${done} din ${data.length}` : `Importă ${data.length} clienți`}
            </button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

function ClientModal({
  id,
  canDelete,
  canConsents,
  onClose,
  onChange,
  onOpen,
}: {
  id: string;
  canDelete: boolean;
  canConsents: boolean;
  onClose: () => void;
  onChange: () => void;
  onOpen: (id: string) => void;
}) {
  const c = useLoad(() => api<Client>('GET', `/admin/clients/${id}`), [id]);
  // „Îmbină cu alt client” (din fișă sau din avertismentul de la ștergere).
  const [merge, setMerge] = useState(false);
  // Ștergerea unui client cu programări viitoare: întâi avertismentul (mai bine îmbinat decât șters).
  const [askDelete, setAskDelete] = useState(false);
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const { busy, error, run } = useAction();
  const [clubSaved, setClubSaved] = useState(false);

  useEffect(() => {
    if (c.data) {
      setName(c.data.name);
      setNotes(c.data.notes);
    }
  }, [c.data]);
  const future = (c.data?.bookings ?? []).filter((b) => (b.status === 'confirmed' || b.status === 'requested') && Date.parse(b.start) > Date.now()).length;
  const del = () =>
    run(async () => {
      await api('DELETE', `/admin/clients/${id}`);
      onChange();
      onClose();
    });

  return (
    <Modal title={c.data ? c.data.name || c.data.phone || 'Client' : 'Client'} onClose={onClose}>
      {!c.data ? (
        <Loading error={c.error} />
      ) : (
        <div className="grid">
          <div className="row" style={{ alignItems: 'center', gap: 14 }}>
            {c.data.photoUrl ? <img src={c.data.photoUrl} alt="" style={{ width: 64, height: 64, borderRadius: 32, objectFit: 'cover' }} /> : null}
            <div className="muted">
              {c.data.phone ? <a href={`tel:${c.data.phone}`}>{c.data.phone}</a> : 'Telefon și e-mail ascunse'}
              {c.data.email ? ` · ${c.data.email}` : ''} · limba {c.data.lang.toUpperCase()}
              {c.data.birthDate ? <div>Data nașterii: {c.data.birthDate.split('-').reverse().join('.')}</div> : null}
            </div>
          </div>
          <h2 style={{ margin: '6px 0 0' }}>Bonusuri</h2>
          {c.data.referredBy || c.data.referredCount ? (
            <div className="muted small">
              {c.data.referredBy ? `Recomandat de ${c.data.referredBy.name || 'un client'}. ` : ''}
              {c.data.referredCount ? `A adus ${c.data.referredCount} ${c.data.referredCount === 1 ? 'client nou' : 'clienți noi'}.` : ''}
            </div>
          ) : null}
          <ClientBonuses clientId={id} bonuses={c.data.bonuses ?? []} owner={canDelete} onChange={c.reload} />
          <h2 style={{ margin: '6px 0 0' }}>Abonament</h2>
          <div className="row small" style={{ gap: 10, flexWrap: 'wrap' }}>
            {c.data.clubMember ? (
              <span className="pill" style={{ background: 'var(--gold)', color: '#000' }}>
                Membru TAF Club
              </span>
            ) : (
              <span className="muted">Nu e membru TAF Club</span>
            )}
            {canDelete ? (
              <label className="check small" title="Membrii văd în aplicație și orele „Doar membri TAF Club”.">
                <input
                  type="checkbox"
                  checked={!!c.data.clubManual}
                  disabled={busy}
                  onChange={(e) => {
                    const on = e.target.checked;
                    run(async () => {
                      await api('PATCH', `/admin/clients/${id}`, { clubMember: on });
                      setClubSaved(true);
                      c.reload();
                    });
                  }}
                />{' '}
                Membru TAF Club și fără abonament (pus de mână)
              </label>
            ) : null}
            {canDelete ? <span className={clubSaved ? 'success small' : 'muted small'}>{clubSaved ? 'Salvat.' : 'Se salvează singur, fără buton.'}</span> : null}
          </div>
          <ClientSubscriptions clientId={id} subs={c.data.subscriptions ?? []} owner={canDelete} onChange={c.reload} />
          <h2 style={{ margin: '6px 0 0' }}>Carduri cadou</h2>
          <ClientGiftCards cards={c.data.giftCards ?? []} />
          <h2 style={{ margin: '6px 0 0' }}>Rest de plată</h2>
          <ClientDebts clientId={id} debts={c.data.debts ?? []} owner={canDelete} onChange={c.reload} />
          <h2 style={{ margin: '6px 0 0' }}>Servicii gratuite primite</h2>
          <ClientFreeServices list={c.data.freeServices ?? []} />
          <h2 style={{ margin: '6px 0 0' }}>TAF Identity (de la client)</h2>
          {c.data.identity?.note ? <div className="card small" style={{ whiteSpace: 'pre-wrap' }}>{c.data.identity.note}</div> : null}
          <Photos list={c.data.identity?.photos ?? []} />
          {!c.data.identity?.note && !c.data.identity?.photos.length ? <div className="muted small">Clientul nu a pus încă poze sau o descriere.</div> : null}
          <h2 style={{ margin: '6px 0 0' }}>Poze doar pentru echipă</h2>
          <Photos
            list={c.data.identity?.staffPhotos ?? []}
            onDelete={(pid) => confirm('Ștergi poza?') && run(async () => { await api('DELETE', `/admin/clients/${id}/photos/${pid}`); c.reload(); })}
          />
          <label className="btn ghost sm" style={{ justifySelf: 'start', cursor: 'pointer' }}>
            + Adaugă poză
            <input
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) run(async () => { await uploadImageTo(`/v1/admin/clients/${id}/photos`, f, { maxPx: 1200 }); c.reload(); });
              }}
            />
          </label>
          <h2 style={{ margin: '6px 0 0' }}>Înainte și după</h2>
          <BeforeAfter clientId={id} list={c.data.beforeAfter ?? []} owner={canDelete} onChange={c.reload} />
          <Field label="Nume">
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Notițe (doar pentru echipă)">
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex.: preferă fade 0.5, alergic la..." />
          </Field>
          {error ? <div className="err">{error}</div> : null}
          {name !== c.data.name || notes !== c.data.notes ? (
            <div>
              <button
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await api('PATCH', `/admin/clients/${id}`, { name, notes });
                    c.reload();
                    onChange();
                  })
                }
              >
                Salvează
              </button>
            </div>
          ) : null}
          {canConsents ? <Consents clientId={id} /> : null}
          {canDelete && c.data.blocked && typeof c.data.blocked === 'object' ? (
            <div className="card" style={{ borderColor: 'var(--danger)', padding: '10px 14px' }}>
              <b>⛔ Client blocat</b> din {date(c.data.blocked.at)}
              {c.data.blocked.reason ? <div className="muted small">Motiv: {c.data.blocked.reason}</div> : null}
              <div className="muted small">Nu poate intra în cont și nu se poate programa din aplicație sau de pe site.</div>
              <button
                className="ghost sm"
                style={{ marginTop: 6 }}
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await api('DELETE', `/admin/clients/${id}/block`);
                    c.reload();
                    onChange();
                  })
                }
              >
                Deblochează
              </button>
            </div>
          ) : canDelete ? (
            <div>
              <button
                className="ghost sm"
                disabled={busy}
                onClick={() => {
                  const reason = prompt('Blochezi clientul? Nu va mai putea intra în cont și nu se va mai putea programa din aplicație sau de pe site.\n\nMotivul (îl vezi doar tu, opțional):', '');
                  if (reason === null) return;
                  run(async () => {
                    await api('POST', `/admin/clients/${id}/block`, { reason });
                    c.reload();
                    onChange();
                  });
                }}
              >
                ⛔ Blochează clientul
              </button>
            </div>
          ) : null}
          {canDelete ? (
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button className="ghost sm" disabled={busy} onClick={() => setMerge(true)} title="Aceeași persoană are două fișe: le unești într-una singură">
                Îmbină cu alt client
              </button>
              <button
                className="danger sm"
                disabled={busy}
                onClick={() => {
                  if (future > 0) {
                    setAskDelete(true);
                    return;
                  }
                  if (confirm('Ștergi datele clientului (GDPR)? Numele, telefonul și e-mailul dispar definitiv, istoricul rămâne anonim.')) del();
                }}
              >
                Șterge datele clientului (GDPR)
              </button>
            </div>
          ) : null}
          {askDelete ? (
            <div className="card" style={{ borderColor: 'var(--danger)', padding: '10px 14px' }}>
              <b>
                Clientul are {future} {future === 1 ? 'programare viitoare' : 'programări viitoare'}.
              </b>
              <div className="muted small">
                Dacă ștergi fișa, programările viitoare se anulează. Dacă e a doua fișă a aceluiași client, mai bine o îmbini cu cealaltă: programările, plățile și abonamentele
                trec pe ea.
              </div>
              <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <button className="sm" disabled={busy} onClick={() => (setAskDelete(false), setMerge(true))}>
                  Îmbină cu alt client
                </button>
                <button className="danger sm" disabled={busy} onClick={del}>
                  Șterge oricum
                </button>
                <button className="ghost sm" onClick={() => setAskDelete(false)}>
                  Renunță
                </button>
              </div>
            </div>
          ) : null}
          {merge ? (
            <MergeWithOther
              clientId={id}
              onClose={() => setMerge(false)}
              onDone={(kept) => {
                setMerge(false);
                onChange();
                if (kept !== id) onOpen(kept);
                else c.reload();
              }}
            />
          ) : null}
          <h2 style={{ marginTop: 8 }}>Istoric ({c.data.bookings?.length ?? 0})</h2>
          <div style={{ maxHeight: 280, overflowY: 'auto' }}>
            {(c.data.bookings ?? []).map((b) => (
              <div key={b.id} className="row small" style={{ justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                <span>
                  {date(b.start)}, {time(b.start)} · {b.serviceName} · {b.barberName}
                </span>
                <span>
                  {b.payment === 'subscription'
                    ? 'pe abonament'
                    : b.payMethod === 'app' && b.payDue
                      ? `de plătit ${lei(b.payDue)} în aplicație`
                      : lei(b.payment === 'paid' ? (b.paidAmount ?? b.price) : b.price)}{' '}
                  <span className={`pill ${b.status}`}>{STATUS[b.status]}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}

type Consent = {
  id: number;
  at: string;
  source: string;
  terms: boolean;
  privacy: boolean;
  marketing: boolean | null;
  channels: string[];
  termsVersion: string | null;
  privacyVersion: string | null;
  ip: string | null;
  userAgent: string | null;
  lang: string | null;
  channel: string | null;
  anonymized: boolean;
  signature: string | null;
  docHash: string | null;
  readFull: boolean;
};
const SOURCE: Record<string, string> = {
  register: 'cont nou (cu cod)',
  social: 'cont nou (Apple / Google)',
  first_login: 'prima intrare (client adăugat din panou)',
  login: 'la intrarea în cont',
  profile: 'din profilul lui',
  sign: 'a semnat termenii și politica',
  unsubscribe: 'dezabonare din linkul din e-mail',
};
const CHANNEL: Record<string, string> = { push: 'notificări', email: 'e-mail', sms: 'SMS' };
// Versiunea documentului: data modelului implicit (2026-10-09) sau data și ora salvării din panou (cu oră, ca două corecturi în aceeași zi să se deosebească).
const ver = (d: string | null) =>
  !d
    ? '–'
    : d.includes('T')
      ? new Date(d).toLocaleString('ro-RO', { timeZone: 'Europe/Bucharest', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
      : d.split('-').reverse().join('.');

/** Dovada acordurilor (GDPR): ce a acceptat clientul, când, versiunea documentelor, de pe ce adresă IP și dispozitiv. */
function Consents({ clientId }: { clientId: string }) {
  const list = useLoad(() => api<Consent[]>('GET', `/admin/clients/${clientId}/consents`), [clientId]);
  return (
    <>
      <h2 style={{ margin: '6px 0 0' }}>Acorduri (GDPR)</h2>
      {!list.data ? (
        <Loading error={list.error} />
      ) : !list.data.length ? (
        <div className="muted small">Niciun acord salvat. Clienții adăugați din panou îl dau la prima intrare în aplicație.</div>
      ) : (
        <div style={{ maxHeight: 240, overflowY: 'auto' }}>
          {list.data.map((x) => (
            <div key={x.id} className="small" style={{ padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
              <div>
                <b>
                  {date(x.at)}, {time(x.at)}
                </b>{' '}
                · {SOURCE[x.source] ?? x.source}
              </div>
              <div>
                {[
                  x.terms && `a acceptat termenii (versiunea din ${ver(x.termsVersion)})`,
                  x.privacy && `politica de confidențialitate (versiunea din ${ver(x.privacyVersion)})`,
                  x.marketing === true && `vrea oferte prin ${x.channels.map((ch) => CHANNEL[ch] ?? ch).join(', ')}`,
                  x.marketing === false && 'nu vrea oferte',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
              {x.signature ? (
                <div>
                  Semnat: <b>{x.signature}</b>
                  {x.readFull ? ' · a derulat documentele până la capăt' : ''}
                  {x.docHash ? <span className="muted"> · amprenta textului {x.docHash.slice(0, 12)}…</span> : null}
                </div>
              ) : null}
              <div className="muted">
                {x.anonymized
                  ? 'Cont șters: au rămas doar data și ce a acceptat.'
                  : `IP ${x.ip ?? '–'} · ${x.channel === 'web' ? 'site' : 'aplicație'} · limba ${(x.lang ?? '–').toUpperCase()}`}
                {x.userAgent ? <div style={{ wordBreak: 'break-all' }}>{x.userAgent}</div> : null}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** Poze mici; clic = poza mare într-un tab nou. */
function Photos({ list, onDelete }: { list: ClientPhoto[]; onDelete?: (id: string) => void }) {
  if (!list.length) return null;
  return (
    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
      {list.map((p) => (
        <div key={p.id} style={{ position: 'relative' }}>
          <a href={p.url} target="_blank" rel="noreferrer" title={[p.caption, p.addedBy && `adăugată de ${p.addedBy}`].filter(Boolean).join(' · ')}>
            <img src={p.url} alt={p.caption} style={{ width: 96, height: 96, objectFit: 'cover', borderRadius: 10, display: 'block' }} />
          </a>
          {onDelete ? (
            <button className="ghost sm" style={{ position: 'absolute', top: 4, right: 4, padding: '2px 8px' }} onClick={() => onDelete(p.id)} aria-label="Șterge poza">
              ✕
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/**
 * Perechi de poze înainte/după; clientul le vede în aplicație și le poate distribui pe Instagram.
 * Cu acordul clientului, o pereche poate apărea ca exemplu în consilierul AI de tunsori, la serviciul ei.
 */
function BeforeAfter({ clientId, list, owner, onChange }: { clientId: string; list: NonNullable<Client['beforeAfter']>; owner: boolean; onChange: () => void }) {
  const [before, setBefore] = useState<File | null>(null);
  const { busy, error, run } = useAction();
  const services = useLoad(() => api<Service[]>('GET', '/admin/services'));
  const up = (f: File) => uploadImageTo(`/v1/admin/clients/${clientId}/before-after/upload`, f, { maxPx: 1400 }) as Promise<{ mediaId: string }>;
  const patch = (pid: string, body: { serviceId?: string | null; showExample?: boolean }) => run(async () => { await api('PATCH', `/admin/before-after/${pid}`, body); onChange(); });
  return (
    <div className="grid" style={{ gap: 8 }}>
      {list.map((p) => (
        <div key={p.id} className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <img src={p.before} alt="înainte" style={{ width: 90, height: 110, objectFit: 'cover', borderRadius: 8 }} />
          <img src={p.after} alt="după" style={{ width: 90, height: 110, objectFit: 'cover', borderRadius: 8 }} />
          <div className="grid" style={{ gap: 4, minWidth: 200, flex: 1 }}>
            <span className="muted small">
              {date(p.createdAt)}
              {p.barberName ? ` · ${p.barberName}` : ''}
            </span>
            <select value={p.serviceId ?? ''} disabled={busy} onChange={(e) => patch(p.id, { serviceId: e.target.value || null })} aria-label="Serviciul">
              <option value="">Serviciul: nu știu</option>
              {(services.data ?? []).map((sv) => (
                <option key={sv.id} value={sv.id}>
                  {sv.name}
                </option>
              ))}
            </select>
            <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }} title="Alți clienți văd perechea la sugestiile consilierului AI pentru acest serviciu.">
              <input
                type="checkbox"
                style={{ flex: 'none', marginTop: 2 }}
                checked={!!p.showExample}
                disabled={busy || !p.serviceId || !owner}
                onChange={(e) => {
                  const on = e.target.checked;
                  if (on && !confirm('Clientul a fost de acord ca pozele lui să fie arătate altor clienți, ca exemplu? Se păstrează data și cine a bifat. Clientul poate opri asta oricând din aplicație.')) return;
                  patch(p.id, { showExample: on });
                }}
              />
              <span>Arată ca exemplu în consilierul AI (clientul e de acord){owner ? '' : ' · doar proprietarul poate schimba'}</span>
            </label>
            {p.showExample && p.exampleConsentAt ? (
              <span className="muted small">
                Acord bifat pe {date(p.exampleConsentAt)}
                {p.exampleConsentBy ? ` de ${p.exampleConsentBy}` : ''}
              </span>
            ) : !p.showExample && p.exampleWithdrawnAt ? (
              <span className="muted small">Acord retras pe {date(p.exampleWithdrawnAt)}</span>
            ) : null}
          </div>
          <button className="ghost sm" disabled={busy} onClick={() => confirm('Ștergi perechea de poze?') && run(async () => { await api('DELETE', `/admin/before-after/${p.id}`); onChange(); })}>
            Șterge
          </button>
        </div>
      ))}
      {!list.length ? <div className="muted small">Încă nu sunt poze înainte/după.</div> : null}
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        <label className="btn ghost sm" style={{ cursor: 'pointer' }}>
          {before ? `Înainte: ${before.name.slice(0, 18)}` : '1. Poza înainte'}
          <input type="file" accept="image/*" hidden onChange={(e) => { setBefore(e.target.files?.[0] ?? null); e.target.value = ''; }} />
        </label>
        <label className="btn ghost sm" style={{ cursor: before ? 'pointer' : 'not-allowed', opacity: before ? 1 : 0.5 }}>
          2. Poza după
          <input
            type="file"
            accept="image/*"
            hidden
            disabled={!before || busy}
            onChange={(e) => {
              const after = e.target.files?.[0];
              e.target.value = '';
              if (after && before)
                run(async () => {
                  const [b, a] = [await up(before), await up(after)];
                  await api('POST', `/admin/clients/${clientId}/before-after`, { before: b.mediaId, after: a.mediaId });
                  setBefore(null);
                  onChange();
                });
            }}
          />
        </label>
      </div>
      {error ? <div className="err">{error}</div> : null}
    </div>
  );
}
