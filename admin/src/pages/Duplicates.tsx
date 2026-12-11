import { useEffect, useState } from 'react';
import { api, type Client, type Me } from '../api';
import { Loading, Modal, useAction, useLoad } from '../ui';
import { date, lei } from '../util';

// Clienți → Posibile duplicate (ca la Barberly): fișele care par ale aceleiași persoane, alăturate, cu „Îmbină” și „Nu este aceeași persoană”.
// Doar proprietarul. O îmbinare nu se poate anula.

export type Profile = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  app: boolean;
  visits: number;
  lastVisit: string | null;
  future: number;
  activeSubs: number;
  credit: number;
  giftCards: number;
  bonuses: number;
  createdAt: string;
  blocked: boolean;
};
type Group = { key: string; kind: 'email' | 'name' | 'phone'; label: string; profiles: Profile[]; keepId: string; blocked: null | 'both_app' | 'both_subs'; hidden: number };
type Scan = { at: string; mergeable: number; hidden: number; groups: Group[] };
type Tab = 'phone' | 'email' | 'name' | 'blocked';

const TABS: Array<{ k: Tab; label: string; hint: string }> = [
  { k: 'phone', label: 'Același număr scris diferit', hint: 'Aproape sigur o singură persoană: același număr, scris o dată cu o greșeală de prefix (ex. +40 și +4007…).' },
  { k: 'email', label: 'Același e-mail', hint: 'Foarte probabil o singură persoană: același e-mail pe fișe cu telefoane sau nume diferite.' },
  { k: 'name', label: 'Același nume și prenume', hint: 'Poate aceeași persoană, poate nu. Uită-te la vizite și la telefon înainte să îmbini.' },
  { k: 'blocked', label: 'Nu se pot îmbina', hint: 'Par ale unei singure persoane, dar nu se pot îmbina încă. Fiecare grup spune de ce și ce e de făcut.' },
];
const WHY: Record<string, string> = {
  both_app: 'Ambele fișe au cont în aplicație. Întreabă clientul pe care îl folosește, apoi scrie-ne ca să le unim.',
  both_subs: 'Ambele fișe au abonament activ. Încheie unul dintre abonamente (din fișa clientului), apoi îmbină.',
  both_have_app: 'Ambele fișe au cont în aplicație. Întreabă clientul pe care îl folosește, apoi scrie-ne ca să le unim.',
  both_active_subs: 'Ambele fișe au abonament activ. Încheie unul dintre abonamente (din fișa clientului), apoi îmbină.',
};

