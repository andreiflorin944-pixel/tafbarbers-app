import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { api, ApiError, BLOCK_KINDS, blockKind, errorText, type Barber, type BlockKind, type BlockOccurrence, type Booking, type Client, type Location, type Me, type Service, type Slot, type TimeOff } from '../api';
import { Field, Loading, Modal, TopBar, useAction, useLoad } from '../ui';
import { BOOKINGS_CHANGED } from '../Requests';
import { addDays, date, dayOf, hm, lei, localToIso, longDate, minutesOf, STATUS, time, today } from '../util';
import { BookingPanel, Icon } from './BookingPanel';

const PX = 2; // pixeli pe minut: un rând de 15 minute = 30 px, cu ora pe fiecare linie și loc de oră, client și serviciu într-o programare de 30 de minute
/** Culorile implicite, dacă frizerul nu are una aleasă în „Frizeri”. */
export const BARBER_PALETTE = ['#F28C28', '#E5484D', '#3E7BFA', '#30A46C', '#8E4EC6', '#12A594', '#D6409F', '#AD7F58'];
export const barberColor = (b: Pick<Barber, 'color'>, i: number) => b.color || BARBER_PALETTE[i % BARBER_PALETTE.length];

const WIDE_KEY = 'taf-cal-wide';
const WIDE_FROM = 7 * 60;
const WIDE_TO = 22 * 60;
const VIEW_KEY = 'taf-cal-view';

// Eticheta scurtă a stării, pentru bulina din colțul programării.
const STATUS_SHORT: Record<string, string> = { requested: 'Cerere', confirmed: 'Confirmată', completed: 'Finalizată', no_show: 'Neprezentare' };
const durText = (min: number) => {
  const h = Math.floor(min / 60),
    m = Math.round(min % 60);
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
};
const countText = (n: number) => (n === 1 ? '1 programare' : `${n} programări`);
const weekdayOf = (d: string) => new Date(d + 'T12:00:00Z').getUTCDay();
const dayHeadF = new Intl.DateTimeFormat('ro-RO', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const rangeF = new Intl.DateTimeFormat('ro-RO', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
/** Intervalele de program, unite (pentru săptămână, peste toți frizerii afișați). */
function merge(list: Array<{ start: number; end: number }>) {
  const out: Array<{ start: number; end: number }> = [];
  for (const h of [...list].sort((x, y) => x.start - y.start)) {
    const last = out[out.length - 1];
    if (last && h.start <= last.end) last.end = Math.max(last.end, h.end);
    else out.push({ ...h });
  }
  return out;
}
/** Programările suprapuse stau una lângă alta: banda fiecăreia și câte benzi are grupul. */
function lanes(list: Booking[]) {
  const out = new Map<string, { lane: number; n: number }>();
  let group: string[] = [];
  let ends: number[] = [];
  let groupEnd = 0;
  const flush = () => {
    for (const id of group) out.get(id)!.n = ends.length;
    group = [];
    ends = [];
    groupEnd = 0;
  };
  for (const b of [...list].sort((x, y) => Date.parse(x.start) - Date.parse(y.start))) {
    const s = Date.parse(b.start),
      e = Date.parse(b.end);
    if (group.length && s >= groupEnd) flush();
    let i = ends.findIndex((x) => x <= s);
    if (i < 0) {
      i = ends.length;
      ends.push(e);
    } else ends[i] = e;
    out.set(b.id, { lane: i, n: 1 });
    group.push(b.id);
    groupEnd = Math.max(groupEnd, e);
  }
  flush();
  return out;
}

/** Ceasul calendarului: se actualizează exact la fiecare minut nou și imediat ce revii la fereastră
 *  (browserul oprește ceasurile când fereastra e în bară sau calculatorul doarme, așa că ne resincronizăm atunci). */
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let t = 0;
    const tick = () => {
      window.clearTimeout(t);
      const d = new Date();
      setNow(d);
      // Următoarea bătaie: la începutul minutului următor (+50 ms siguranță).
      t = window.setTimeout(tick, 60_000 - (d.getTime() % 60_000) + 50);
    };
    tick();
    const back = () => document.visibilityState === 'visible' && tick();
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    window.addEventListener('pageshow', back);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('focus', back);
      window.removeEventListener('pageshow', back);
    };
  }, []);
  return now;
}

const LIVE_MS = 15_000;

