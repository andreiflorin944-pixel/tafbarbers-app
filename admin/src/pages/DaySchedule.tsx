import { useState } from 'react';
import { api, hoursOn, type Barber, type Booking, type Me, type TimeOff } from '../api';
import { AffectedBookings } from './AffectedBookings';
import { barberColor } from './Calendar';
import { Loading, Modal, useAction, useLoad } from '../ui';
import { addDays, hm, parseHm, today, WEEKDAYS } from '../util';

type Iv = { start: number; end: number };
const MONTHS = ['Ianuarie', 'Februarie', 'Martie', 'Aprilie', 'Mai', 'Iunie', 'Iulie', 'August', 'Septembrie', 'Octombrie', 'Noiembrie', 'Decembrie'];
const HEAD = ['Luni', 'Marți', 'Miercuri', 'Joi', 'Vineri', 'Sâmbătă', 'Duminică'];
const wdOf = (d: string) => new Date(d + 'T12:00:00Z').getUTCDay();
const ivText = (l: Iv[]) => l.map((h) => `${hm(h.start)}–${hm(h.end)}`).join(', ');

/**
 * „Program pe zile”, ca „Program de lucru personalizat” din Barberly: luna pe zile, pentru un frizer.
 * Fiecare zi arată programul (săptămânal sau special). Apeși pe o zi și o faci lucrătoare cu orele tale
 * (ex. duminică 20 doar Florin), zi liberă, sau o lași ca de obicei. Se aplică peste tot automat.
 */
