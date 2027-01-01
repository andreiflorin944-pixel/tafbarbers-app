import { useEffect, useState } from 'react';
import { api, type Me } from '../api';
import { Loading, useAction, useLoad } from '../ui';
import { MergeConfirm, ProfilesSide, type Profile } from './Duplicates';

// Clienți → Verificare conturi aplicație. În aplicație, clientul vede DOAR programările de pe fișa contului lui.
// Aici se văd clienții cu cont ale căror programări stau pe altă fișă a lor (din Barberly, din panou), și se repară.

type Problem = { key: string; kind: 'phone' | 'email' | 'name'; label: string; app: Profile; others: Profile[]; hidden: number; blocked: null | 'both_app' | 'both_subs' };
type AutoRow = { at: string; keptId: string; keptName: string; keptPhone: string; removedName: string; removedPhone: string; bookings: number };
type Check = { at: string; appAccounts: number; withProblems: number; hidden: number; problems: Problem[]; auto: { at: string | null; lastMerged: number; recent: AutoRow[] } };
type LookBooking = { id: string; start: string; status: string; barber: string; service: string; source: string };
type LookProfile = Profile & { upcoming: LookBooking[]; past: LookBooking[] };
type Lookup = { clients: LookProfile[]; related: Array<LookProfile & { reason: 'phone' | 'email' | 'name' }> };