export function CalendarPage({ me }: { me: Me }) {
  const now = useNow();
  const [day, setDay] = useState(today());
  const [open, setOpen] = useState<Booking | null>(null);
  // ✓ de pe calendar: panoul se deschide direct la încasare.
  const [openCheckout, setOpenCheckout] = useState(false);
  // Fereastra mică de la trecerea cu mouse-ul peste o programare.
  const [hover, setHover] = useState<{ b: Booking; x: number; y: number } | null>(null);
  const [quickErr, setQuickErr] = useState<string | null>(null);
  const [create, setCreate] = useState<{ barberId?: string; time?: string; outside?: boolean; day?: string; walkIn?: boolean } | null>(null);
  // Click pe o oră liberă: un meniu mic, ca în Barberly (programare, blochează, eveniment, pauză, liber).
  const [menu, setMenu] = useState<{ x: number; y: number; barberId: string | null; time: string; outside: boolean; day: string } | null>(null);
  const [blockNew, setBlockNew] = useState<{ barberId: string | null; day: string; start: string; kind: BlockKind; label: string; len: number } | null>(null);
  const [blockOpen, setBlockOpen] = useState<(BlockOccurrence & { col?: string }) | null>(null);
  // Tragerea cu mouse-ul: ții apăsat pe o programare și o duci la altă oră (sau la alt frizer / altă zi), apoi confirmi.
  const [drag, setDrag] = useState<Drag | null>(null);
  const [moveAsk, setMoveAsk] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const justDragged = useRef(false);
  const datePick = useRef<HTMLInputElement>(null);
  // „Toată ziua”: calendarul se întinde 07:00–22:00, cu orele din afara programului hașurate (și programabile). Ținut minte în browser.
  const [wide, setWide] = useState(() => {
    try {
      return localStorage.getItem(WIDE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const toggleWide = () => {
    setWide(!wide);
    try {
      localStorage.setItem(WIDE_KEY, wide ? '0' : '1');
    } catch {
      // fără stocare: alegerea ține doar până la reîncărcare
    }
  };
  // Zi sau săptămână (ținut minte în browser).
  const [view, setView] = useState<'day' | 'week'>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === 'week' ? 'week' : 'day';
    } catch {
      return 'day';
    }
  });
  const pickView = (v: 'day' | 'week') => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // fără stocare: alegerea ține doar până la reîncărcare
    }
  };

  const meta = useLoad(() => Promise.all([api<Barber[]>('GET', '/admin/barbers'), api<Service[]>('GET', '/admin/services')]));
  // Pasul din Setări → Reguli de programare (la fel ca orele libere și calendarul din aplicație).
  const biz = useLoad(() => api<{ slotStepMin?: number }>('GET', '/business'));
  const step = biz.data?.slotStepMin || 15;
  // Filtrul pe locație apare doar când salonul are mai multe locații active ('' = toate).
  const locs = useLoad(() => api<Location[]>('GET', '/admin/locations'));
  const [loc, setLoc] = useState('');
  const activeLocs = (locs.data ?? []).filter((l) => l.active);
  const week = view === 'week';
  // Săptămâna începe lunea.
  const days = week ? Array.from({ length: 7 }, (_, i) => addDays(day, i - ((weekdayOf(day) + 6) % 7))) : [day];
  const first = days[0];
  const last = days[days.length - 1];
  const from = localToIso(first, '00:00');
  const to = localToIso(addDays(last, 1), '00:00');
  const bookings = useLoad(() => api<Booking[]>('GET', `/admin/bookings?from=${from}&to=${to}`), [from, to]);
  const off = useLoad(() => api<TimeOff[]>('GET', `/admin/time-off?from=${from}`), [from]);
  // Blocurile din program (pauză, liber, curs, doar membri) în zilele afișate.
  const blocks = useLoad(() => api<BlockOccurrence[]>('GET', `/admin/blocks/occurrences?from=${first}&to=${last}`), [first, last]);
  // Câți clienți așteaptă un loc liber în zilele afișate (Listă de așteptare).
  const waiting = useLoad(() => api<Array<{ active: boolean }>>('GET', `/admin/waitlist?from=${first}&to=${last}`), [first, last]);

  const [barbers, services] = meta.data ?? [[], []];
  const own = me.permissions.bookings_all ? null : me.barberId;
  const [hidden, setHidden] = useState<string[]>([]);
  const activeBarbers = barbers.filter((b) => b.active && (!own || b.id === own) && (!loc || b.locationId === loc));
  const cols = activeBarbers.filter((b) => !hidden.includes(b.id));
  const colorOf = (id: string) => {
    const i = barbers.findIndex((b) => b.id === id);
    return i < 0 ? BARBER_PALETTE[0] : barberColor(barbers[i], i);
  };
  const shown = (bookings.data ?? []).filter((b) => b.status !== 'cancelled' && cols.some((c) => c.id === b.barberId));
  // În săptămână, concediile și blocurile unui singur frizer apar doar când e afișat doar el.
  const single = cols.length === 1 ? cols[0].id : null;

  // Intervalul afișat: de la cea mai devreme oră de program până la cea mai târzie (+ programări în afara lui).
  const [startMin, endMin] = useMemo(() => {
    let s = 9 * 60,
      e = 20 * 60;
    const wds = days.map(weekdayOf);
    const hrs = cols.flatMap((b) => b.hours.filter((h) => wds.includes(h.weekday)));
    if (hrs.length) {
      s = Math.min(...hrs.map((h) => h.start));
      e = Math.max(...hrs.map((h) => h.end));
    }
    for (const b of bookings.data ?? []) {
      s = Math.min(s, minutesOf(b.start));
      e = Math.max(e, minutesOf(b.end) || 1440);
    }
    if (wide) {
      s = Math.min(s, WIDE_FROM);
      e = Math.max(e, WIDE_TO);
    }
    return [Math.floor(s / 60) * 60, Math.ceil(e / 60) * 60];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cols, bookings.data, first, last, wide]);

  const height = (endMin - startMin) * PX;
  const nowMin = days.includes(dayOf(now)) ? minutesOf(now.toISOString()) : -1;
  const nowIn = nowMin >= startMin && nowMin <= endMin;
  const reload = () => {
    bookings.reload();
  };
  // Calendarul e „live”: verificăm programările la fiecare 15 secunde cât fereastra e deschisă și imediat
  // ce revii la ea (din bara de jos, din altă filă, după ce calculatorul a stat în repaus sau a revenit internetul).
  // Nu reîncărcăm în timp ce muți o programare cu mouse-ul.
  const refreshAll = () => {
    if (dragRef.current) return;
    bookings.reload();
    blocks.reload();
    off.reload();
    waiting.reload();
  };
  const refreshRef = useRef(refreshAll);
  refreshRef.current = refreshAll;
  useEffect(() => {
    const t = window.setInterval(() => document.visibilityState === 'visible' && refreshRef.current(), LIVE_MS);
    const back = () => document.visibilityState === 'visible' && refreshRef.current();
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    window.addEventListener('online', back);
    window.addEventListener('pageshow', back);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('focus', back);
      window.removeEventListener('online', back);
      window.removeEventListener('pageshow', back);
    };
  }, []);
  // Clopoțelul anunță cererile noi și răspunsurile date din listă: calendarul se reîncarcă singur.
  useEffect(() => {
    const f = () => bookings.reload();
    window.addEventListener(BOOKINGS_CHANGED, f);
    return () => window.removeEventListener(BOOKINGS_CHANGED, f);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const canDrag = (x: Booking) => me.permissions.bookings_manage && x.status === 'confirmed';
  /** Apăsat pe o programare: tragerea pornește abia după ce mouse-ul se mișcă puțin, ca un click simplu să deschidă panoul. */
  const dragStart = (e: ReactPointerEvent<HTMLDivElement>, x: Booking) => {
    if (e.button !== 0 || e.pointerType !== 'mouse' || !canDrag(x)) return;
    if ((e.target as HTMLElement).closest('button')) return;
    const r = e.currentTarget.getBoundingClientRect();
    const len = Math.round((Date.parse(x.end) - Date.parse(x.start)) / 60000);
    const grab = (e.clientY - r.top) / PX;
    const x0 = e.clientX,
      y0 = e.clientY;
    let started = false;
    let lastY = y0;
    let lastX = x0;
    // Lângă marginea de sus/jos a ferestrei, pagina se derulează singură cât timp ții programarea acolo.
    const scroller = window.setInterval(() => {
      if (!started) return;
      const edge = 70;
      const dy = lastY < edge ? -(edge - lastY) / 3 : lastY > window.innerHeight - edge ? (lastY - (window.innerHeight - edge)) / 3 : 0;
      if (dy) {
        window.scrollBy(0, dy);
        place(lastX, lastY);
      }
    }, 30);
    const place = (cx: number, cy: number) => {
      const col = (document.elementFromPoint(cx, cy) as HTMLElement | null)?.closest<HTMLElement>('.cal-col[data-day]');
      const prev = dragRef.current;
      if (!col) return;
      const top = col.getBoundingClientRect().top;
      let m = Math.round((startMin + (cy - top) / PX - grab) / step) * step;
      m = Math.max(startMin, Math.min(m, endMin - Math.min(len, endMin - startMin)));
      const d = col.dataset.day!;
      const barberId = col.dataset.barber || x.barberId;
      if (prev && prev.day === d && prev.barberId === barberId && prev.min === m) return;
      // La alt frizer, locul arătat are durata lui pentru serviciu (ca la salvare).
      const to = barberId !== x.barberId ? barbers.find((b) => b.id === barberId) : null;
      const svc = services.find((v) => v.id === x.serviceId);
      const extrasMin = (x.extras ?? []).reduce((a, e) => a + (e.addon ? 0 : e.durationMin), 0);
      const l = to ? (to.durations?.[x.serviceId] ?? svc?.durationMin ?? len - extrasMin) + extrasMin : len;
      const s0 = Date.parse(localToIso(d, hm(m)));
      const clash = shown.some((o) => o.id !== x.id && o.barberId === barberId && Date.parse(o.start) < s0 + l * 60000 && Date.parse(o.end) > s0);
      const next: Drag = { b: x, day: d, barberId, min: m, len: l, clash };
      dragRef.current = next;
      setDrag(next);
    };
    const move = (ev: PointerEvent) => {
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (!started) {
        if (Math.abs(ev.clientX - x0) < 5 && Math.abs(ev.clientY - y0) < 5) return;
        started = true;
        setHover(null);
        document.body.classList.add('cal-dragging');
      }
      ev.preventDefault();
      place(ev.clientX, ev.clientY);
    };
    const stop = (cancel: boolean) => {
      window.clearInterval(scroller);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('keydown', key);
      document.body.classList.remove('cal-dragging');
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!started) return;
      // Clickul care urmează după tragere nu mai deschide nimic (nici panoul, nici meniul orei libere).
      justDragged.current = true;
      const eat = (ev: MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener('click', eat, true);
      window.setTimeout(() => {
        justDragged.current = false;
        window.removeEventListener('click', eat, true);
      }, 0);
      if (cancel || !d) return;
      const same = d.barberId === x.barberId && localToIso(d.day, hm(d.min)) === x.start;
      if (!same) setMoveAsk(d);
    };
    const up = () => stop(false);
    const key = (ev: KeyboardEvent) => ev.key === 'Escape' && stop(true);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('keydown', key);
  };

  /** O programare din calendar: ora, clientul, serviciul și starea în colț. */
  const card = (x: Booking, lane: { lane: number; n: number }, color: string, withBarber: boolean) => {
    const s = minutesOf(x.start);
    const len = (Date.parse(x.end) - Date.parse(x.start)) / 60000;
    const started = Date.parse(x.start) < Date.now();
    const canQuick = me.permissions.bookings_manage && x.status === 'confirmed';
    const h = Math.max(len * PX - 2, 22);
    return (
      <div
        key={x.id}
        className={`cal-ev ${x.status}${h < 54 ? ' short' : ''}${x.identity ? ' has-id' : ''}${x.clientBirthday ? ' bday' : ''}${open?.id === x.id ? ' sel' : ''}${canDrag(x) ? ' drag' : ''}${drag?.b.id === x.id ? ' lifted' : ''}`}
        style={{
          top: (s - startMin) * PX + 1,
          height: h,
          left: `calc(5px + (100% - 10px) * ${lane.lane / lane.n})`,
          width: `calc((100% - 10px) / ${lane.n} - ${lane.n > 1 ? 3 : 0}px)`,
          ['--c' as string]: color,
          ['--bc' as string]: color,
        }}
        onPointerDown={(e) => dragStart(e, x)}
        onClick={() => {
          if (justDragged.current) return;
          setHover(null);
          setOpenCheckout(false);
          setOpen(x);
        }}
        onMouseEnter={(e) => {
          if (dragRef.current) return;
          const r = e.currentTarget.getBoundingClientRect();
          setHover({ b: x, x: r.right, y: r.top });
        }}
        onMouseLeave={() => setHover(null)}
      >
        <span className={`cal-dot ${x.status}`} aria-hidden="true" />
        {STATUS_SHORT[x.status] ? <span className={`pill ${x.status}`}>{STATUS_SHORT[x.status]}</span> : null}
        {canQuick ? (
          <span className="cal-quick">
            <button
              type="button"
              className="no"
              title="Anulează programarea"
              aria-label="Anulează programarea"
              onClick={async (e) => {
                e.stopPropagation();
                setHover(null);
                if (!confirm(`Anulezi programarea lui ${x.clientName || 'client'} de la ${time(x.start)}? Ora se eliberează și clientul primește mesaj.`)) return;
                try {
                  setQuickErr(null);
                  await api('PATCH', `/admin/bookings/${x.id}`, { status: 'cancelled' });
                  reload();
                } catch (err) {
                  setQuickErr(errorText(err));
                }
              }}
            >
              <Icon name="x" size={14} />
            </button>
            <button
              type="button"
              className="ok"
              disabled={!started}
              title={started ? 'Programare încheiată: încasează' : 'Se poate marca încheiată după ce începe'}
              aria-label="Programare încheiată"
              onClick={(e) => {
                e.stopPropagation();
                setHover(null);
                setOpenCheckout(true);
                setOpen(x);
              }}
            >
              <Icon name="check" size={14} />
            </button>
          </span>
        ) : null}
        <span className="cal-ev-time">
          {time(x.start)} – {time(x.end)}
        </span>
        <b>
          {x.status === 'completed' ? '✓ ' : x.status === 'no_show' ? '✗ ' : ''}
          {x.clientBirthday ? '🕯️ ' : ''}
          {x.onlinePaid && !x.onlineRefunded && x.status !== 'cancelled' ? (
            <span className="cal-paid" title={`Plătită cu cardul: ${x.onlinePaid} lei. Nu se mai încasează la salon.`}>
              💳 Plătit
            </span>
          ) : null}
          {x.lateMin && x.status === 'confirmed' ? <span className="cal-late" title={x.lateNote || 'Clientul întârzie'}>⏰ +{x.lateMin}′ </span> : null}
          {!x.lateMin && x.lateNote && x.status === 'confirmed' ? <span className="cal-late" title={x.lateNote}>💬 </span> : null}
          {x.clientName || x.clientPhone}
        </b>
        <span className="cal-ev-svc">
          {x.status === 'requested' ? 'Cerere · ' : ''}
          {x.serviceName}
          {x.extras?.length ? ` + ${x.extras.map((e) => e.name).join(' + ')}` : ''}
          {withBarber ? ` · ${x.barberName}` : ''}
        </span>
        {x.identity ? (
          <span className="cal-ev-id" title="Clientul are poze sau o descriere în TAF Identity (în fișa lui)">
            <Icon name="image" size={13} /> TAF Identity
          </span>
        ) : null}
      </div>
    );
  };

  /** O coloană: un frizer (zi) sau o zi (săptămână), cu liniile, zonele hașurate, pauzele și programările. */
  const column = (key: string, d: string, barberId: string | null, hrsAll: Array<{ start: number; end: number }>, list: Booking[], withBarber: boolean) => {
    const hrs = merge(hrsAll);
    const dFrom = Date.parse(localToIso(d, '00:00'));
    const dTo = Date.parse(localToIso(addDays(d, 1), '00:00'));
    // Zonele hașurate: în afara programului. Concediile apar ca un card gri, dar contează tot ca „în afara programului”.
    const gaps: Array<[number, number]> = [];
    let cur = startMin;
    for (const h of hrs) {
      if (h.start > cur) gaps.push([cur, h.start]);
      cur = Math.max(cur, h.end);
    }
    if (cur < endMin) gaps.push([cur, endMin]);
    const offs: Array<{ s: number; e: number; label: string }> = [];
    for (const t of off.data ?? []) {
      if (t.barberId && t.barberId !== barberId) continue;
      const s = Date.parse(t.start),
        e = Date.parse(t.end);
      if (e <= dFrom || s >= dTo) continue;
      offs.push({ s: s <= dFrom ? startMin : Math.max(minutesOf(t.start), startMin), e: e >= dTo ? endMin : Math.min(minutesOf(t.end), endMin), label: t.reason || 'Concediu' });
    }
    const all: Array<[number, number]> = [...gaps, ...offs.map((o): [number, number] => [o.s, o.e])];
    const dayBlocks = (blocks.data ?? []).filter((o) => dayOf(o.start) === d && (!o.barberId || o.barberId === barberId));
    const lane = lanes(list);
    const isToday = d === today();
    return (
      <div
        key={key}
        className={`cal-col cal-empty${isToday && week ? ' today' : ''}`}
        data-day={d}
        data-barber={barberId ?? ''}
        onClick={(e) => {
          const cl = (e.target as HTMLElement).classList;
          if (e.target !== e.currentTarget && !cl.contains('cal-off') && !cl.contains('cal-line') && !cl.contains('cal-block') && !cl.contains('cal-pause')) return;
          const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
          const m = Math.floor((startMin + y / PX) / step) * step;
          // Pe zona hașurată (în afara programului sau concediu): programarea se deschide direct „la altă oră”.
          const outside = all.some(([gs, ge]) => m >= gs && m < ge);
          const canBlock = me.permissions.timeoff && (me.owner || !me.barberId || !barberId || barberId === me.barberId);
          if (!me.permissions.bookings_create && !canBlock) return;
          setHover(null);
          setMenu({ x: e.clientX, y: e.clientY, barberId, time: hm(m), outside, day: d });
        }}
        title="Click pe o oră: programare nouă, blochează intervalul sau adaugă un eveniment"
      >
        {Array.from({ length: Math.ceil((endMin - startMin) / step) }, (_, i) => (
          <div key={i} className={(i * step) % 60 ? 'cal-line' : 'cal-line hour'} style={{ top: i * step * PX }} />
        ))}
        {gaps.map(([s, e], i) => (
          <div key={i} className="cal-off" style={{ top: (s - startMin) * PX, height: (e - s) * PX }} />
        ))}
        {offs.map((o, i) =>
          o.e > o.s ? (
            <div key={'o' + i} className="cal-pause" style={{ top: (o.s - startMin) * PX + 1, height: Math.max((o.e - o.s) * PX - 2, 20) }} title={o.label}>
              <span className="cal-ev-time">
                {hm(o.s)} – {hm(o.e)} <Icon name="coffee" size={14} />
              </span>
              <b>{o.label}</b>
            </div>
          ) : null,
        )}
        {dayBlocks.map((o) => {
          const s = Math.max(minutesOf(o.start), startMin);
          const e = Math.min(minutesOf(o.end) || 1440, endMin);
          if (e <= s) return null;
          const title = `${o.label} · ${time(o.start)}–${time(o.end)}${o.repeat ? ' · în fiecare săptămână' : ''}${o.kind === 'members' ? ' · în aplicație orele le văd doar membrii' : ''}`;
          // „Doar membri” rămâne o zonă colorată (orele sunt de lucru); pauzele și liberele sunt carduri gri.
          return o.kind === 'members' ? (
            <div key={o.blockId} className="cal-block members" style={{ top: (s - startMin) * PX, height: (e - s) * PX, ['--c' as string]: blockKind(o.kind).color }} title={title}>
              {/* Zona rămâne liberă pentru click pe ore; doar eticheta deschide fereastra cu „Șterge”. */}
              <button
                type="button"
                title="Vezi ora TAF Club și șterge-o"
                onClick={(ev) => {
                  ev.stopPropagation();
                  setHover(null);
                  setBlockOpen({ ...o, col: barberId ?? undefined });
                }}
              >
                ★ {o.label} ✕
              </button>
            </div>
          ) : (
            <div
              key={o.blockId}
              className="cal-block cal-pause"
              style={{ top: (s - startMin) * PX + 1, height: Math.max((e - s) * PX - 2, 20), ['--c' as string]: blockKind(o.kind).color, cursor: 'pointer' }}
              title={title}
              onClick={(ev) => {
                ev.stopPropagation();
                setHover(null);
                setBlockOpen({ ...o, col: barberId ?? undefined });
              }}
            >
              <span className="cal-ev-time">
                {hm(s)} – {hm(e)} <Icon name="coffee" size={14} />
              </span>
              <b>{o.kind === 'lunch' ? 'Pauză' : o.label}</b>
            </div>
          );
        })}
        {week && isToday && nowIn ? <div className="cal-now" style={{ top: (nowMin - startMin) * PX }} /> : null}
        {list.map((x) => card(x, lane.get(x.id) ?? { lane: 0, n: 1 }, colorOf(x.barberId), withBarber))}
        {drag && drag.day === d && (barberId === null || drag.barberId === barberId) ? (
          <div className={`cal-ghost${drag.clash ? ' clash' : ''}`} style={{ top: (drag.min - startMin) * PX + 1, height: Math.max(drag.len * PX - 2, 22), ['--c' as string]: colorOf(drag.barberId) }}>
            <b>
              {hm(drag.min)} – {hm(drag.min + drag.len)}
            </b>
            <span>{drag.clash ? 'Atenție: se suprapune cu altă programare' : drag.b.clientName || drag.b.clientPhone}</span>
          </div>
        ) : null}
      </div>
    );
  };

  const colW = week ? 130 : 180;
  const grid = `64px repeat(${week ? 7 : cols.length}, minmax(0, 1fr))`;
  const dateText = week ? rangeF.formatRange(new Date(first + 'T12:00:00Z'), new Date(last + 'T12:00:00Z')) : longDate(day + 'T12:00:00Z');

  return (
    <>
      <TopBar>
        <h1 className="top-title">Calendar</h1>
        <span className="cal-nav">
          <button className="ghost sq" onClick={() => setDay(addDays(day, week ? -7 : -1))} aria-label={week ? 'Săptămâna anterioară' : 'Ziua anterioară'}>
            <Icon name="chevL" size={18} />
          </button>
          <button className="ghost" onClick={() => setDay(today())}>
            Azi
          </button>
          <button className="ghost sq" onClick={() => setDay(addDays(day, week ? 7 : 1))} aria-label={week ? 'Săptămâna următoare' : 'Ziua următoare'}>
            <Icon name="chevR" size={18} />
          </button>
        </span>
        <span className="cal-date">
          <button
            className="link"
            onClick={() => {
              try {
                datePick.current?.showPicker();
              } catch {
                datePick.current?.focus();
              }
            }}
            title="Alege ziua"
          >
            {dateText.charAt(0).toUpperCase() + dateText.slice(1)}
          </button>
          <input ref={datePick} type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} tabIndex={-1} aria-label="Alege ziua" />
        </span>
        <span className="seg cal-view" role="group" aria-label="Vizualizare">
          <button className={week ? '' : 'on'} onClick={() => pickView('day')} aria-pressed={!week}>
            Zi
          </button>
          <button className={week ? 'on' : ''} onClick={() => pickView('week')} aria-pressed={week}>
            Săptămână
          </button>
        </span>
      </TopBar>

      <div className="cal-tools">
        {activeBarbers.length > 1 ? (
          <span className="row" style={{ gap: 6 }}>
            {activeBarbers.map((b) => {
              const on = !hidden.includes(b.id);
              return (
                <button
                  key={b.id}
                  className={`chip${on ? ' on' : ''}`}
                  style={{ ['--c' as string]: colorOf(b.id) }}
                  onClick={() => setHidden(on ? [...hidden, b.id] : hidden.filter((h) => h !== b.id))}
                  aria-pressed={on}
                >
                  <span className="dot" style={{ background: colorOf(b.id) }} /> {b.name}
                </button>
              );
            })}
          </span>
        ) : null}
        <span className="muted small">{countText(shown.length)}</span>
        {waiting.data?.some((w) => w.active) ? (
          <a className="small" href="#/waitlist">
            {waiting.data.filter((w) => w.active).length} pe lista de așteptare
          </a>
        ) : null}
        <span className="row" style={{ gap: 8, marginLeft: 'auto' }}>
          {activeLocs.length > 1 && !own ? (
            <select value={loc} onChange={(e) => setLoc(e.target.value)} aria-label="Locația">
              <option value="">Toate locațiile</option>
              {activeLocs.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          ) : null}
          <button className={`ghost sm${wide ? ' on' : ''}`} onClick={toggleWide} title="Arată și orele din afara programului (hașurate), ca să poți programa peste ele">
            {wide ? 'Doar programul' : 'Arată toată ziua'}
          </button>
        </span>
      </div>

      {blocks.data?.length ? (
        <div className="row small muted" style={{ gap: 12, marginBottom: 10, flexWrap: 'wrap' }}>
          {[...new Map(blocks.data.map((o) => [o.kind === 'other' ? o.label : o.kind, o])).values()].map((o) => (
            <span key={o.blockId}>
              <span className="dot" style={{ background: blockKind(o.kind).color, marginRight: 4 }} />
              {o.label}
            </span>
          ))}
        </div>
      ) : null}

      {!meta.data || !bookings.data ? (
        <Loading error={meta.error || bookings.error} />
      ) : !cols.length ? (
        <p className="muted">{activeBarbers.length ? 'Alege cel puțin un frizer de mai sus.' : 'Nu există frizeri activi. Adaugă unul în Afaceri → Frizeri.'}</p>
      ) : (
        <div className="table-wrap cal-wrap">
          <div className={`cal${week ? ' week' : ''}`} style={{ minWidth: 64 + (week ? 7 : cols.length) * colW }}>
            <div className="cal-head" style={{ gridTemplateColumns: grid }}>
              <div />
              {week
                ? days.map((d) => {
                    const list = shown.filter((x) => dayOf(x.start) === d);
                    const mins = list.reduce((a, x) => a + (Date.parse(x.end) - Date.parse(x.start)) / 60000, 0);
                    return (
                      <button key={d} className={`cal-dayhead${d === today() ? ' today' : ''}`} onClick={() => (setDay(d), pickView('day'))} title="Deschide ziua">
                        <b>{dayHeadF.format(new Date(d + 'T12:00:00Z'))}</b>
                        <span className="muted small">{list.length ? `${countText(list.length)} · ${durText(mins)}` : 'nicio programare'}</span>
                      </button>
                    );
                  })
                : cols.map((b) => {
                    const list = shown.filter((x) => x.barberId === b.id);
                    const mins = list.reduce((a, x) => a + (Date.parse(x.end) - Date.parse(x.start)) / 60000, 0);
                    return (
                      <div key={b.id} className="cal-barber">
                        {b.photoUrl ? (
                          <img className="cal-av" src={b.photoUrl} alt="" style={{ borderColor: colorOf(b.id) }} />
                        ) : (
                          <span className="cal-av" style={{ borderColor: colorOf(b.id) }}>
                            {(b.name || b.initials).trim().charAt(0).toUpperCase()}
                          </span>
                        )}
                        <span className="cal-barber-txt">
                          <b>{b.name}</b>
                          <span className="muted small">{list.length ? `${countText(list.length)} · ${durText(mins)}` : 'nicio programare'}</span>
                        </span>
                      </div>
                    );
                  })}
            </div>
            <div className="cal-body" style={{ gridTemplateColumns: grid, height }}>
              <div className="cal-times">
                {/* Ora pe fiecare linie a pasului (ca în aplicație); orele fixe mai vizibile. */}
                {/* Ora de lângă linia de acum nu se mai scrie, ca să nu se suprapună. */}
                {Array.from({ length: Math.floor((endMin - startMin) / step) + 1 }, (_, i) =>
                  i > 0 && nowIn && Math.abs(startMin + i * step - nowMin) < 8 ? null : (
                    <span key={i} className={(i * step) % 60 ? '' : 'hour'} style={{ top: i * step * PX }}>
                      {hm(startMin + i * step)}
                    </span>
                  ),
                )}
                {nowIn ? (
                  <span className="cal-now-label" style={{ top: (nowMin - startMin) * PX }}>
                    {hm(nowMin)}
                  </span>
                ) : null}
              </div>
              {week
                ? days.map((d) => {
                    const wd = weekdayOf(d);
                    return column(
                      d,
                      d,
                      single,
                      cols.flatMap((b) => b.hours.filter((h) => h.weekday === wd)),
                      shown.filter((x) => dayOf(x.start) === d),
                      cols.length > 1,
                    );
                  })
                : cols.map((b) =>
                    column(
                      b.id,
                      day,
                      b.id,
                      b.hours.filter((h) => h.weekday === weekdayOf(day)),
                      shown.filter((x) => x.barberId === b.id),
                      false,
                    ),
                  )}
              {!week && nowIn ? <div className="cal-now span" style={{ top: (nowMin - startMin) * PX }} /> : null}
            </div>
          </div>
        </div>
      )}

      {(bookings.data ?? []).some((b) => b.status === 'cancelled') ? (
        <details style={{ marginTop: 14 }}>
          <summary className="muted">{week ? 'Anulate în această săptămână' : 'Anulate în această zi'}</summary>
          {(bookings.data ?? [])
            .filter((b) => b.status === 'cancelled')
            .map((b) => (
              <div key={b.id} className="small muted" style={{ padding: '4px 0' }}>
                {week ? `${date(b.start)} ` : ''}
                {time(b.start)} · {b.clientName || b.clientPhone} · {b.serviceName} · {b.barberName}
                {b.requestOutcome === 'refused' ? ` · cerere refuzată${b.refuseReason ? `: ${b.refuseReason}` : ''}` : b.requestOutcome === 'expired' ? ' · cerere expirată (fără răspuns)' : ''}
              </div>
            ))}
        </details>
      ) : null}

      {quickErr ? (
        <div className="err" style={{ marginTop: 10 }}>
          {quickErr}
        </div>
      ) : null}

      {hover && !open && !drag ? (
        <div className="cal-pop" style={{ left: Math.min(hover.x + 10, window.innerWidth - 300), top: Math.max(8, Math.min(hover.y, window.innerHeight - 190)) }} role="tooltip">
          <div className="row" style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'nowrap' }}>
            <b>
              {time(hover.b.start)} – {time(hover.b.end)}
            </b>
            <span className={`pill ${hover.b.status}`}>{STATUS[hover.b.status]}</span>
          </div>
          <div className="cal-pop-name">
            {hover.b.clientBirthday ? '🕯️ ' : ''}
            {hover.b.clientName || hover.b.clientPhone || 'Client'}
          </div>
          {(hover.b.lateMin || hover.b.lateNote) && hover.b.status === 'confirmed' ? (
            <div className="cal-late">
              💬 {hover.b.lateMin ? `Întârzie ${hover.b.lateMin} min` : ''}
              {hover.b.lateMin && hover.b.lateNote ? ' · ' : ''}
              {hover.b.lateNote ? `„${hover.b.lateNote}”` : ''}
            </div>
          ) : null}
          <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
            <span className="dot" style={{ background: services.find((x) => x.id === hover.b.serviceId)?.color || colorOf(hover.b.barberId) }} />
            <span style={{ flex: 1 }}>{[hover.b.serviceName, ...(hover.b.extras ?? []).map((e) => e.name)].join(' + ')}</span>
            <span className="muted">{Math.round((Date.parse(hover.b.end) - Date.parse(hover.b.start)) / 60000)} min</span>
          </div>
          {hover.b.note ? <div className="muted small">📝 {hover.b.note}</div> : null}
          <div className="muted small cal-pop-foot">
            {hover.b.status === 'requested' ? 'Cerere în așteptare: apasă ca s-o accepți sau s-o refuzi' : 'Apasă ca să deschizi panoul programării'}
          </div>
        </div>
      ) : null}

      {open ? (
        <BookingPanel
          key={open.id}
          b={open}
          color={colorOf(open.barberId)}
          canManage={me.permissions.bookings_manage}
          canCreate={me.permissions.bookings_create}
          allBarbers={!!me.permissions.bookings_all}
          owner={me.owner}
          online={!!me.onlinePayments}
          barbers={barbers}
          services={services}
          locations={locs.data ?? []}
          startCheckout={openCheckout}
          onClose={() => {
            setOpen(null);
            setOpenCheckout(false);
          }}
          onChange={reload}
        />
      ) : null}
      {moveAsk ? (
        <MoveConfirm
          ask={moveAsk}
          barbers={barbers}
          onClose={() => setMoveAsk(null)}
          onDone={() => {
            setMoveAsk(null);
            reload();
          }}
        />
      ) : null}
      {menu ? (
        <SlotMenu
          menu={menu}
          canBook={me.permissions.bookings_create}
          canBlock={me.permissions.timeoff && (me.owner || !me.barberId || !menu.barberId || menu.barberId === me.barberId)}
          barberName={barbers.find((b) => b.id === menu.barberId)?.name}
          onClose={() => setMenu(null)}
          onBook={() => {
            setCreate({ barberId: menu.barberId ?? undefined, time: menu.time, outside: menu.outside, day: menu.day });
            setMenu(null);
          }}
          onWalkIn={() => {
            setCreate({ barberId: menu.barberId ?? undefined, time: menu.time, outside: menu.outside, day: menu.day, walkIn: true });
            setMenu(null);
          }}
          onBlock={(kind, label, len) => {
            setBlockNew({ barberId: menu.barberId ?? (me.owner ? null : me.barberId), day: menu.day, start: menu.time, kind, label, len });
            setMenu(null);
          }}
        />
      ) : null}
      {blockNew ? (
        <BlockModal
          init={blockNew}
          barbers={activeBarbers}
          canAll={me.owner}
          onClose={() => setBlockNew(null)}
          onDone={() => {
            setBlockNew(null);
            blocks.reload();
            reload();
          }}
        />
      ) : null}
      {blockOpen ? (
        <BlockInfo
          o={blockOpen}
          barberName={blockOpen.barberId ? barbers.find((b) => b.id === blockOpen.barberId)?.name ?? '' : 'Toți frizerii'}
          team={activeBarbers}
          canDelete={me.permissions.timeoff && (me.owner || (me.barberId ? blockOpen.barberId === me.barberId : me.permissions.bookings_all))}
          onClose={() => setBlockOpen(null)}
          onDone={() => {
            setBlockOpen(null);
            blocks.reload();
          }}
        />
      ) : null}
      {create && meta.data ? (
        <NewBooking
          me={me}
          barbers={cols}
          services={services.filter((s) => s.active)}
          day={create.day ?? day}
          initial={create}
          onClose={() => setCreate(null)}
          onDone={(d) => {
            setCreate(null);
            if (!days.includes(d)) setDay(d);
            else reload();
          }}
        />
      ) : null}
    </>
  );
}