export function DayScheduleSection({ me }: { me: Me }) {
  const data = useLoad(() => Promise.all([api<Barber[]>('GET', '/admin/barbers'), api<TimeOff[]>('GET', '/admin/time-off')]));
  const [barbers, timeOff] = data.data ?? [[], []];
  // Frizerul fără drepturi peste alții își vede doar programul lui.
  const mine = !me.owner && me.barberId;
  const list = barbers.filter((b) => b.active && (!mine || b.id === me.barberId));
  const [sel, setSel] = useState<string>(me.barberId ?? '');
  const barber = list.find((b) => b.id === sel) ?? list[0];
  const [month, setMonth] = useState(today().slice(0, 7));
  const [edit, setEdit] = useState<string | null>(null);
  const [affected, setAffected] = useState<Booking[]>([]);

  const [y, m] = month.split('-').map(Number);
  const first = `${month}-01`;
  const lead = (wdOf(first) + 6) % 7; // luni = prima coloană
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = [...Array.from({ length: lead }, () => null), ...Array.from({ length: count }, (_, i) => addDays(first, i))];
  const shift = (n: number) => {
    const d = new Date(Date.UTC(y, m - 1 + n, 1));
    setMonth(d.toISOString().slice(0, 7));
  };
  const now = today();

  // Concediu pe ziua întreagă (al lui sau al salonului): ziua apare „Concediu”, oricare ar fi programul.
  const onLeave = (b: Barber, d: string) =>
    timeOff.some((t) => (!t.barberId || t.barberId === b.id) && Date.parse(t.start) <= Date.parse(d + 'T12:00:00Z') && Date.parse(t.end) >= Date.parse(d + 'T12:00:00Z'));

  return (
    <>
      <h2 style={{ marginTop: 8 }}>Program pe zile (ca în Barberly)</h2>
      <div className="card grid" style={{ marginBottom: 18 }}>
        <p className="muted small" style={{ margin: 0 }}>
          Apasă pe o zi ca să o faci <b>lucrătoare</b> cu orele tale (ex. o duminică în care lucrezi doar tu), <b>zi liberă</b>, sau ca de obicei. Schimbarea e doar pentru
          ziua aceea și apare singură peste tot: aplicația clienților, site-ul, calendarul, aplicația echipei. Programul de fiecare săptămână rămâne în Frizeri.
        </p>
        {!data.data ? (
          <Loading error={data.error} />
        ) : !barber ? (
          <p className="muted">Nu există frizeri activi.</p>
        ) : (
          <>
            {list.length > 1 ? (
              <div className="seg" style={{ alignSelf: 'flex-start' }}>
                {list.map((b) => (
                  <button key={b.id} className={b.id === barber.id ? 'on' : ''} onClick={() => setSel(b.id)}>
                    <span className="dot" style={{ background: barberColor(b, barbers.indexOf(b)) }} /> {b.name}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="row" style={{ gap: 12 }}>
              <button className="ghost sm" onClick={() => shift(-1)} aria-label="Luna trecută">
                ‹
              </button>
              <strong style={{ fontSize: 18, minWidth: 170, textAlign: 'center' }}>
                {MONTHS[m - 1]} {y}
              </strong>
              <button className="ghost sm" onClick={() => shift(1)} aria-label="Luna următoare">
                ›
              </button>
            </div>
            <div className="dsched">
              {HEAD.map((h) => (
                <div key={h} className="dsched-head">
                  {h}
                </div>
              ))}
              {cells.map((d, i) => {
                if (!d) return <div key={`e${i}`} />;
                const special = barber.dayHours?.find((x) => x.day === d);
                const hrs = hoursOn(barber, d);
                const leave = onLeave(barber, d);
                const past = d < now;
                const kind = leave ? 'leave' : hrs.length ? 'work' : special ? 'off' : 'closed';
                return (
                  <button
                    key={d}
                    className={`dsched-day ${kind}${special ? ' special' : ''}${d === now ? ' today' : ''}`}
                    disabled={past}
                    onClick={() => setEdit(d)}
                    title={past ? 'Zi trecută' : 'Apasă ca să schimbi programul zilei'}
                  >
                    <span className="dsched-num">{Number(d.slice(8))}</span>
                    {leave ? <span className="dsched-tag">Concediu</span> : null}
                    {!leave && hrs.length ? hrs.map((h, j) => <span key={j} className="dsched-iv">{`${hm(h.start)}–${hm(h.end)}`}</span>) : null}
                    {!leave && !hrs.length ? <span className="dsched-tag">{special ? 'Zi liberă' : 'Închis'}</span> : null}
                    {special ? <span className="dsched-mark">special</span> : null}
                  </button>
                );
              })}
            </div>
            <p className="muted small" style={{ margin: 0 }}>
              Verde = lucrează · Roșu = închis după programul săptămânal · Galben = zi liberă sau concediu · „special” = zi schimbată de tine.
            </p>
          </>
        )}
      </div>
      {edit && barber ? (
        <DayEditor
          barber={barber}
          day={edit}
          onClose={() => setEdit(null)}
          onDone={(a) => {
            setEdit(null);
            setAffected(a);
            data.reload();
          }}
        />
      ) : null}
      {affected.length ? <AffectedBookings list={affected} what="Programul zilei s-a schimbat." onClose={() => setAffected([])} /> : null}
    </>
  );
}

function DayEditor({ barber, day, onClose, onDone }: { barber: Barber; day: string; onClose: () => void; onDone: (affected: Booking[]) => void }) {
  const special = barber.dayHours?.find((x) => x.day === day);
  const weekly = barber.hours.filter((h) => h.weekday === wdOf(day));
  const [mode, setMode] = useState<'usual' | 'off' | 'custom'>(special ? (special.hours.length ? 'custom' : 'off') : 'usual');
  // Pornim de la orele speciale, altfel de la cele obișnuite, altfel 10:00–16:00 (ex. o duminică).
  const [ivs, setIvs] = useState<Iv[]>(special?.hours.length ? special.hours : weekly.length ? weekly.map((h) => ({ start: h.start, end: h.end })) : [{ start: 600, end: 960 }]);
  const { busy, error, run } = useAction();
  const [dd, mm, yy] = [Number(day.slice(8)), Number(day.slice(5, 7)), day.slice(0, 4)];
  const title = `${WEEKDAYS[wdOf(day)]} ${dd} ${MONTHS[mm - 1].toLowerCase()} ${yy} · ${barber.name}`;
  const setIv = (i: number, p: Partial<Iv>) => setIvs((l) => l.map((x, j) => (j === i ? { ...x, ...p } : x)));

  const save = () =>
    run(async () => {
      const body = mode === 'usual' ? { reset: true } : mode === 'off' ? { off: true } : { hours: ivs };
      const r = await api<{ affected?: Booking[] }>('PUT', `/admin/barbers/${barber.id}/day/${day}`, body);
      onDone(r.affected ?? []);
    });

  return (
    <Modal title={title} onClose={onClose}>
      <div className="grid">
        <label className="row" style={{ gap: 8 }}>
          <input type="radio" checked={mode === 'usual'} onChange={() => setMode('usual')} />
          <span>
            Ca de obicei <span className="muted small">({weekly.length ? ivText(weekly) : 'închis'} – programul săptămânal)</span>
          </span>
        </label>
        <label className="row" style={{ gap: 8 }}>
          <input type="radio" checked={mode === 'custom'} onChange={() => setMode('custom')} />
          <span>Zi lucrătoare cu orele de mai jos</span>
        </label>
        {mode === 'custom' ? (
          <div style={{ paddingLeft: 26 }}>
            {ivs.map((h, i) => (
              <div key={i} className="interval">
                <input type="time" step={900} value={hm(h.start)} onChange={(e) => setIv(i, { start: parseHm(e.target.value) })} />
                <span>–</span>
                <input type="time" step={900} value={hm(h.end)} onChange={(e) => setIv(i, { end: parseHm(e.target.value) })} />
                {ivs.length > 1 ? (
                  <button className="ghost sm" onClick={() => setIvs((l) => l.filter((_, j) => j !== i))} aria-label="Șterge intervalul">
                    ✕
                  </button>
                ) : null}
              </div>
            ))}
            {ivs.length < 6 ? (
              <button
                className="link small"
                onClick={() => {
                  const last = ivs.at(-1);
                  setIvs((l) => [...l, last ? { start: Math.min(last.end + 30, 1380), end: Math.min(last.end + 240, 1440) } : { start: 600, end: 960 }]);
                }}
              >
                + interval (ex. după pauză)
              </button>
            ) : null}
          </div>
        ) : null}
        <label className="row" style={{ gap: 8 }}>
          <input type="radio" checked={mode === 'off'} onChange={() => setMode('off')} />
          <span>Zi liberă (nu lucrează deloc)</span>
        </label>
        {error ? <p className="error">{error}</p> : null}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button className="ghost" onClick={onClose}>
            Renunță
          </button>
          <button onClick={save} disabled={busy}>
            {busy ? 'Se salvează…' : 'Salvează'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
