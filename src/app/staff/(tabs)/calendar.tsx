import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Animated, AppState, Linking, Pressable, ScrollView, StyleSheet, Text, View, type GestureResponderEvent, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { blockLabel, panelUrl, staffApi, type StaffBarber, type StaffBooking, type StaffTimeOff } from '@/api/staff';
import { BOOKING_STATUS, BookingSheet } from '@/components/BookingSheet';
import { BirthdayGlow, Candle } from '@/components/Birthday';
import { BlockForm, BlockInfo, MoveAsk, SlotMenu, type BlockChoice, type BlockHit, type MoveTarget, type SlotAsk } from '@/components/CalendarSheets';
import { styles as ui } from '@/components/ui';
import { addDays, dayKey, dayOfMonth, fromDayKey, formatDate, pad, salonMidnight, shortDay, startOfDay, weekdayOf } from '@/lib/dates';
import { useT } from '@/i18n';
import { errorMessage } from '@/lib/errors';
import { useApp } from '@/state/AppState';
import { useStaff } from '@/state/Staff';
import { colors, radius, space } from '@/theme';

// Calendarul zilei, ca în Barberly: un rând pe slot (pasul din Setări), programările ca blocuri
// cât durează, orele închise și concediile hașurate. Atingi un slot liber: programare nouă sau îl marchezi ocupat
// (pauză, liber, eveniment). Ții apăsat pe o programare și o tragi ca s-o muți (altă oră sau alt frizer), ca în panou.
const ROW = 34;
// Liniile și orele se văd pe orice fundal ales în panou: le facem din culoarea textului, transparentă.
// Zona calendarului e puțin mai deschisă decât fundalul, ca programările (carduri închise) să iasă în evidență.
// Linie groasă la fiecare oră fixă, subțire la pas; ora fixă mare și albă, restul puțin mai mici.
const ink = (a: number) => `${colors.text.slice(0, 7)}${Math.round(a * 255).toString(16).padStart(2, '0')}`;
const LINE_HOUR = ink(0.55);
const LINE_STEP = ink(0.22);
const GRID_BG = ink(0.09);
// Culoarea frizerului (aleasă în panou → Frizeri), ca în Barberly. Fără culoare aleasă, aceeași paletă ca în panou.
const BARBER_PALETTE = ['#F28C28', '#E5484D', '#3E7BFA', '#30A46C', '#8E4EC6', '#12A594', '#D6409F', '#AD7F58'];
const HEX6 = /^#[0-9A-Fa-f]{6}$/;
const barberColor = (list: StaffBarber[], id: string) => {
  const i = list.findIndex((b) => b.id === id);
  const c = i >= 0 ? list[i].color : null;
  return c && HEX6.test(c) ? c : BARBER_PALETTE[Math.max(i, 0) % BARBER_PALETTE.length];
};
// Amestecă culoarea frizerului peste fundalul cardului: nuanță vizibilă, dar textul rămâne lizibil.
const mix = (a: string, b: string, k: number) => {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(HEX6.test(b.slice(0, 7)) ? b.slice(0, 7) : '#0F0F10')];
  return `#${x.map((v, i) => Math.round(v * k + y[i] * (1 - k)).toString(16).padStart(2, '0')).join('')}`;
};
const hm = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
type Range = { start: number; end: number };