type Drag = { b: Booking; day: string; barberId: string; min: number; len: number; clash?: boolean };

/** „Muți programarea?”: după ce ai tras-o în calendar. Se salvează doar la „Da, mută”. */
function MoveConfirm({ ask, barbers, onClose, onDone }: { ask: Drag; barbers: Barber[]; onClose: () => void; onDone: () => void }) {
  const { b } = ask;
  const { busy, error, run, setError } = useAction();
  const [notify, setNotify] = useState(false);
  const [busyErr, setBusyErr] = useState(false);
  const start = localToIso(ask.day, hm(ask.min));
  const otherBarber = ask.barberId !== b.barberId;
  const to = barbers.find((x) => x.id === ask.barberId);
  // La alt frizer: trebuie să facă serviciul; durata se ia de la el (poate fi alta).
  const cannot = otherBarber && !!to?.serviceIds?.length && !to.serviceIds.includes(b.serviceId);
  const newLen = ask.len;
  const oldLen = Math.round((Date.parse(b.end) - Date.parse(b.start)) / 60000);
  const sameDay = dayOf(b.start) === ask.day;
  const save = (force: boolean) =>
    run(async () => {
      try {
        await api('PATCH', `/admin/bookings/${b.id}`, { start, ...(otherBarber && { barberId: ask.barberId }), force, notify });
        onDone();
      } catch (e) {
        if (e instanceof ApiError && e.message === 'slot_unavailable' && !force) setBusyErr(true);
        throw e;
      }
    });
  return (
    <Modal title="Muți programarea?" onClose={onClose}>
      <p style={{ marginTop: 0 }}>
        <b>{b.clientName || b.clientPhone || 'Client'}</b> · {b.serviceName}
      </p>
      <div className="move-ask">
        <div>
          <span className="muted small">Acum</span>
          <b>
            {sameDay ? '' : `${date(b.start)} · `}
            {time(b.start)} – {time(b.end)}
          </b>
          <span className="muted small">{b.barberName}</span>
        </div>
        <span aria-hidden="true">→</span>
        <div>
          <span className="muted small">Nou</span>
          <b>
            {sameDay ? '' : `${date(start)} · `}
            {hm(ask.min)} – {hm(ask.min + newLen)}
          </b>
          <span className="muted small">{to?.name ?? b.barberName}</span>
        </div>
      </div>
      {otherBarber && newLen !== oldLen && !cannot ? <p className="muted small">La {to?.name} serviciul durează {newLen} min, așa că programarea se termină la {hm(ask.min + newLen)}.</p> : null}
      {ask.clash ? (
        <p className="move-warn">
          Atenție: acolo e deja altă programare, așa că cele două se vor suprapune. Dacă știi ce faci, apasă „Da, mută peste”. Clienții nu pot face asta din aplicație sau de pe site.
        </p>
      ) : null}
      {cannot ? <p className="err">{to?.name} nu face „{b.serviceName}”. Mut-o la alt frizer sau schimbă serviciul din panoul programării.</p> : null}
      <label className="check small" style={{ margin: '10px 0' }}>
        <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Trimite clientului mesaj cu noua oră
      </label>
      {busyErr ? (
        <div className="err">
          Ora nouă nu e liberă: e în afara programului, într-o pauză sau peste altă programare. Poți s-o pui totuși acolo cu „Mută oricum”.
        </div>
      ) : error ? (
        <div className="err">{error}</div>
      ) : null}
      <div className="row" style={{ marginTop: 12, gap: 8 }}>
        {busyErr ? (
          <button disabled={busy || cannot} onClick={() => (setError(null), save(true))}>
            Mută oricum
          </button>
        ) : (
          <button disabled={busy || cannot} onClick={() => save(!!ask.clash)}>
            {busy ? 'Se mută…' : ask.clash ? 'Da, mută peste' : 'Da, mută'}
          </button>
        )}
        <button className="ghost" onClick={onClose}>
          Renunță
        </button>
      </div>
    </Modal>
  );
}

