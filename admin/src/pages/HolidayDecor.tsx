import { useEffect, useState } from 'react';
import { api } from '../api';
import { Field, Loading, useAction, useLoad } from '../ui';
import { today } from '../util';

// Aspect aplicație → Decor de Crăciun: căciulă de Moș Crăciun pe logo, ninsoare ușoară pe Acasă
// și un mesaj sub salut. Apare singur între cele două zile și dispare singur după.

type Decor = {
  enabled: boolean;
  startsAt: string;
  endsAt: string;
  hat: boolean;
  snow: boolean;
  message: { ro: string; en: string; fr: string; ar?: string };
};

const fmt = (d: string) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('ro-RO', { day: 'numeric', month: 'long', year: 'numeric' }) : '');

/** 1 decembrie – 7 ianuarie, pentru sezonul care urmează (sau cel în curs). */
function christmasDates(): [string, string] {
  const now = new Date();
  const y = now.getMonth() === 0 && now.getDate() <= 7 ? now.getFullYear() - 1 : now.getFullYear();
  return [`${y}-12-01`, `${y + 1}-01-07`];
}

export function HolidayDecorCard() {
  const cur = useLoad(() => api<Decor>('GET', '/admin/holiday-decor'));
  const [v, setV] = useState<Decor | null>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (cur.data) setV(cur.data);
  }, [cur.data]);
  if (!v) return <Loading error={cur.error} />;
  const set = (p: Partial<Decor>) => {
    setSaved(false);
    setV({ ...v, ...p });
  };
  const day = today();
  const status = !v.enabled
    ? { text: 'Oprit: clienții nu îl văd.', color: 'var(--muted)' }
    : v.startsAt && day < v.startsAt
      ? { text: `Programat: pornește singur pe ${fmt(v.startsAt)}.`, color: 'var(--gold)' }
      : v.endsAt && day > v.endsAt
        ? { text: `S-a încheiat pe ${fmt(v.endsAt)}. Alege alte zile ca să îl reiei.`, color: 'var(--muted)' }
        : { text: `Se vede acum${v.endsAt ? `, până pe ${fmt(v.endsAt)} inclusiv` : ''}.`, color: 'var(--success, #3fb950)' };

  return (
    <div className="card grid" style={{ flex: '1 1 380px', maxWidth: 560, marginTop: 24 }}>
      <div className="head" style={{ margin: 0 }}>
        <h2 style={{ margin: 0 }}>🎄 Decor de Crăciun</h2>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        Pe ecranul Acasă din aplicație și pe site: o căciulă de Moș Crăciun pe logo, fulgi de zăpadă care cad încet și un mesaj sub salut. Apare singur între
        cele două zile și dispare singur după. Clienții îl văd în câteva minute, fără actualizare.
      </p>
      <div className="row" style={{ alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <label className="check">
          <input type="checkbox" checked={v.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Decor pornit
        </label>
        <span className="small" style={{ color: status.color, fontWeight: 600 }}>
          {status.text}
        </span>
      </div>
      <div className="grid two">
        <Field label="Din ziua (gol = de acum)">
          <input type="date" value={v.startsAt} onChange={(e) => set({ startsAt: e.target.value })} />
        </Field>
        <Field label="Până în ziua (inclusiv; gol = până îl oprești)">
          <input type="date" value={v.endsAt} onChange={(e) => set({ endsAt: e.target.value })} />
        </Field>
      </div>
      <div>
        <button
          type="button"
          className="ghost sm"
          onClick={() => {
            const [startsAt, endsAt] = christmasDates();
            set({ startsAt, endsAt });
          }}
        >
          1 decembrie – 7 ianuarie
        </button>
      </div>
      <label className="check">
        <input type="checkbox" checked={v.hat} onChange={(e) => set({ hat: e.target.checked })} /> Căciulă de Moș Crăciun pe logo
      </label>
      <label className="check">
        <input type="checkbox" checked={v.snow} onChange={(e) => set({ snow: e.target.checked })} /> Ninsoare ușoară pe ecranul Acasă
      </label>
      <Field label="Mesaj sub salut (gol = fără mesaj)">
        <input value={v.message.ro} maxLength={80} placeholder="Sărbători fericite de la echipa TAF!" onChange={(e) => set({ message: { ...v.message, ro: e.target.value } })} />
      </Field>
      <div className="muted small">Scrii doar în română. Se traduce singur în engleză, franceză și arabă când salvezi.</div>
      {error ? <div className="err">{error}</div> : null}
      <div className="row">
        <button
          disabled={busy || JSON.stringify(v) === JSON.stringify(cur.data)}
          onClick={() =>
            run(async () => {
              const r = await api<Decor>('PUT', '/admin/holiday-decor', v);
              setV(r);
              setSaved(true);
              cur.reload();
            })
          }
        >
          Salvează decorul
        </button>
        {saved ? <span className="success small">Salvat.</span> : null}
      </div>
    </div>
  );
}