export default function StaffCalendar() {
  const params = useLocalSearchParams<{ day?: string; open?: string }>();
  const { staff, staffToken } = useStaff();
  const { t } = useT();
  const { business } = useApp();
  const step = (business as { slotStepMin?: number } | null)?.slotStepMin || 15;
  // Ceasul calendarului: linia roșie „acum” se mută exact la fiecare minut nou și imediat ce revii în aplicație.
  const [now, setNow] = useState(() => new Date());
  const today = dayKey(now);
  const [day, setDay] = useState(params.day ?? today);
  const [barbers, setBarbers] = useState<StaffBarber[]>([]);
  const canAll = !!staff && (staff.permissions.bookings_all || !staff.barberId);
  const [sel, setSel] = useState<string>(staff?.barberId ?? 'all');
  const [bookings, setBookings] = useState<StaffBooking[] | null>(null);
  const [timeOff, setTimeOff] = useState<StaffTimeOff[]>([]);
  const [open, setOpen] = useState<StaffBooking | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Câți clienți așteaptă un loc liber în ziua afișată (ca în calendarul din panou).
  const [waiting, setWaiting] = useState(0);
  // Blocurile zilei (pauze, „Ocupat”, evenimente): se pot atinge ca să le ștergi.
  const [blocks, setBlocks] = useState<BlockHit[]>([]);
  const [slotAsk, setSlotAsk] = useState<SlotAsk | null>(null);
  const [blockAsk, setBlockAsk] = useState<{ ask: SlotAsk; choice: BlockChoice } | null>(null);
  const [blockOpen, setBlockOpen] = useState<BlockHit | null>(null);
  const [moveAsk, setMoveAsk] = useState<MoveTarget | null>(null);
  // Programarea trasă acum: ora și frizerul unde ar ajunge (calendarul nu se mai derulează cât tragi).
  const [drag, setDrag] = useState<{ id: string; min: number; barberId: string } | null>(null);
  const [colW, setColW] = useState(0);
  const days = useMemo(() => Array.from({ length: 60 }, (_, i) => addDays(startOfDay(new Date()), i - 14)), []);
  const strip = useRef<ScrollView>(null);

  useEffect(() => {
    if (params.day) setDay(params.day);
  }, [params.day]);

  // Atingerea unei notificări (programare nouă, mesajul clientului, mutare): se deschide chiar programarea,
  // iar dacă e la alt frizer decât cel afișat, calendarul trece pe „Toți”.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!params.open || opened.current === params.open || !bookings) return;
    const b = bookings.find((x) => x.id === params.open);
    if (!b) return;
    opened.current = params.open;
    if (canAll && sel !== 'all' && sel !== b.barberId) setSel('all');
    setOpen(b);
  }, [params.open, bookings]);

  // Ziua aleasă rămâne la vedere în bandă.
  useEffect(() => {
    const i = days.findIndex((d) => dayKey(d) === day);
    if (i >= 0) strip.current?.scrollTo({ x: Math.max(0, i * 52 - 140), animated: true });
  }, [day, days]);

  useEffect(() => {
    if (staffToken) staffApi.barbers(staffToken).then((b) => setBarbers(b.filter((x) => x.active)), () => undefined);
  }, [staffToken]);

  // quiet = reîmprospătarea automată: fără să golim calendarul dacă internetul cade o clipă.
  const load = useCallback(async (quiet = false) => {
    if (!staffToken) return;
    // Ziua de la miezul nopții la miezul nopții, ora salonului.
    const from = salonMidnight(day);
    if (!quiet) setError(null);
    try {
      const [b, t] = await Promise.all([
        staffApi.bookings(staffToken, from.toISOString(), salonMidnight(dayKey(addDays(fromDayKey(day), 1))).toISOString()),
        staffApi.listTimeOff(staffToken, from.toISOString()),
      ]);
      // Pauzele și celelalte blocuri care scot ore din program se hașurează ca timpul liber (cele „doar membri” rămân de lucru).
      const blocks = await staffApi.blockOccurrences(staffToken, day, day).catch(() => []);
      setBookings(b);
      setBlocks(blocks);
      setError(null);
      staffApi.waitlist(staffToken, day, day).then((w) => setWaiting(w.filter((x) => x.active).length), () => setWaiting(0));
      setTimeOff([...t, ...blocks.filter((o) => o.kind !== 'members').map((o) => ({ id: 0, barberId: o.barberId, start: o.start, end: o.end, reason: blockLabel(o) }))]);
    } catch (e) {
      if (quiet) return;
      setError(errorMessage(e));
      setBookings([]);
    }
  }, [staffToken, day]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  // Calendarul e „live” cât timp e pe ecran: programările se verifică la fiecare 15 secunde, ceasul la fiecare minut,
  // iar când revii în aplicație (din fundal sau după ce telefonul a stat blocat) se actualizează imediat amândouă.
  const loadRef = useRef(load);
  loadRef.current = load;
  useFocusEffect(
    useCallback(() => {
      let clock: ReturnType<typeof setTimeout> | undefined;
      const tick = () => {
        if (clock) clearTimeout(clock);
        const d = new Date();
        setNow(d);
        clock = setTimeout(tick, 60_000 - (d.getTime() % 60_000) + 50);
      };
      tick();
      const poll = setInterval(() => AppState.currentState === 'active' && loadRef.current(true), 15_000);
      const sub = AppState.addEventListener('change', (st) => {
        if (st !== 'active') return;
        tick();
        loadRef.current(true);
      });
      return () => {
        if (clock) clearTimeout(clock);
        clearInterval(poll);
        sub.remove();
      };
    }, []),
  );

  if (!staff || !staffToken) return null;
  const p = staff.permissions;
  const dayStart = salonMidnight(day);
  const weekday = weekdayOf(fromDayKey(day));
  const toMin = (iso: string) => Math.round((new Date(iso).getTime() - dayStart.getTime()) / 60000);

  const shown = barbers.filter((b) => (canAll ? sel === 'all' || b.id === sel : b.id === staff.barberId));
  const active = (bookings ?? []).filter((b) => b.status !== 'cancelled');

  // Intervalul afișat: de la prima la ultima oră de lucru a zilei (sau programare), rotunjit la oră.
  const work = shown.flatMap((b) => b.hours.filter((h) => h.weekday === weekday));
  const bks = active.filter((b) => shown.some((x) => x.id === b.barberId));
  const starts = [...work.map((h) => h.start), ...bks.map((b) => toMin(b.start))];
  const ends = [...work.map((h) => h.end), ...bks.map((b) => toMin(b.end))];
  const gStart = starts.length ? Math.floor(Math.min(...starts) / 60) * 60 : 9 * 60;
  const gEnd = ends.length ? Math.ceil(Math.max(...ends) / 60) * 60 : 20 * 60;
  const rows = Array.from({ length: Math.max(1, (gEnd - gStart) / step) }, (_, i) => gStart + i * step);
  const y = (m: number) => ((m - gStart) / step) * ROW;

  const blockedFor = (b: StaffBarber): Range[] => {
    const open = b.hours.filter((h) => h.weekday === weekday).sort((x, z) => x.start - z.start);
    const out: Range[] = [];
    let cur = gStart;
    for (const h of open) {
      if (h.start > cur) out.push({ start: cur, end: Math.min(h.start, gEnd) });
      cur = Math.max(cur, h.end);
    }
    if (cur < gEnd) out.push({ start: cur, end: gEnd });
    for (const t of timeOff.filter((t) => !t.barberId || t.barberId === b.id)) {
      const s = Math.max(gStart, toMin(t.start));
      const e = Math.min(gEnd, toMin(t.end));
      if (e > s) out.push({ start: s, end: e });
    }
    return out;
  };

  // Blocarea orelor: dreptul „concedii”; frizerul doar în coloana lui (ca în panou).
  const canBlock = (barberId: string) => !!p.timeoff && (staff.owner || !staff.barberId || barberId === staff.barberId);
  // Mutarea prin tragere: dreptul de a modifica programări, doar cele încă nefăcute.
  const canMove = (x: StaffBooking) => !!p.bookings_manage && (x.status === 'confirmed' || x.status === 'requested');
  // Unde ajunge programarea trasă: ora rotunjită la pasul calendarului, frizerul după coloana de sub deget.
  const dropTarget = (x: StaffBooking, s0: number, dx: number, dy: number) => {
    const len = toMin(x.end) - s0;
    const min = Math.max(0, Math.min(24 * 60 - len, s0 + Math.round(dy / ROW) * step));
    const from = shown.findIndex((z) => z.id === x.barberId);
    const shift = colW > 0 && from >= 0 ? Math.round(dx / colW) : 0;
    const to = shown[Math.max(0, Math.min(shown.length - 1, from + shift))];
    return { min, barberId: canAll && to ? to.id : x.barberId };
  };

  const nowMin = day === today ? Math.floor((now.getTime() - dayStart.getTime()) / 60000) : -1;
  const ownName = barbers.find((b) => b.id === staff.barberId)?.name ?? staff.name;

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={s.header}>
        <Text style={s.headerSide} numberOfLines={1}>
          {canAll ? (sel === 'all' ? t('cal.team') : barbers.find((b) => b.id === sel)?.name) : ownName}
        </Text>
        <Text style={s.headerTitle}>{formatDate(fromDayKey(day))}</Text>
        <Pressable onPress={() => setDay(today)} hitSlop={8} style={[s.headerSide, { alignItems: 'flex-end' }]} accessibilityLabel={t('sh.today')}>
          <Text style={{ color: day === today ? colors.muted : colors.gold, fontWeight: '700' }}>{t('sh.today')}</Text>
        </Pressable>
      </View>

      <ScrollView
        ref={strip}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: space.sm }}
        contentOffset={{ x: 12 * 52, y: 0 }}
        style={{ flexGrow: 0, flexShrink: 0, height: 76, borderBottomWidth: 1, borderBottomColor: colors.border }}
      >
        {days.map((d) => {
          const key = dayKey(d);
          const on = key === day;
          return (
            <Pressable key={key} onPress={() => setDay(key)} style={[s.day, on && s.dayOn]} accessibilityLabel={t('cal.dayN', { n: dayOfMonth(d) })}>
              <Text style={[s.dayName, on && { color: colors.onGold }]}>{shortDay(d)}</Text>
              <Text style={[s.dayNum, on && { color: colors.onGold }]}>{pad(dayOfMonth(d))}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {canAll && barbers.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0, height: 54 }} contentContainerStyle={{ gap: space.xs, padding: space.sm, alignItems: 'center' }}>
          {['all', ...barbers.map((b) => b.id)].map((id) => (
            <Pressable key={id} onPress={() => setSel(id)} style={[s.chip, sel === id && s.chipOn, { flexDirection: 'row', alignItems: 'center', gap: 6 }]}>
              {id !== 'all' ? <View style={[s.dot, { backgroundColor: barberColor(barbers, id) }]} /> : null}
              <Text style={[s.chipText, sel === id && { color: colors.onGold }]}>{id === 'all' ? t('cal.all') : barbers.find((b) => b.id === id)?.name}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      {waiting ? (
        <Pressable onPress={() => panelUrl() && Linking.openURL(panelUrl('waitlist'))} style={{ paddingHorizontal: space.md, paddingVertical: space.xs }} accessibilityRole="link">
          <Text style={{ color: colors.gold, fontWeight: '600' }}>{t('cal.waitlist', { n: waiting })}</Text>
        </Pressable>
      ) : null}
      {error ? <Text style={{ color: colors.danger, padding: space.md }}>{error}</Text> : null}
      {bookings === null || !barbers.length ? (
        <ActivityIndicator color={colors.gold} style={{ marginTop: space.xl }} />
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: 40 }} scrollEnabled={!drag}>
          {shown.length > 1 ? (
            <View style={{ flexDirection: 'row', paddingLeft: 60 }}>
              {shown.map((b) => (
                <View key={b.id} style={s.colHeadBox}>
                  <View style={[s.dot, { backgroundColor: barberColor(barbers, b.id) }]} />
                  <Text style={s.colHead} numberOfLines={1}>
                    {b.name}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
          <View style={{ flexDirection: 'row' }}>
            <View style={{ width: 60 }}>
              {rows.map((m) => {
                const full = m % 60 === 0;
                // Ora de lângă linia de acum nu se mai scrie, ca să nu se suprapună cu eticheta roșie.
                const hide = nowMin >= 0 && Math.abs(m - nowMin) < Math.max(8, step * 0.8);
                return (
                  <View key={m} style={[s.timeCell, full && s.timeCellHour]}>
                    {hide ? null : <Text style={full ? s.timeHour : s.timeText}>{hm(m)}</Text>}
                  </View>
                );
              })}
              {nowMin > gStart && nowMin < gEnd ? (
                <View style={[s.nowPill, { top: y(nowMin) - 9 }]} pointerEvents="none">
                  <Text style={s.nowPillText}>{hm(nowMin)}</Text>
                </View>
              ) : null}
            </View>
            {shown.map((b) => (
              <View
                key={b.id}
                onLayout={(e) => setColW(e.nativeEvent.layout.width)}
                style={[s.col, { height: rows.length * ROW }, drag && bks.some((x) => x.id === drag.id && x.barberId === b.id) && { zIndex: 20, elevation: 20 }]}
              >
                {rows.map((m) => (
                  <Pressable
                    key={m}
                    accessibilityLabel={t('cal.slot', { time: hm(m), name: b.name })}
                    disabled={!p.bookings_create && !canBlock(b.id)}
                    onPress={() =>
                      canBlock(b.id)
                        ? setSlotAsk({ barberId: b.id, barberName: b.name, day, min: m })
                        : router.push({ pathname: '/staff/new', params: { day, time: hm(m), barberId: b.id } })
                    }
                    style={({ pressed }) => [s.slot, { top: y(m) }, m % 60 === 0 && s.slotHour, pressed && { backgroundColor: colors.cardAlt }]}
                  />
                ))}
                {blockedFor(b).map((r, i) => (
                  <Hatch key={i} top={y(r.start)} height={y(r.end) - y(r.start)} />
                ))}
                {blocks
                  .filter((o) => o.kind !== 'members' && (!o.barberId || o.barberId === b.id))
                  .map((o) => {
                    const s0 = Math.max(gStart, toMin(o.start));
                    const e0 = Math.min(gEnd, toMin(o.end));
                    if (e0 <= s0) return null;
                    return (
                      <Pressable
                        key={`${o.blockId}-${o.start}`}
                        onPress={() => setBlockOpen(o)}
                        accessibilityLabel={blockLabel(o)}
                        style={[s.blockHit, { top: y(s0), height: y(e0) - y(s0) }]}
                      >
                        <Text style={s.blockText} numberOfLines={1}>
                          {blockLabel(o)}
                        </Text>
                      </Pressable>
                    );
                  })}
                {bks
                  .filter((x) => x.barberId === b.id)
                  .map((x) => {
                    const s0 = toMin(x.start);
                    const e0 = toMin(x.end);
                    const st = BOOKING_STATUS[x.status];
                    const h = Math.max(ROW, y(e0) - y(s0)) - 3;
                    const bc = barberColor(barbers, x.barberId);
                    const moving = drag?.id === x.id;
                    return (
                      <DragBooking
                        key={x.id}
                        canDrag={canMove(x)}
                        onTap={() => setOpen(x)}
                        onStart={() => setDrag({ id: x.id, min: s0, barberId: x.barberId })}
                        onMove={(dx, dy) => {
                          const tgt = dropTarget(x, s0, dx, dy);
                          setDrag((d) => (d && (d.min !== tgt.min || d.barberId !== tgt.barberId) ? { ...d, ...tgt } : d));
                        }}
                        onDrop={(dx, dy) => {
                          setDrag(null);
                          const tgt = dropTarget(x, s0, dx, dy);
                          if (tgt.min === s0 && tgt.barberId === x.barberId) return;
                          setMoveAsk({
                            booking: x,
                            startIso: new Date(dayStart.getTime() + tgt.min * 60000).toISOString(),
                            min: tgt.min,
                            barberId: tgt.barberId,
                            barberName: barbers.find((z) => z.id === tgt.barberId)?.name ?? '',
                            fromName: barbers.find((z) => z.id === x.barberId)?.name ?? '',
                          });
                        }}
                        onCancel={() => setDrag(null)}
                        style={[
                          s.booking,
                          { top: y(s0) + 1.5, height: h, backgroundColor: mix(bc, colors.card, 0.34), borderColor: mix(bc, colors.card, 0.7), borderLeftColor: x.status === 'confirmed' ? bc : st.color },
                          moving && s.bookingLifted,
                        ]}
                        label={t('cal.booking', { name: x.clientName ?? '' })}
                      >
                        {moving && drag ? (
                          <View style={s.dragPill} pointerEvents="none">
                            <Text style={s.dragPillText}>
                              {hm(drag.min)}
                              {drag.barberId !== x.barberId ? ` · ${barbers.find((z) => z.id === drag.barberId)?.name ?? ''}` : ''}
                            </Text>
                          </View>
                        ) : null}
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                          {x.clientBirthday ? <Candle size={14} /> : null}
                          {x.onlinePaid && !x.onlineRefunded && x.status !== 'cancelled' ? (
                            <View style={s.paidPill}>
                              <Text style={s.paidPillText}>💳 {t('cal.paid')}</Text>
                            </View>
                          ) : null}
                          {x.lateMin && x.status === 'confirmed' ? <Text style={[s.bName, { color: colors.gold }]}>⏰+{x.lateMin}′</Text> : null}
                          {!x.lateMin && x.lateNote && x.status === 'confirmed' ? <Text style={s.bName}>💬</Text> : null}
                          <Text style={[s.bName, { flexShrink: 1 }]} numberOfLines={1}>
                            {x.clientName || x.clientPhone}
                          </Text>
                        </View>
                        {h > 40 ? (
                          <Text style={s.bLine} numberOfLines={1}>
                            {hm(s0)} – {hm(e0)}, {t('common.min', { n: e0 - s0 })}
                          </Text>
                        ) : null}
                        {h > 60 ? (
                          <Text style={s.bLine} numberOfLines={h > 90 ? 2 : 1}>
                            {[x.serviceName, ...(x.extras ?? []).map((e) => e.name)].join(" + ")}
                          </Text>
                        ) : null}
                        {x.status !== 'confirmed' ? <Text style={[s.bLine, { color: st.color, fontWeight: '700' }]}>{t(st.label)}</Text> : null}
                        {x.clientBirthday && x.status !== 'cancelled' ? <BirthdayGlow radius={6} /> : null}
                      </DragBooking>
                    );
                  })}
                {nowMin > gStart && nowMin < gEnd ? <View style={[s.now, { top: y(nowMin) }]} pointerEvents="none" /> : null}
              </View>
            ))}
          </View>
          {!work.length ? <Text style={[ui.muted, { textAlign: 'center', marginTop: space.md }]}>{t('cal.closed')}</Text> : null}
          {p.bookings_manage || p.timeoff ? <Text style={[ui.muted, { textAlign: 'center', marginTop: space.md, paddingHorizontal: space.lg, fontSize: 12 }]}>{t('cal.dragHint')}</Text> : null}
        </ScrollView>
      )}

      {slotAsk ? (
        <SlotMenu
          ask={slotAsk}
          step={step}
          canBook={!!p.bookings_create}
          canBlock={canBlock(slotAsk.barberId)}
          onClose={() => setSlotAsk(null)}
          onBook={() => {
            const a = slotAsk;
            setSlotAsk(null);
            router.push({ pathname: '/staff/new', params: { day: a.day, time: hm(a.min), barberId: a.barberId } });
          }}
          onBlock={(choice) => {
            const a = slotAsk;
            setSlotAsk(null);
            setBlockAsk({ ask: a, choice });
          }}
        />
      ) : null}
      {blockAsk ? (
        <BlockForm
          token={staffToken}
          ask={blockAsk.ask}
          choice={blockAsk.choice}
          step={step}
          barbers={barbers}
          canAll={canAll && (staff.owner || !staff.barberId)}
          onClose={() => setBlockAsk(null)}
          onDone={() => {
            setBlockAsk(null);
            load(true);
          }}
        />
      ) : null}
      {blockOpen ? (
        <BlockInfo
          token={staffToken}
          block={blockOpen}
          barberName={barbers.find((b) => b.id === blockOpen.barberId)?.name ?? ''}
          canDelete={!!p.timeoff && (staff.owner || !staff.barberId || blockOpen.barberId === staff.barberId)}
          onClose={() => setBlockOpen(null)}
          onDone={() => {
            setBlockOpen(null);
            load(true);
          }}
        />
      ) : null}
      {moveAsk ? (
        <MoveAsk
          token={staffToken}
          ask={moveAsk}
          onClose={() => setMoveAsk(null)}
          onDone={(u) => {
            setMoveAsk(null);
            setBookings((l) => (l ?? []).map((x) => (x.id === u.id ? u : x)));
            load(true);
          }}
        />
      ) : null}

      <BookingSheet
        booking={open}
        onClose={() => setOpen(null)}
        onChange={(u) => {
          // Fereastra arată programarea nouă; mutată în altă zi sau la alt frizer, calendarul se reîncarcă.
          setOpen((o) => (o && o.id === u.id ? u : o));
          setBookings((l) => (l ?? []).map((x) => (x.id === u.id ? u : x)));
          if (open && (u.start !== open.start || u.barberId !== open.barberId)) load();
        }}
      />
    </SafeAreaView>
  );
}

/**
 * Programarea din calendar: o atingi și se deschide; o ții apăsată (o clipă) și o tragi ca s-o muți.
 * Cât tragi, calendarul nu se derulează; la ridicarea degetului apare „Muți programarea?”.
 * Fără bibliotecă nouă (sistemul de atingeri din React Native), ca schimbarea să ajungă prin „Actualizare rapidă”.
 */
function DragBooking({
  canDrag,
  onTap,
  onStart,
  onMove,
  onDrop,
  onCancel,
  style,
  label,
  children,
}: {
  canDrag: boolean;
  onTap: () => void;
  onStart: () => void;
  onMove: (dx: number, dy: number) => void;
  onDrop: (dx: number, dy: number) => void;
  onCancel: () => void;
  style: StyleProp<ViewStyle>;
  label: string;
  children: ReactNode;
}) {
  const pos = useRef(new Animated.ValueXY()).current;
  const st = useRef({ x: 0, y: 0, dx: 0, dy: 0, dragging: false, moved: false, timer: undefined as ReturnType<typeof setTimeout> | undefined });
  const [pressed, setPressed] = useState(false);
  const stop = () => {
    if (st.current.timer) clearTimeout(st.current.timer);
    st.current.timer = undefined;
  };
  const reset = () => {
    stop();
    st.current.dragging = false;
    pos.setValue({ x: 0, y: 0 });
    setPressed(false);
  };
  useEffect(() => stop, []);
  return (
    <Animated.View
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      onAccessibilityTap={onTap}
      style={[style, pressed && { opacity: 0.85 }, { transform: pos.getTranslateTransform() }]}
      onStartShouldSetResponder={() => true}
      onResponderGrant={(e: GestureResponderEvent) => {
        const c = st.current;
        c.x = e.nativeEvent.pageX;
        c.y = e.nativeEvent.pageY;
        c.dx = 0;
        c.dy = 0;
        c.moved = false;
        c.dragging = false;
        setPressed(true);
        if (canDrag)
          c.timer = setTimeout(() => {
            c.timer = undefined;
            if (c.moved) return;
            c.dragging = true;
            onStart();
          }, 350);
      }}
      onResponderMove={(e: GestureResponderEvent) => {
        const c = st.current;
        c.dx = e.nativeEvent.pageX - c.x;
        c.dy = e.nativeEvent.pageY - c.y;
        if (!c.dragging) {
          if (Math.abs(c.dx) > 8 || Math.abs(c.dy) > 8) {
            c.moved = true;
            stop();
            setPressed(false);
          }
          return;
        }
        pos.setValue({ x: c.dx, y: c.dy });
        onMove(c.dx, c.dy);
      }}
      onResponderRelease={() => {
        const c = st.current;
        const { dragging, moved, dx, dy } = c;
        reset();
        if (dragging) onDrop(dx, dy);
        else if (!moved) onTap();
      }}
      // Cât tragi, derularea calendarului nu poate lua atingerea; altfel o lasă (derulezi peste o programare).
      onResponderTerminationRequest={() => !st.current.dragging}
      onResponderTerminate={() => {
        const was = st.current.dragging;
        reset();
        if (was) onCancel();
      }}
    >
      {children}
    </Animated.View>
  );
}

/** Interval închis: gri cu dungi, ca în Barberly. */
function Hatch({ top, height }: { top: number; height: number }) {
  if (height <= 0) return null;
  return (
    <View pointerEvents="none" style={[s.hatch, { top, height }]}>
      {Array.from({ length: 70 }, (_, i) => (
        <View key={i} style={[s.stripe, { left: i * 14 - height, height: height * 3 + 40, top: -height - 20 }]} />
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.md, paddingVertical: space.sm, gap: space.sm },
  headerSide: { flex: 1, color: colors.text, fontSize: 16, fontWeight: '600' },
  headerTitle: { color: colors.text, fontSize: 17, fontWeight: '800', textAlign: 'center', flex: 2 },
  day: { width: 48, marginHorizontal: 2, paddingVertical: 8, borderRadius: radius.md, alignItems: 'center', marginBottom: space.sm },
  dayOn: { backgroundColor: colors.gold },
  dayName: { color: colors.muted, fontSize: 12 },
  dayNum: { color: colors.text, fontSize: 19, fontWeight: '800', marginTop: 2 },
  chip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  chipOn: { backgroundColor: colors.gold, borderColor: colors.gold },
  chipText: { color: colors.text, fontWeight: '600' },
  colHeadBox: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 6 },
  colHead: { flexShrink: 1, color: colors.text, fontWeight: '700', textAlign: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  timeCell: { height: ROW, alignItems: 'center', paddingTop: 3, borderRightWidth: 1, borderRightColor: LINE_HOUR },
  timeCellHour: { borderTopWidth: 2, borderTopColor: LINE_HOUR, paddingTop: 1 },
  timeText: { color: ink(0.85), fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  timeHour: { color: colors.text, fontSize: 17, fontWeight: '800', fontVariant: ['tabular-nums'] },
  col: { flex: 1, position: 'relative', backgroundColor: GRID_BG, borderRightWidth: 1, borderRightColor: ink(0.3) },
  slot: { position: 'absolute', left: 0, right: 0, height: ROW, borderTopWidth: 1, borderTopColor: LINE_STEP },
  slotHour: { borderTopWidth: 2, borderTopColor: LINE_HOUR },
  hatch: { position: 'absolute', left: 3, right: 3, overflow: 'hidden', backgroundColor: colors.cardAlt, borderRadius: 4, opacity: 0.9 },
  stripe: { position: 'absolute', width: 4, backgroundColor: colors.border, transform: [{ rotate: '45deg' }] },
  booking: { position: 'absolute', left: 4, right: 4, backgroundColor: colors.card, borderRadius: 8, borderWidth: 1, borderColor: colors.border, borderLeftWidth: 5, paddingHorizontal: 8, paddingVertical: 4, overflow: 'hidden' },
  bookingLifted: { zIndex: 30, elevation: 12, borderColor: colors.gold, borderWidth: 2, shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 10, shadowOffset: { width: 0, height: 6 } },
  dragPill: { position: 'absolute', top: 2, right: 4, backgroundColor: colors.gold, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1, zIndex: 2 },
  dragPillText: { color: colors.onGold, fontWeight: '800', fontSize: 12, fontVariant: ['tabular-nums'] },
  blockHit: { position: 'absolute', left: 3, right: 3, borderRadius: 4, paddingHorizontal: 6, paddingTop: 3, overflow: 'hidden' },
  blockText: { color: colors.text, fontSize: 12, fontWeight: '700' },
  bName: { color: colors.text, fontWeight: '800', fontSize: 14 },
  paidPill: { backgroundColor: '#1f9d55', borderRadius: 999, paddingHorizontal: 5, paddingVertical: 0 },
  paidPillText: { color: '#fff', fontSize: 10, fontWeight: '800' },
  bLine: { color: ink(0.85), fontSize: 12, marginTop: 1 },
  now: { position: 'absolute', left: 0, right: 0, height: 2, backgroundColor: colors.danger },
  nowPill: { position: 'absolute', left: 3, right: 3, height: 18, borderRadius: 6, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center' },
  nowPillText: { color: '#FFFFFF', fontSize: 11.5, fontWeight: '800', fontVariant: ['tabular-nums'] },
});