function NewBooking({
  me,
  barbers,
  services,
  day: initialDay,
  initial,
  onClose,
  onDone,
}: {
  me: Me;
  barbers: Barber[];
  services: Service[];
  day: string;
  initial: { barberId?: string; time?: string; outside?: boolean; walkIn?: boolean };
  onClose: () => void;
  onDone: (day: string) => void;
}) {
  // „Client fără programare” (walk-in): fără cont, fără mesaje; doar un nume opțional.
  const [walkIn, setWalkIn] = useState(!!initial.walkIn);
  const [walkName, setWalkName] = useState('');
  const [serviceId, setServiceId] = useState(services[0]?.id ?? '');
  // Servicii în plus la aceeași programare (ex. Vopsit barbă): timpul și prețul se adună.
  const [extraIds, setExtraIds] = useState<string[]>([]);
  // „Extra fără timp” (ex. Spălat, Ceară pe față): doar prețul se adună, orele libere nu se schimbă.
  const addons = useLoad(() => api<Service[]>('GET', '/admin/services?addons=1'), []);
  const [addonIds, setAddonIds] = useState<string[]>([]);
  const [barberId, setBarberId] = useState(initial.barberId ?? me.barberId ?? barbers[0]?.id ?? '');
  const barber = barbers.find((b) => b.id === barberId);
  const doesIt = (id: string) => !barber?.serviceIds?.length || barber.serviceIds.includes(id);
  useEffect(() => {
    setExtraIds((x) => x.filter((id) => id !== serviceId && doesIt(id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceId, barberId]);
  const totalMin = [serviceId, ...extraIds].reduce((a, id) => a + (barber?.durations?.[id] ?? services.find((s) => s.id === id)?.durationMin ?? 0), 0);
  const totalLei =
    [serviceId, ...extraIds].reduce((a, id) => a + (barber?.prices?.[id] ?? services.find((s) => s.id === id)?.price ?? 0), 0) +
    addonIds.reduce((a, id) => a + (barber?.prices?.[id] ?? addons.data?.find((s) => s.id === id)?.price ?? 0), 0);
  // Alt frizer, care nu face serviciul ales: trecem pe primul serviciu pe care îl face.
  useEffect(() => {
    if (barber?.serviceIds?.length && !barber.serviceIds.includes(serviceId)) {
      const first = services.find((s) => barber.serviceIds.includes(s.id));
      if (first) setServiceId(first.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [barberId]);
  const [day, setDay] = useState(initialDay);
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [start, setStart] = useState<string | null>(null);
  const [force, setForce] = useState(!!initial.outside);
  const [forceTime, setForceTime] = useState(initial.time ?? '10:00');
  const [notify, setNotify] = useState(true);
  // O singură rubrică de căutare (nume sau număr). Clientul ales din bază, sau unul nou adăugat cu „+”.
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<(Client & { visits?: number }) | null>(null);
  // Client nou care se creează odată cu programarea (când contul nu se poate face separat, fără dreptul de date de contact).
  const [staged, setStaged] = useState<{ name: string; phone: string } | null>(null);
  const [hits, setHits] = useState<(Client & { visits?: number })[] | null>(null);
  const [adding, setAdding] = useState<{ name: string; phone: string } | null>(null);
  const addAct = useAction();
  const { busy, error, run } = useAction();
  const canSearch = me.permissions.clients;

  useEffect(() => {
    const t0 = q.trim();
    if (!canSearch || picked || staged || adding || t0.replace(/\s/g, '').length < 3) {
      setHits(null);
      return;
    }
    const t = setTimeout(() => {
      api<(Client & { visits?: number })[]>('GET', `/admin/clients?q=${encodeURIComponent(t0)}`).then(
        (r) => setHits(r.slice(0, 8)),
        () => setHits([]),
      );
    }, 250);
    return () => clearTimeout(t);
  }, [q, picked, staged, adding, canSearch]);

  // „+”: ce ai scris deja în căutare trece în rubrica potrivită (cifre → telefon, litere → nume).
  const openAdd = () => {
    const t0 = q.trim();
    const isPhone = /^[\d+\s().-]+$/.test(t0) && t0.replace(/\D/g, '').length >= 3;
    addAct.setError(null);
    setAdding({ name: isPhone ? '' : t0, phone: isPhone ? t0 : '' });
    setHits(null);
  };
  const saveNew = () =>
    addAct.run(async () => {
      if (!adding) return;
      const nm = adding.name.trim();
      const ph = adding.phone.trim();
      if (me.permissions.clients && me.permissions.contacts) {
        try {
          const r = await api<{ id: string }>('POST', '/admin/clients', { name: nm, phone: ph });
          setPicked({ id: r.id, name: nm, phone: ph, visits: 0 } as Client & { visits?: number });
        } catch (e) {
          if (!(e instanceof ApiError) || e.code !== 'client_exists') throw e;
          // Numărul e deja în bază: alegem direct clientul existent.
          const found = await api<(Client & { visits?: number })[]>('GET', `/admin/clients?q=${encodeURIComponent(ph)}`);
          if (!found[0]) throw e;
          setPicked(found[0]);
        }
      } else {
        // Fără dreptul de date de contact, contul se face odată cu programarea (același lucru, la „Salvează”).
        if (ph.replace(/\D/g, '').length < 9) throw new ApiError('invalid_phone', 400);
        setStaged({ name: nm, phone: ph });
      }
      setAdding(null);
      setQ('');
    });

  useEffect(() => {
    if (!serviceId || !barberId) return;
    setSlots(null);
    setStart(null);
    api<Slot[]>('GET', `/availability?serviceId=${serviceId}&barberId=${barberId}&day=${day}${extraIds.length ? `&extra=${extraIds.join(',')}` : ''}`).then(
      (s) => {
        setSlots(s);
        // Dacă s-a dat click pe calendar la o oră liberă, o preselectăm.
        const pre = initial.time && s.find((x) => time(x.start) === initial.time);
        if (pre) setStart(pre.start);
        else if (initial.time && s.length) setStart(null);
      },
      () => setSlots([]),
    );
  }, [serviceId, barberId, day, initial.time, extraIds]);

  const submit = () =>
    run(async () => {
      await api('POST', '/admin/bookings', {
        ...(walkIn ? { walkIn: true, name: walkName.trim() } : picked ? { clientId: picked.id } : { phone: staged?.phone ?? '', name: staged?.name ?? '' }),
        serviceId,
        extraServiceIds: [...extraIds, ...addonIds],
        barberId,
        start: force ? localToIso(day, forceTime) : start,
        force,
        notify: walkIn ? false : notify,
      });
      onDone(day);
    });

  const ok = (walkIn || picked || staged) && serviceId && barberId && (force ? !!forceTime : !!start);

  return (
    <Modal title={walkIn ? 'Client fără programare' : 'Programare nouă'} onClose={onClose}>
      <div className="grid">
        {walkIn ? (
          <div className="card grid" style={{ background: 'var(--card-alt)', padding: '12px 14px' }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <strong>Walk-in, fără cont</strong>
              <button type="button" className="ghost sm" onClick={() => setWalkIn(false)}>
                Alege un client
              </button>
            </div>
            <Field label="Nume (opțional)">
              <input value={walkName} onChange={(e) => setWalkName(e.target.value)} maxLength={80} placeholder="Ex.: Mihai, tuns scurt" autoFocus />
            </Field>
            <p className="muted small" style={{ margin: 0 }}>
              Nu se face cont și clientul nu primește niciun mesaj. Ora apare ocupată peste tot (aplicație, site, Barberly), iar încasarea intră în registru și în statistici.
            </p>
          </div>
        ) : picked || staged ? (
          <div className="card row" style={{ background: 'var(--card-alt)', justifyContent: 'space-between', padding: '10px 14px' }}>
            <div>
              <strong>{(picked ?? staged)?.name || 'Fără nume'}</strong>
              <div className="muted small">
                {picked
                  ? [picked.phone, picked.visits ? `${picked.visits} ${picked.visits === 1 ? 'vizită' : 'vizite'}` : 'client nou, nicio vizită încă'].filter(Boolean).join(' · ')
                  : `${staged?.phone} · client nou (contul se face când salvezi programarea)`}
              </div>
            </div>
            <button
              type="button"
              className="ghost sm"
              onClick={() => {
                setPicked(null);
                setStaged(null);
              }}
            >
              Alt client
            </button>
          </div>
        ) : adding ? (
          <div className="card grid" style={{ background: 'var(--card-alt)', padding: '12px 14px' }}>
            <strong>Client nou</strong>
            <div className="grid two">
              <Field label="Nume">
                <input value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} autoFocus={!adding.name} />
              </Field>
              <Field label="Telefon">
                <input value={adding.phone} onChange={(e) => setAdding({ ...adding, phone: e.target.value })} placeholder="07xx xxx xxx" autoFocus={!!adding.name} />
              </Field>
            </div>
            <p className="muted small" style={{ margin: 0 }}>
              Clientul nu primește niciun mesaj când îi faci contul.
            </p>
            {addAct.error ? <div className="err">{addAct.error}</div> : null}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="ghost sm" onClick={() => setAdding(null)}>
                Renunță
              </button>
              <button type="button" className="sm" disabled={addAct.busy || !adding.name.trim() || adding.phone.replace(/\D/g, '').length < 9} onClick={saveNew}>
                Adaugă clientul
              </button>
            </div>
          </div>
        ) : (
          <div style={{ position: 'relative' }}>
            <Field label="Client">
              <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                {canSearch ? (
                  <input
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="Caută după nume sau număr de telefon"
                    autoFocus
                    style={{ flex: 1 }}
                  />
                ) : (
                  <span className="muted small" style={{ flex: 1 }}>
                    Apasă „+” ca să adaugi clientul.
                  </span>
                )}
                <button type="button" className="cl-add" onClick={openAdd} title="Client nou" aria-label="Client nou">
                  +
                </button>
              </div>
            </Field>
            <button type="button" className="ghost sm" style={{ marginTop: 6 }} onClick={() => setWalkIn(true)}>
              Fără cont: client fără programare (walk-in)
            </button>
            {hits ? (
              <div className="suggest">
                {hits.length ? (
                  <div className="muted small" style={{ padding: '6px 12px' }}>
                    Clienți găsiți în bază:
                  </div>
                ) : (
                  <div className="muted small" style={{ padding: '6px 12px' }}>
                    Niciun client găsit.
                  </div>
                )}
                {hits.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => {
                      setPicked(h);
                      setHits(null);
                    }}
                  >
                    <strong>{h.name || 'Fără nume'}</strong>
                    <span className="muted small">
                      {[h.phone, h.visits ? `${h.visits} ${h.visits === 1 ? 'vizită' : 'vizite'}` : ''].filter(Boolean).join(' · ')}
                    </span>
                  </button>
                ))}
                <button type="button" onClick={openAdd}>
                  <strong>+ Client nou „{q.trim()}”</strong>
                  <span className="muted small">îi faci cont acum</span>
                </button>
              </div>
            ) : null}
          </div>
        )}
        <Field label="Serviciu">
          <select value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
            {services
              .filter((s) => !barber?.serviceIds?.length || barber.serviceIds.includes(s.id))
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {/* Durata și prețul frizerului ales (din Frizeri → Servicii, prețuri și durate), altfel cele standard. */}
                  {s.name} · {barber?.durations?.[s.id] ?? s.durationMin} min · {lei(barber?.prices?.[s.id] ?? s.price)}
                </option>
              ))}
          </select>
          {extraIds.map((id, i) => (
            <div className="row" key={i} style={{ gap: 6, marginTop: 6 }}>
              <select value={id} onChange={(e) => setExtraIds((x) => x.map((v, j) => (j === i ? e.target.value : v)))} aria-label="Serviciu în plus" style={{ flex: 1 }}>
                {services
                  .filter((s) => s.active && doesIt(s.id) && s.id !== serviceId && (s.id === id || !extraIds.includes(s.id)))
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      + {s.name} · {barber?.durations?.[s.id] ?? s.durationMin} min · {lei(barber?.prices?.[s.id] ?? s.price)}
                    </option>
                  ))}
              </select>
              <button type="button" className="ghost sm" aria-label="Scoate serviciul" onClick={() => setExtraIds((x) => x.filter((_, j) => j !== i))}>
                ✕
              </button>
            </div>
          ))}
          {extraIds.length < 3 && services.some((s) => s.active && doesIt(s.id) && s.id !== serviceId && !extraIds.includes(s.id)) ? (
            <button
              type="button"
              className="ghost sm"
              style={{ marginTop: 6 }}
              onClick={() => {
                const next = services.find((s) => s.active && doesIt(s.id) && s.id !== serviceId && !extraIds.includes(s.id));
                if (next) setExtraIds((x) => [...x, next.id]);
              }}
            >
              + Adaugă serviciu
            </button>
          ) : null}
          {(addons.data ?? []).some((a) => a.active) ? (
            <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
              <span className="muted small">Extra fără timp:</span>
              {(addons.data ?? [])
                .filter((a) => a.active)
                .map((a) => {
                  const on = addonIds.includes(a.id);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      className={on ? 'sm' : 'ghost sm'}
                      aria-pressed={on}
                      onClick={() => setAddonIds((x) => (on ? x.filter((y) => y !== a.id) : x.length < 5 ? [...x, a.id] : x))}
                    >
                      {on ? '✓ ' : '+ '}
                      {a.name} · {lei(barber?.prices?.[a.id] ?? a.price)}
                    </button>
                  );
                })}
            </div>
          ) : null}
          {extraIds.length || addonIds.length ? (
            <div className="muted small" style={{ marginTop: 4 }}>
              Total: {totalMin} min · {lei(totalLei)}
            </div>
          ) : null}
        </Field>
        <div className="grid two">
          <Field label="Frizer">
            <select value={barberId} onChange={(e) => setBarberId(e.target.value)} disabled={!me.permissions.bookings_all && !!me.barberId}>
              {barbers.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Ziua">
            <input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
          </Field>
        </div>
        {!force ? (
          <div>
            <div className="muted small" style={{ marginBottom: 6 }}>
              Ore libere
            </div>
            {slots === null ? (
              <span className="muted small">Se încarcă…</span>
            ) : slots.length === 0 ? (
              <span className="muted small">Nicio oră liberă în ziua asta.</span>
            ) : (
              <>
                {slots.some((s) => s.membersOnly) ? <div className="muted small" style={{ marginBottom: 6 }}>★ = oră doar pentru membri TAF Club</div> : null}
                <div className="slots">
                  {slots.map((s) => (
                    <button
                      key={s.start}
                      type="button"
                      className={`${s.start === start ? 'on' : ''}${s.membersOnly ? ' members' : ''}`}
                      onClick={() => setStart(s.start)}
                      title={s.membersOnly ? 'Oră doar pentru membri TAF Club (din panou o poți da oricui)' : undefined}
                    >
                      {time(s.start)}
                      {s.membersOnly ? ' ★' : ''}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : (
          <Field label="Ora (poate fi și în afara programului sau peste altă programare)">
            <input type="time" step={300} value={forceTime} onChange={(e) => setForceTime(e.target.value)} style={{ width: 140 }} />
          </Field>
        )}
        <label className="check small">
          <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> Altă oră decât cele libere
        </label>
        {walkIn ? null : (
          <label className="check small">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Trimite SMS de confirmare clientului
          </label>
        )}
        {error ? <div className="err">{error}</div> : null}
        <div className="row">
          <button disabled={!ok || busy} onClick={submit}>
            Salvează programarea
          </button>
          <button className="ghost" onClick={onClose}>
            Renunță
          </button>
        </div>
        {dayOf(new Date()) > day ? <div className="muted small">Atenție: ziua aleasă e în trecut.</div> : null}
      </div>
    </Modal>
  );
}

const plus = (t: string, min: number) => {
  const [h, m] = t.split(':').map(Number);
  const v = Math.min(h * 60 + m + min, 24 * 60);
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
};

/** Meniul de la click pe o oră liberă din calendar, ca în Barberly. */
function SlotMenu({
  menu,
  canBook,
  canBlock,
  barberName,
  onClose,
  onBook,
  onWalkIn,
  onBlock,
}: {
  menu: { x: number; y: number; time: string; day: string };
  canBook: boolean;
  canBlock: boolean;
  barberName?: string;
  onClose: () => void;
  onBook: () => void;
  onWalkIn: () => void;
  onBlock: (kind: BlockKind, label: string, len: number) => void;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const W = 300;
  const H = 440;
  const left = Math.max(8, Math.min(menu.x + 6, window.innerWidth - W - 8));
  const top = Math.max(8, Math.min(menu.y + 6, window.innerHeight - H - 8));
  const item = (icon: string, title: string, sub: string, go: () => void) => (
    <button type="button" className="slot-menu-item" onClick={go}>
      <Icon name={icon} size={18} />
      <span>
        <b>{title}</b>
        <span className="muted small">{sub}</span>
      </span>
    </button>
  );
  return (
    <div className="slot-menu-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="slot-menu" style={{ left, top, width: W }} role="menu">
        <div className="slot-menu-head">
          <b>
            {menu.time} – {plus(menu.time, 15)}
          </b>
          <span className="muted small">
            {barberName ? `${barberName} · ` : ''}
            {date(menu.day + 'T12:00:00Z')}
          </span>
        </div>
        {canBook ? item('plus', 'Programare nouă', 'Deschide formularul de programare', onBook) : null}
        {canBook ? item('person', 'Client fără programare (walk-in)', 'Intrat de pe stradă: fără cont, fără mesaje', onWalkIn) : null}
        {canBlock ? (
          <>
            {item('ban', 'Blochează intervalul', 'Marchează ora ca ocupată, nu se mai poate programa', () => onBlock('other', 'Ocupat', 30))}
            {item('clock', 'Adaugă eveniment în calendar…', 'Întâlnire, curs, treabă personală', () => onBlock('other', '', 60))}
            {item('coffee', 'Pauză de masă', 'Blochează ca pauză de masă', () => onBlock('lunch', '', 30))}
            {item('lock', 'Timp liber (nelucrat)', 'Scoate orele din program în ziua asta', () => onBlock('off', '', 60))}
          </>
        ) : null}
      </div>
    </div>
  );
}

/** Blocare / eveniment pe o zi: tip, nume, de la – până la. Se salvează ca bloc în program (apare și în aplicație). */
function BlockModal({
  init,
  barbers,
  canAll,
  onClose,
  onDone,
}: {
  init: { barberId: string | null; day: string; start: string; kind: BlockKind; label: string; len: number };
  barbers: Barber[];
  canAll: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [kind, setKind] = useState<BlockKind>(init.kind);
  const [label, setLabel] = useState(init.label);
  const [barberId, setBarberId] = useState(init.barberId ?? '');
  const [start, setStart] = useState(init.start);
  const [end, setEnd] = useState(plus(init.start, init.len));
  const [warn, setWarn] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const kinds = BLOCK_KINDS.filter((k) => k.kind !== 'members');
  const title = init.kind === 'lunch' ? 'Pauză de masă' : init.kind === 'off' ? 'Timp liber' : init.label ? 'Blochează intervalul' : 'Eveniment în calendar';
  const ok = start < end && (kind !== 'other' || label.trim()) && (barberId || canAll);
  const save = () =>
    run(async () => {
      const r = await api<{ conflicts: number }>('POST', '/admin/blocks', { barberId: barberId || null, kind, label: label.trim(), repeat: false, day: init.day, start, end });
      if (r.conflicts) {
        setWarn(
          `Salvat. Atenție: ${r.conflicts === 1 ? 'o programare deja făcută se suprapune' : `${r.conflicts} programări deja făcute se suprapun`} cu intervalul. Programările nu au fost anulate.`,
        );
        setTimeout(onDone, 2500);
      } else onDone();
    });
  return (
    <Modal title={title} onClose={onClose}>
      <p className="muted small" style={{ marginTop: 0 }}>
        {longDate(init.day + 'T12:00:00Z')}. Orele dispar din programările online (aplicație și site).
      </p>
      <div className="grid two">
        <Field label="Tip">
          <select value={kind} onChange={(e) => setKind(e.target.value as BlockKind)}>
            {kinds.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.kind === 'other' ? 'Ocupat / eveniment (cu nume)' : k.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Frizer">
          <select value={barberId} onChange={(e) => setBarberId(e.target.value)} disabled={!canAll && !!init.barberId}>
            {canAll ? <option value="">Toți frizerii</option> : null}
            {barbers.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {kind === 'other' ? (
        <Field label="Nume (se vede în calendar)">
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} placeholder="Ex.: Ocupat, Întâlnire, Dominic" autoFocus />
        </Field>
      ) : null}
      <div className="grid two">
        <Field label="De la">
          <input type="time" step={300} value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field label="Până la">
          <input type="time" step={300} value={end} onChange={(e) => setEnd(e.target.value)} />
        </Field>
      </div>
      {error ? <div className="err">{error}</div> : null}
      {warn ? <p className="small" style={{ color: 'var(--accent-text)' }}>{warn}</p> : null}
      <div className="row" style={{ gap: 8, marginTop: 8 }}>
        <button disabled={!ok || busy || !!warn} onClick={save}>
          Salvează
        </button>
        <button className="ghost" onClick={onClose}>
          Renunță
        </button>
      </div>
    </Modal>
  );
}

/**
 * Click pe un bloc din calendar: ce e și ștergerea. La un bloc care se repetă alegi „doar ziua aceasta” sau
 * „toate săptămânile”; la un bloc pentru toți frizerii alegi și la cine (toți sau doar un frizer).
 */
function BlockInfo({
  o,
  barberName,
  team,
  canDelete,
  onClose,
  onDone,
}: {
  o: BlockOccurrence & { col?: string };
  barberName: string;
  team: Barber[];
  canDelete: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const { busy, error, run } = useAction();
  const [onlyDay, setOnlyDay] = useState(o.repeat);
  // La un bloc pentru toți, implicit frizerul din coloana pe care ai apăsat (în vizualizarea pe zi).
  const [who, setWho] = useState<string>(!o.barberId && o.col && team.length > 1 ? o.col : '');
  const whoName = who ? team.find((b) => b.id === who)?.name ?? '' : '';
  const dayText = longDate(o.start);
  const del = () =>
    run(async () => {
      if (!onlyDay && !who && o.repeat && !window.confirm('Blocul se repetă în fiecare săptămână. Îl ștergi din toate săptămânile, la toți?')) return;
      if (!onlyDay && !who) await api('DELETE', `/admin/blocks/${o.blockId}`);
      else await api('POST', `/admin/blocks/${o.blockId}/remove`, { day: onlyDay ? o.day : null, barberId: who || null });
      onDone();
    });
  const what = `${onlyDay || !o.repeat ? `doar pe ${dayText}` : 'din toate săptămânile'}${o.barberId ? '' : who ? `, doar la ${whoName}` : ', la toți frizerii'}`;
  return (
    <Modal title={o.kind === 'lunch' ? 'Pauză de masă' : o.label} onClose={onClose}>
      <p style={{ marginTop: 0 }}>
        {time(o.start)} – {time(o.end)}, {dayText}
        <br />
        <span className="muted small">
          {barberName}
          {o.repeat ? ' · se repetă în fiecare săptămână' : ''}
        </span>
      </p>
      {canDelete && o.repeat ? (
        <div style={{ marginBottom: 10 }}>
          <div className="muted small" style={{ marginBottom: 6 }}>
            Ce ștergi
          </div>
          <div className="tabs" style={{ marginBottom: 0 }}>
            <button type="button" className={onlyDay ? 'on' : ''} onClick={() => setOnlyDay(true)}>
              Doar ziua aceasta
            </button>
            <button type="button" className={!onlyDay ? 'on' : ''} onClick={() => setOnlyDay(false)}>
              Toate săptămânile
            </button>
          </div>
        </div>
      ) : null}
      {canDelete && !o.barberId && team.length > 1 ? (
        <div style={{ marginBottom: 10 }}>
          <div className="muted small" style={{ marginBottom: 6 }}>
            La cine
          </div>
          <div className="tabs" style={{ marginBottom: 0, flexWrap: 'wrap' }}>
            <button type="button" className={!who ? 'on' : ''} onClick={() => setWho('')}>
              Toți frizerii
            </button>
            {team.map((b) => (
              <button key={b.id} type="button" className={who === b.id ? 'on' : ''} onClick={() => setWho(b.id)}>
                Doar {b.name}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {error ? <div className="err">{error}</div> : null}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {canDelete ? (
          <button className="danger" disabled={busy} onClick={del}>
            Șterge {what}
          </button>
        ) : null}
        <button className="ghost" onClick={onClose}>
          Închide
        </button>
      </div>
    </Modal>
  );
}