export function DuplicatesPage({ me }: { me: Me }) {
  const [reload, setReload] = useState(0);
  const scan = useLoad(() => api<Scan>('GET', '/admin/clients/duplicates'), [reload]);
  const [tab, setTab] = useState<Tab>('phone');
  const [merging, setMerging] = useState<{ group: Group; keepId: string; removeId: string } | null>(null);
  const [keep, setKeep] = useState<Record<string, string>>({});
  const { busy, error, run } = useAction();
  const data = scan.data;
  // Prima filă cu ceva de verificat.
  const [picked, setPicked] = useState(false);
  useEffect(() => {
    if (!data || picked) return;
    const first = TABS.find((x) => data.groups.some((g) => (x.k === 'blocked' ? !!g.blocked : !g.blocked && g.kind === x.k)));
    if (first) setTab(first.k);
    setPicked(true);
  }, [data, picked]);
  if (!me.owner) return <p className="muted">Doar proprietarul poate îmbina clienți.</p>;
  const list = (data?.groups ?? []).filter((g) => (tab === 'blocked' ? !!g.blocked : !g.blocked && g.kind === tab));
  const count = (t: Tab) => (data?.groups ?? []).filter((g) => (t === 'blocked' ? !!g.blocked : !g.blocked && g.kind === t)).length;
  const hiddenOnes = (data?.groups ?? []).filter((g) => g.hidden > 0);

  return (
    <div className="grid">
      <div className="head">
        <h1>Posibile duplicate</h1>
        <div className="row">
          {data ? <span className="muted small">Verificat la {new Date(data.at).toLocaleString('ro-RO', { timeZone: 'Europe/Bucharest', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span> : null}
          <button className="ghost sm" onClick={() => setReload((n) => n + 1)} disabled={!data}>
            Verifică din nou
          </button>
        </div>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        Aceeași persoană poate avea două fișe (ex. una adusă din Barberly și una din aplicație, sau două numere de telefon). Alege fișa care rămâne și apasă „Îmbină”: vizitele,
        programările, plățile, soldul, abonamentele, cardurile cadou, bonusurile și notițele trec pe ea. Numărul celeilalte fișe rămâne legat de client. O îmbinare nu se poate anula.
      </p>
      {!data ? (
        <Loading error={scan.error} />
      ) : (
        <>
          {hiddenOnes.length ? (
            <div className="card" style={{ borderColor: 'var(--gold)' }}>
              <b>Clienți care nu își văd programările în aplicație</b>
              <div className="muted small">
                Au programări viitoare pe o fișă fără cont, iar în aplicație intră cu altă fișă. Îmbină fișele și programările apar în aplicație.
              </div>
              <ul className="small" style={{ margin: '6px 0 0' }}>
                {hiddenOnes.map((g) => (
                  <li key={g.key}>
                    {g.profiles.find((p) => p.app)?.name || g.label}: {g.hidden} {g.hidden === 1 ? 'programare' : 'programări'}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="cl-segs">
            {TABS.map((x) => (
              <button key={x.k} className={`cl-seg${tab === x.k ? ' on' : ''}`} onClick={() => (setTab(x.k), setPicked(true))}>
                <span className="cl-seg-label">{x.label}</span>
                <b>{count(x.k)}</b>
              </button>
            ))}
          </div>
          <p className="muted small" style={{ margin: 0 }}>
            {TABS.find((x) => x.k === tab)?.hint}
          </p>
          {error ? <div className="err">{error}</div> : null}
          {list.length === 0 ? <p className="muted">Nimic de verificat aici.</p> : null}
          {list.map((g) => {
            const keepId = keep[g.key] ?? g.keepId;
            return (
              <div key={g.key} className="card grid" style={{ gap: 10 }}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <b>{g.kind === 'email' ? `E-mail: ${g.label}` : g.kind === 'phone' ? `Număr: ${g.label}` : `Nume: ${g.profiles[0]?.name || g.label}`}</b>
                  <button
                    className="ghost sm"
                    disabled={busy}
                    onClick={() =>
                      confirm('Sunt persoane diferite? Grupul se ascunde și nu mai este propus.') &&
                      run(async () => {
                        await api('POST', '/admin/clients/duplicates/not-same', { ids: g.profiles.map((p) => p.id) });
                        setReload((n) => n + 1);
                      })
                    }
                  >
                    Nu este aceeași persoană
                  </button>
                </div>
                {g.blocked ? <div className="err small" style={{ margin: 0 }}>{WHY[g.blocked]}</div> : null}
                <ProfilesSide profiles={g.profiles} keepId={keepId} onKeep={g.blocked ? undefined : (id) => setKeep((k) => ({ ...k, [g.key]: id }))} />
                {!g.blocked ? (
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    {g.profiles
                      .filter((p) => p.id !== keepId)
                      .map((p) => (
                        <button key={p.id} disabled={busy} onClick={() => setMerging({ group: g, keepId, removeId: p.id })}>
                          Îmbină {p.name || p.phone} în fișa care rămâne
                        </button>
                      ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </>
      )}
      {merging ? (
        <MergeConfirm
          keepId={merging.keepId}
          removeId={merging.removeId}
          onClose={() => setMerging(null)}
          onDone={() => {
            setMerging(null);
            setReload((n) => n + 1);
          }}
        />
      ) : null}
    </div>
  );
}

/** Fișele alăturate: telefon, e-mail, vizite, ultima vizită, programări viitoare, abonament, sold, carduri cadou, bonusuri. */
export function ProfilesSide({ profiles, keepId, onKeep }: { profiles: Profile[]; keepId: string; onKeep?: (id: string) => void }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(220px, 1fr))`, gap: 10 }}>
      {profiles.map((p) => {
        const stays = p.id === keepId;
        return (
          <div key={p.id} className="card small" style={{ borderColor: stays ? 'var(--gold)' : undefined, margin: 0, display: 'grid', gap: 3 }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <a href={`#/clients/${p.id}`} target="_blank" rel="noreferrer">
                <b>{p.name || 'fără nume'}</b>
              </a>
              {stays ? (
                <span className="pill" style={{ background: 'var(--gold)', color: '#000' }}>
                  Rămâne
                </span>
              ) : onKeep ? (
                <button className="ghost sm" onClick={() => onKeep(p.id)}>
                  Păstrează-l pe acesta
                </button>
              ) : null}
            </div>
            <span>📞 {p.phone}</span>
            <span>✉️ {p.email || <span className="muted">fără e-mail</span>}</span>
            <span>{p.app ? '📱 Are cont în aplicație' : <span className="muted">Fără cont în aplicație</span>}</span>
            <span>
              Vizite: <b>{p.visits}</b> · ultima: {p.lastVisit ? date(p.lastVisit) : '–'}
            </span>
            <span>
              Programări viitoare: <b>{p.future}</b>
            </span>
            <span>
              Abonament activ: <b>{p.activeSubs ? 'da' : 'nu'}</b>
              {p.credit ? ` · sold ${lei(p.credit)}` : ''}
            </span>
            {p.giftCards || p.bonuses ? (
              <span>
                {p.giftCards ? `Carduri cadou: ${p.giftCards}` : ''}
                {p.giftCards && p.bonuses ? ' · ' : ''}
                {p.bonuses ? `Bonusuri: ${p.bonuses}` : ''}
              </span>
            ) : null}
            {p.blocked ? <span style={{ color: 'var(--danger)' }}>⛔ Blocat</span> : null}
            <span className="muted">Fișă din {date(p.createdAt)}</span>
          </div>
        );
      })}
    </div>
  );
}

type Preview = { profiles: Profile[]; fields: Record<string, { name: string; email: string | null; birthDate: string | null }>; suggestedKeep: string; blocked: string | null };
type FieldKey = 'name' | 'email' | 'birthDate';
const FIELD_LABEL: Record<FieldKey, string> = { name: 'Nume', email: 'E-mail', birthDate: 'Data nașterii' };
const API_FIELD: Record<FieldKey, string> = { name: 'name', email: 'email', birthDate: 'birth_date' };

/** Confirmarea dinaintea îmbinării: ce rămâne, ce trece pe ea și (opțional) valorile alese din cealaltă fișă. */
export function MergeConfirm({ keepId, removeId, onClose, onDone }: { keepId: string; removeId: string; onClose: () => void; onDone: (keptId: string) => void }) {
  const [ids, setIds] = useState({ keep: keepId, remove: removeId });
  const pv = useLoad(() => api<Preview>('GET', `/admin/clients/merge/preview?keep=${encodeURIComponent(ids.keep)}&remove=${encodeURIComponent(ids.remove)}`), [ids.keep, ids.remove]);
  const [pick, setPick] = useState<Partial<Record<FieldKey, 'keep' | 'remove'>>>({});
  const [compare, setCompare] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => setPick({}), [ids.keep]);
  const data = pv.data;
  // Propunerea, ca în listă: rămâne fișa cu cont în aplicație (altfel cea cu mai multe vizite); se poate schimba.
  const [suggested, setSuggested] = useState(false);
  useEffect(() => {
    if (!data || suggested) return;
    setSuggested(true);
    if (data.suggestedKeep && data.suggestedKeep !== ids.keep) setIds({ keep: ids.remove, remove: ids.keep });
  }, [data, suggested, ids.keep, ids.remove]);
  const k = data?.profiles.find((p) => p.id === ids.keep);
  const r = data?.profiles.find((p) => p.id === ids.remove);
  const fk = data?.fields[ids.keep];
  const fr = data?.fields[ids.remove];

  return (
    <Modal title="Îmbină fișele clientului" onClose={onClose}>
      {!data || !k || !r || !fk || !fr ? (
        <Loading error={pv.error} />
      ) : (
        <div className="grid">
          <ProfilesSide profiles={[k, r]} keepId={ids.keep} onKeep={(id) => id !== ids.keep && setIds({ keep: id, remove: ids.keep })} />
          {data.blocked ? (
            <div className="err">{WHY[data.blocked]}</div>
          ) : (
            <>
              <div className="card small" style={{ margin: 0 }}>
                Rămâne fișa <b>{k.name || k.phone}</b> ({k.phone}). De pe fișa <b>{r.name || r.phone}</b> trec pe ea: {r.visits} {r.visits === 1 ? 'vizită' : 'vizite'} cu plățile și
                notele lor, {r.future} {r.future === 1 ? 'programare viitoare' : 'programări viitoare'}
                {r.activeSubs ? ', abonamentul' : ''}
                {r.credit ? `, soldul de ${lei(r.credit)}` : ''}
                {r.giftCards ? ', cardurile cadou' : ''}
                {r.bonuses ? ', bonusurile' : ''}, pozele și notițele. Câmpurile goale ale fișei care rămâne se completează din cealaltă. Numărul {r.phone} rămâne legat de
                client, iar fișa <b>{r.name || r.phone}</b> dispare din listă. <b>O îmbinare nu se poate anula.</b>
              </div>
              <label className="row small" style={{ gap: 8 }}>
                <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} /> Compară și alege valorile (nume, e-mail, data nașterii)
              </label>
              {compare ? (
                <table className="small">
                  <tbody>
                    {(Object.keys(FIELD_LABEL) as FieldKey[]).map((f) => {
                      const a = fk[f] ?? '';
                      const b = fr[f] ?? '';
                      if (!b || a === b) return null;
                      const cur = pick[f] ?? 'keep';
                      return (
                        <tr key={f}>
                          <td>{FIELD_LABEL[f]}</td>
                          <td>
                            <label className="row" style={{ gap: 6 }}>
                              <input type="radio" checked={cur === 'keep'} onChange={() => setPick((p) => ({ ...p, [f]: 'keep' }))} /> {a || <span className="muted">gol</span>}
                            </label>
                          </td>
                          <td>
                            <label className="row" style={{ gap: 6 }}>
                              <input type="radio" checked={cur === 'remove'} onChange={() => setPick((p) => ({ ...p, [f]: 'remove' }))} /> {b}
                            </label>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : null}
              {error ? <div className="err">{error}</div> : null}
              <div className="row" style={{ gap: 8 }}>
                <button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      const body = { keepId: ids.keep, removeId: ids.remove, pick: Object.fromEntries(Object.entries(pick).map(([f, v]) => [API_FIELD[f as FieldKey], v])) };
                      await api('POST', '/admin/clients/merge', body);
                      onDone(ids.keep);
                    })
                  }
                >
                  Îmbină
                </button>
                <button className="ghost" onClick={onClose}>
                  Renunță
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

/** Din fișa clientului: „Îmbină cu alt client”. Caută celălalt profil după nume, telefon sau e-mail, apoi compară și confirmă. */
export function MergeWithOther({ clientId, onClose, onDone }: { clientId: string; onClose: () => void; onDone: (keptId: string) => void }) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [other, setOther] = useState<string | null>(null);
  const list = useLoad(() => (query ? api<Client[]>('GET', `/admin/clients?q=${encodeURIComponent(query)}`) : Promise.resolve([] as Client[])), [query]);
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  if (other) return <MergeConfirm keepId={clientId} removeId={other} onClose={onClose} onDone={onDone} />;
  const rows = (list.data ?? []).filter((c) => c.id !== clientId);
  return (
    <Modal title="Îmbină cu alt client" onClose={onClose}>
      <div className="grid">
        <p className="muted small" style={{ margin: 0 }}>
          Caută cealaltă fișă a aceluiași client (după nume, telefon sau e-mail). Apoi le compari și alegi care rămâne.
        </p>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nume, telefon sau e-mail" />
        {!query ? null : !list.data ? (
          <Loading error={list.error} />
        ) : rows.length === 0 ? (
          <p className="muted">Niciun client găsit.</p>
        ) : (
          <table>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} className="click" onClick={() => setOther(c.id)}>
                  <td>{c.name || <span className="muted">fără nume</span>}</td>
                  <td>{c.phone}</td>
                  <td>{c.email ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Modal>
  );
}

/** Anunțul din lista de clienți: „X clienți ar putea avea mai multe fișe. Verificați”. */
export function DuplicatesNotice() {
  const s = useLoad(() => api<{ at: string | null; mergeable: number; hidden: number }>('GET', '/admin/clients/duplicates/summary'));
  if (!s.data || !s.data.mergeable) return null;
  const n = s.data.mergeable;
  return (
    <div className="card row" style={{ borderColor: 'var(--gold)', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
      <span>
        {n === 1 ? 'Un client ar putea avea' : `${n} clienți ar putea avea`} mai mult de o fișă
        {s.data.hidden ? `, iar ${s.data.hidden} ${s.data.hidden === 1 ? 'programare nu se vede' : 'programări nu se văd'} în aplicație` : ''}.
      </span>
      <a className="btn sm" href="#/clients-duplicates">
        Verificați
      </a>
    </div>
  );
}