const KIND: Record<Problem['kind'], string> = {
  phone: 'Același număr, scris diferit',
  email: 'Același e-mail',
  name: 'Același nume și prenume',
};
const WHY: Record<string, string> = {
  both_app: 'Omul are două conturi în aplicație. Întreabă-l pe care îl folosește, apoi scrie-ne ca să le unim.',
  both_subs: 'Ambele fișe au abonament activ. Încheie unul (din fișa clientului), apoi apasă „Mută programările în cont”.',
};
const STATUS: Record<string, string> = { confirmed: 'confirmată', requested: 'în așteptare', completed: 'făcută', cancelled: 'anulată', no_show: 'neprezentat' };
const SOURCE: Record<string, string> = { app: 'aplicație / site', admin: 'panou', barberly: 'Barberly' };
const when = (s: string) => new Date(s).toLocaleString('ro-RO', { timeZone: 'Europe/Bucharest', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export function AppAccountsPage({ me }: { me: Me }) {
  const [reload, setReload] = useState(0);
  const check = useLoad(() => api<Check>('GET', '/admin/clients/app-check'), [reload]);
  const [merging, setMerging] = useState<{ keepId: string; removeId: string } | null>(null);
  const { busy, error, run } = useAction();
  const [fixed, setFixed] = useState<string | null>(null);
  if (!me.owner) return <p className="muted">Doar proprietarul poate vedea verificarea conturilor.</p>;
  const d = check.data;
  const safe = d?.problems.filter((p) => p.kind === 'phone' && !p.blocked) ?? [];

  return (
    <div className="grid">
      <div className="head">
        <h1>Verificare conturi aplicație</h1>
        <button className="ghost sm" onClick={() => setReload((n) => n + 1)} disabled={!d}>
          Verifică din nou
        </button>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        În aplicație, clientul vede doar programările de pe fișa contului lui. Dacă o programare (din Barberly sau din panou) a ajuns pe altă fișă a aceluiași om, el nu o
        vede. Aici găsești acești clienți și muți programările în contul lor. Cazurile sigure (același număr scris diferit) se repară singure, o dată pe oră și imediat ce
        clientul își face cont.
      </p>

      <LookupCard onMerge={(keepId, removeId) => setMerging({ keepId, removeId })} reload={reload} />

      {!d ? (
        <Loading error={check.error} />
      ) : (
        <>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <div className="card" style={{ margin: 0, minWidth: 160 }}>
              <div className="muted small">Conturi în aplicație</div>
              <b style={{ fontSize: 24 }}>{d.appAccounts}</b>
            </div>
            <div className="card" style={{ margin: 0, minWidth: 160, borderColor: d.withProblems ? 'var(--gold)' : undefined }}>
              <div className="muted small">Cu programări pe altă fișă</div>
              <b style={{ fontSize: 24 }}>{d.withProblems}</b>
            </div>
            <div className="card" style={{ margin: 0, minWidth: 160, borderColor: d.hidden ? 'var(--danger)' : undefined }}>
              <div className="muted small">Programări viitoare nevăzute</div>
              <b style={{ fontSize: 24 }}>{d.hidden}</b>
            </div>
          </div>
          {d.withProblems === 0 ? <div className="card">✅ Toți clienții cu cont își văd programările în aplicație.</div> : null}
          {error ? <div className="err">{error}</div> : null}
          {fixed ? <div className="card small">{fixed}</div> : null}
          {safe.length ? (
            <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const r = await api<{ merged: number; skipped: number }>('POST', '/admin/clients/app-check/fix-safe');
                    setFixed(`Am mutat în conturi ${r.merged} ${r.merged === 1 ? 'fișă' : 'fișe'}${r.skipped ? ` (${r.skipped} rămân de verificat de mână)` : ''}.`);
                    setReload((n) => n + 1);
                  })
                }
              >
                Repară acum cazurile sigure ({safe.length})
              </button>
              <span className="muted small">Același număr scris diferit: e sigur același om.</span>
            </div>
          ) : null}
          {d.problems.map((p) => (
            <div key={p.key} className="card grid" style={{ gap: 10 }}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <b>
                  {p.app.name || p.app.phone} · {KIND[p.kind]}
                  {p.hidden ? <span style={{ color: 'var(--danger)' }}> · {p.hidden} {p.hidden === 1 ? 'programare nu se vede' : 'programări nu se văd'} în aplicație</span> : null}
                </b>
                {p.blocked !== 'both_app' ? (
                  <button
                    className="ghost sm"
                    disabled={busy}
                    onClick={() =>
                      confirm('Sunt persoane diferite? Cazul nu mai apare aici.') &&
                      run(async () => {
                        await api('POST', '/admin/clients/duplicates/not-same', { ids: [p.app.id, ...p.others.map((o) => o.id)] });
                        setReload((n) => n + 1);
                      })
                    }
                  >
                    Nu este același om
                  </button>
                ) : null}
              </div>
              {p.kind === 'name' ? <div className="muted small">Doar numele e la fel: uită-te la telefon înainte să muți.</div> : null}
              {p.blocked ? <div className="err small" style={{ margin: 0 }}>{WHY[p.blocked]}</div> : null}
              <ProfilesSide profiles={[p.app, ...p.others]} keepId={p.app.id} />
              {!p.blocked ? (
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  {p.others.map((o) => (
                    <button key={o.id} disabled={busy} onClick={() => setMerging({ keepId: p.app.id, removeId: o.id })}>
                      Mută în cont tot de pe fișa {o.name || o.phone}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
          <div className="card grid small" style={{ gap: 4 }}>
            <b>Reparate automat (ultimele 30 de zile)</b>
            {d.auto.at ? <span className="muted">Ultima verificare automată: {when(d.auto.at)}</span> : <span className="muted">Verificarea automată n-a rulat încă.</span>}
            {d.auto.recent.length === 0 ? (
              <span className="muted">Nimic încă.</span>
            ) : (
              <table>
                <tbody>
                  {d.auto.recent.map((r) => (
                    <tr key={r.at + r.removedPhone}>
                      <td>{when(r.at)}</td>
                      <td>
                        <a href={`#/clients/${r.keptId}`}>{r.keptName || r.keptPhone}</a>
                      </td>
                      <td>
                        fișa {r.removedName || ''} {r.removedPhone} → cont ({r.bookings} {r.bookings === 1 ? 'programare' : 'programări'})
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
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

/** „Verifică un client”: scrii telefonul sau numele celui care spune că nu-și vede programarea și vezi exact ce vede el în aplicație. */
function LookupCard({ onMerge, reload }: { onMerge: (keepId: string, removeId: string) => void; reload: number }) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 400);
    return () => clearTimeout(t);
  }, [q]);
  const res = useLoad(() => (query.length >= 2 ? api<Lookup>('GET', `/admin/clients/app-check/lookup?q=${encodeURIComponent(query)}`) : Promise.resolve(null)), [query, reload]);
  const data = res.data;
  const account = data?.clients.find((c) => c.app) ?? null;
  return (
    <div className="card grid" style={{ gap: 8 }}>
      <b>Verifică un client</b>
      <span className="muted small">Scrie telefonul (ex. 0752 123 456) sau numele clientului care spune că nu își găsește programarea.</span>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Telefon sau nume" />
      {query.length < 2 ? null : !data ? (
        <Loading error={res.error} />
      ) : data.clients.length === 0 ? (
        <p className="muted small">Niciun client găsit.</p>
      ) : (
        <>
          {data.clients.map((c) => (
            <ClientView key={c.id} c={c} />
          ))}
          {!data.clients.some((c) => c.app) ? (
            <div className="err small" style={{ margin: 0 }}>
              Niciuna dintre fișe nu are cont în aplicație. Clientul trebuie să intre în aplicație cu numărul lui de telefon (codul vine prin SMS): atunci își vede
              programările.
            </div>
          ) : null}
          {data.related.length ? (
            <>
              <b className="small">Alte fișe care par ale aceluiași om</b>
              {data.related.map((c) => (
                <div key={c.id} className="grid" style={{ gap: 4 }}>
                  <ClientView c={c} note={KIND[c.reason]} />
                  {account && !c.app ? (
                    <button className="sm" onClick={() => onMerge(account.id, c.id)}>
                      Mută în contul lui {account.name || account.phone} tot de pe această fișă
                    </button>
                  ) : null}
                </div>
              ))}
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

function ClientView({ c, note }: { c: LookProfile; note?: string }) {
  return (
    <div className="card small" style={{ margin: 0, display: 'grid', gap: 3, borderColor: c.app ? 'var(--gold)' : undefined }}>
      <div className="row" style={{ justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
        <a href={`#/clients/${c.id}`} target="_blank" rel="noreferrer">
          <b>{c.name || 'fără nume'}</b>
        </a>
        <span>{c.app ? '📱 Are cont în aplicație' : <span className="muted">Fără cont în aplicație</span>}</span>
      </div>
      <span>
        📞 {c.phone} · ✉️ {c.email || <span className="muted">fără e-mail</span>}
        {note ? <span className="muted"> · {note}</span> : null}
      </span>
      <span>
        <b>{c.app ? 'Ce vede în aplicație la „Urmează”:' : 'Programări viitoare pe această fișă:'}</b>{' '}
        {c.upcoming.length === 0 ? <span className="muted">nimic</span> : null}
      </span>
      {c.upcoming.map((b) => (
        <span key={b.id}>
          • {when(b.start)} · {b.service} · {b.barber} · {STATUS[b.status] ?? b.status} · din {SOURCE[b.source] ?? b.source}
        </span>
      ))}
      {c.past.length ? (
        <span className="muted">
          Ultimele: {c.past.map((b) => `${when(b.start)} (${STATUS[b.status] ?? b.status})`).join(', ')}
        </span>
      ) : null}
    </div>
  );
}
