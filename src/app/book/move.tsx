import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { api } from '@/api';
import { Button, Empty, Screen, styles as ui } from '@/components/ui';
import type { Slot } from '@/data/types';
import { useT } from '@/i18n';
import { errorMessage } from '@/lib/errors';
import { addDays, dayKey, dayOfMonth, formatDate, formatTime, hourOf, shortDay, shortMonth, startOfDay, weekdayOf } from '@/lib/dates';
import { useApp } from '@/state/AppState';
import { colors, radius, space } from '@/theme';

// Zilele arătate: de azi până la ultima zi în care se poate programa (din setările salonului), cel mult 60.
const daysAhead = (n: number | undefined) => Math.min(60, Math.max(1, (n ?? 30) + 1));

/**
 * „Mută programarea”: clientul alege altă zi sau altă oră, la același frizer și pentru același serviciu
 * (cu serviciile adăugate). Ora de acum a programării contează ca liberă. Serverul verifică din nou totul.
 */
export default function MoveBooking() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { bookings, token, business, serviceById, barberById, addBooking } = useApp();
  const { t } = useT();
  const booking = bookings.find((b) => b.id === id);
  const service = serviceById(booking?.serviceId ?? null);
  // Pachetul de sezon: doar zilele voucherului.
  const win = service?.packageWindow;
  const days = useMemo(() => {
    if (win) {
      const from = new Date(`${win.from}T12:00:00`);
      const first = from.getTime() > Date.now() ? from : new Date();
      const until = win.until ? new Date(`${win.until}T12:00:00`) : addDays(from, 59);
      const n = Math.min(60, Math.max(1, Math.round((until.getTime() - startOfDay(first).getTime()) / 86_400_000) + 1));
      return Array.from({ length: n }, (_, i) => addDays(startOfDay(first), i));
    }
    return Array.from({ length: daysAhead(business?.maxDaysAhead) }, (_, i) => addDays(startOfDay(new Date()), i));
  }, [business?.maxDaysAhead, win?.from, win?.until]);
  const [day, setDay] = useState(() => {
    const cur = booking ? dayKey(new Date(booking.start)) : '';
    return days.some((d) => dayKey(d) === cur) ? cur : dayKey(days[0]);
  });
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [selected, setSelected] = useState<Slot | null>(null);
  const [busy, setBusy] = useState(false);
  // Serviciile adăugate cu timp (cele „fără timp”, ex. Spălat, nu schimbă orele libere).
  const extraKey = (booking?.extras ?? []).filter((e) => !e.addon).map((e) => e.serviceId).join(',');

  useEffect(() => {
    if (!booking || !token) return;
    setSlots(null);
    setSelected(null);
    api
      .getAvailability({ serviceId: booking.serviceId, barberId: booking.barberId, day, token, exclude: booking.id, extraServiceIds: extraKey ? extraKey.split(',') : [] })
      .then(
        (list) => setSlots(list.filter((s) => s.barberId === booking.barberId)),
        () => setSlots([]),
      );
  }, [booking?.id, booking?.serviceId, booking?.barberId, day, token, extraKey]);

  if (!booking || !token) return <Redirect href="/(tabs)/bookings" />;

  const barber = barberById(booking.barberId);
  const names = [service?.name ?? booking.serviceName, ...(booking.extras ?? []).map((e) => serviceById(e.serviceId)?.name ?? e.name)].filter(Boolean).join(' + ');
  const curStart = new Date(booking.start);
  const when = (d: Date) => `${formatDate(d)}, ${formatTime(d)}`;

  const notify = (msg: string) => (Platform.OS === 'web' ? window.alert(msg) : Alert.alert(t('move.title'), msg));
  const go = async (slot: Slot) => {
    setBusy(true);
    try {
      const updated = await api.moveBooking(token, booking.id, slot.start);
      addBooking(updated);
      notify(t('move.done', { when: when(new Date(updated.start)) }));
      router.back();
    } catch (e) {
      notify(errorMessage(e));
      setSlots(null);
      api
        .getAvailability({ serviceId: booking.serviceId, barberId: booking.barberId, day, token, exclude: booking.id, extraServiceIds: extraKey ? extraKey.split(',') : [] })
        .then((list) => setSlots(list.filter((s) => s.barberId === booking.barberId)), () => setSlots([]));
      setSelected(null);
    } finally {
      setBusy(false);
    }
  };
  const confirm = () => {
    if (!selected) return;
    const msg = t('move.ask', { when: when(new Date(selected.start)) });
    if (Platform.OS === 'web') {
      if (window.confirm(msg)) go(selected);
      return;
    }
    Alert.alert(t('move.title'), msg, [
      { text: t('common.no'), style: 'cancel' },
      { text: t('move.yes'), onPress: () => go(selected) },
    ]);
  };

  const groups = groupByPart(slots ?? []);

  return (
    <Screen edges={['bottom']} scroll={false}>
      <Text style={[ui.text, { fontWeight: '700' }]}>{[names, barber?.name ?? booking.barberName].filter(Boolean).join(' · ')}</Text>
      <Text style={[ui.muted, { marginBottom: 2 }]}>{t('move.now', { when: when(curStart) })}</Text>
      <Text style={[ui.muted, { fontSize: 13, marginBottom: space.sm }]}>{t('move.hint')}</Text>

      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm, paddingVertical: space.xs }}>
          {days.map((d) => {
            const key = dayKey(d);
            const closed = !business?.hours[weekdayOf(d)] && !business?.openDays?.includes(key);
            const active = key === day;
            return (
              <Pressable key={key} disabled={closed} onPress={() => setDay(key)} style={[s.day, active && s.dayActive, closed && { opacity: 0.35 }]}>
                <Text style={[s.dayName, active && { color: colors.onGold }]}>{shortDay(d)}</Text>
                <Text style={[s.dayNum, active && { color: colors.onGold }]}>{dayOfMonth(d)}</Text>
                <Text style={[s.dayName, active && { color: colors.onGold }]}>{shortMonth(d)}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: space.md, gap: space.md }}>
        {slots === null ? (
          <ActivityIndicator color={colors.gold} style={{ marginTop: space.xl }} />
        ) : slots.length === 0 ? (
          <Empty icon="calendar-clear-outline" text={t('book.noSlots')} />
        ) : (
          groups.map(([label, list]) => (
            <View key={label} style={{ gap: space.sm }}>
              <Text style={ui.section}>{t(label)}</Text>
              <View style={s.grid}>
                {list.map((slot) => {
                  const same = Date.parse(slot.start) === curStart.getTime();
                  const active = selected?.start === slot.start;
                  return (
                    <Pressable
                      key={slot.start}
                      disabled={same}
                      onPress={() => setSelected(slot)}
                      style={[s.slot, active && s.slotActive, same && { opacity: 0.4 }]}
                      accessibilityLabel={same ? `${formatTime(new Date(slot.start))}, ${t('move.same')}` : undefined}
                    >
                      <Text style={[s.slotText, active && { color: colors.onGold }]}>{formatTime(new Date(slot.start))}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ))
        )}
      </ScrollView>

      <Button
        title={selected ? t('move.confirmAt', { time: formatTime(new Date(selected.start)) }) : t('book.pickTime')}
        disabled={!selected}
        loading={busy}
        onPress={confirm}
      />
    </Screen>
  );
}

type PartKey = 'wait.morning' | 'wait.afternoon' | 'wait.evening';
function groupByPart(slots: Slot[]): Array<[PartKey, Slot[]]> {
  const parts: Record<PartKey, Slot[]> = { 'wait.morning': [], 'wait.afternoon': [], 'wait.evening': [] };
  for (const sl of slots) {
    const h = hourOf(new Date(sl.start));
    parts[h < 12 ? 'wait.morning' : h < 17 ? 'wait.afternoon' : 'wait.evening'].push(sl);
  }
  return (Object.entries(parts) as Array<[PartKey, Slot[]]>).filter(([, l]) => l.length > 0);
}

const s = StyleSheet.create({
  day: { width: 60, paddingVertical: space.sm, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, alignItems: 'center', gap: 2 },
  dayActive: { backgroundColor: colors.gold, borderColor: colors.gold },
  dayName: { color: colors.muted, fontSize: 12 },
  dayNum: { color: colors.text, fontSize: 20, fontWeight: '700' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  slot: { width: '22.5%', paddingVertical: 12, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, alignItems: 'center' },
  slotActive: { backgroundColor: colors.gold, borderColor: colors.gold },
  slotText: { color: colors.text, fontSize: 15, fontWeight: '600' },
});
