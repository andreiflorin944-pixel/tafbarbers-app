import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, AppState, Platform, Text, View } from 'react-native';
import { api } from '@/api';
import { Button, Card, Empty, Screen, Segmented, Title, styles } from '@/components/ui';
import { PayDueBanner, usePayBooking } from '@/components/PayDue';
import { canMessage, LateSheet } from '@/components/LateSheet';
import { addableServices, ExtraSheet } from '@/components/ExtraSheet';
import type { Booking, WaitlistEntry } from '@/data/types';
import { formatDate, formatTime, fromDayKey } from '@/lib/dates';
import { errorMessage } from '@/lib/errors';
import { useT } from '@/i18n';
import { lei } from '@/lib/price';
import { useApp } from '@/state/AppState';
import { colors, space } from '@/theme';

export default function Bookings() {
  const { user, token, bookings, cancelBooking, reportLate, serviceById, barberById, locationById, locations, resetDraft, setDraft, business, refreshBookings, services, addons, addBooking } = useApp();
  const [tab, setTab] = useState(0);
  // „+ Adaugă serviciu”: programarea la care clientul mai pune un serviciu (ex. Vopsit barbă).
  const [extraFor, setExtraFor] = useState<Booking | null>(null);
  // „Întârzii”: programarea pentru care clientul anunță întârzierea.
  const [late, setLate] = useState<Booking | null>(null);
  // Lista de așteptare: se reîncarcă la fiecare intrare pe ecran (clientul s-a putut înscrie chiar acum, din alegerea orei).
  const [waitlist, setWaitlist] = useState<WaitlistEntry[]>([]);
  const loadWaitlist = useCallback(() => {
    if (token) api.getWaitlist(token).then(setWaitlist, () => undefined);
    else setWaitlist([]);
  }, [token]);
  // La fiecare intrare pe ecran se reîncarcă și programările: cele puse între timp de salon (din panou sau din Barberly) apar imediat,
  // fără ca clientul să închidă aplicația.
  useFocusEffect(
    useCallback(() => {
      loadWaitlist();
      refreshBookings();
    }, [loadWaitlist, refreshBookings]),
  );
  // La întoarcerea de pe pagina de plată, reîncărcăm ca să apară „plătită online”.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => st === 'active' && refreshBookings());
    return () => sub.remove();
  }, [refreshBookings]);
  const { t } = useT();
  // Înainte de ieșirea timpurie de mai jos: la ștergerea contului / ieșire, ecranul rămâne montat și trebuie să aibă aceleași hook-uri.
  const { pay } = usePayBooking();
  const book = () => {
    resetDraft();
    router.push('/book/location');
  };

  if (!user) {
    return (
      <Screen tab>
        <Title>{t('bookings.title')}</Title>
        <Empty icon="calendar-outline" text={t('bookings.loginHint')} />
        <View style={{ gap: space.sm }}>
          <Button title={t('common.login')} onPress={() => router.push('/login')} />
          <Button title={t('common.register')} variant="ghost" onPress={() => router.push({ pathname: '/login', params: { mode: 'register' } })} />
        </View>
      </Screen>
    );
  }

  const now = Date.now();
  const sorted = [...bookings].sort((a, b) => a.start.localeCompare(b.start));
  // Cererile în așteptare stau tot la „Urmează”, cu eticheta lor.
  // O programare confirmată rămâne aici și la 30 de minute după oră, ca clientul să poată anunța că întârzie.
  const upcoming = sorted.filter(
    (b) => (b.status === 'confirmed' || b.status === 'requested') && new Date(b.start).getTime() >= now - (b.status === 'confirmed' ? 30 * 60_000 : 0),
  );
  const past = sorted.filter((b) => !upcoming.includes(b)).reverse();

  const notify = (msg: string) => (Platform.OS === 'web' ? window.alert(msg) : Alert.alert(t('bookings.cancelTitle'), msg));
  const doCancel = (b: Booking) =>
    cancelBooking(b.id).catch((e) => {
      notify(errorMessage(e, t('bookings.cancelFailed')));
      refreshBookings();
    });
  const confirmCancel = (b: Booking) => {
    const msg = b.status === 'requested' ? t('bookings.withdrawAsk') : t('bookings.cancelAsk');
    if (Platform.OS === 'web') {
      if (window.confirm(msg)) doCancel(b);
      return;
    }
    Alert.alert(t('bookings.cancelTitle'), msg, [
      { text: t('common.no'), style: 'cancel' },
      { text: t('bookings.cancelYes'), style: 'destructive', onPress: () => doCancel(b) },
    ]);
  };
  const cancelMs = (business?.cancelHours ?? 0) * 3_600_000;
  // „Mută programarea”: doar cele confirmate, până cu X ore înainte (Setări → Reguli de programare, implicit 2).
  const moveMs = (business?.moveHours ?? 2) * 3_600_000;
  const canMove = (b: Booking) => b.status === 'confirmed' && new Date(b.start).getTime() - Date.now() >= moveMs;
  const moveIt = (b: Booking) => router.push({ pathname: '/book/move', params: { id: b.id } });
  const STATUS: Record<string, string> = { requested: t('bookings.pending'), cancelled: t('status.cancelled'), completed: t('status.completed'), no_show: t('status.noShow') };
  const pending = (b: Booking) => b.status === 'requested';
  // Serviciu în plus: la programările care încă n-au început și nu sunt plătite online.
  const canExtra = (b: Booking) => (b.status === 'confirmed' || b.status === 'requested') && !b.onlinePaid && new Date(b.start).getTime() > Date.now();
  const removeExtra = (b: Booking, extraId: string, name: string) => {
    const go = async () => {
      if (!token) return;
      try {
        addBooking(await api.removeBookingExtra(token, b.id, extraId));
      } catch (e) {
        notify(errorMessage(e));
        refreshBookings();
      }
    };
    const msg = t('extra.removeAsk', { name });
    if (Platform.OS === 'web') {
      if (window.confirm(msg)) go();
      return;
    }
    Alert.alert(t('extra.removeTitle'), msg, [
      { text: t('common.no'), style: 'cancel' },
      { text: t('extra.remove'), style: 'destructive', onPress: go },
    ]);
  };

  const renderItem = (b: Booking, canCancel: boolean) => {
    const start = new Date(b.start);
    const service = serviceById(b.serviceId);
    return (
      <Card key={b.id} style={{ gap: 6 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Text style={styles.cardTitle}>{formatTime(start)}</Text>
          <Text
            style={{
              color: b.status === 'cancelled' || b.status === 'no_show' ? colors.danger : pending(b) ? colors.gold : colors.muted,
              fontSize: 13,
              fontWeight: pending(b) ? '700' : undefined,
            }}
          >
            {STATUS[b.status] ?? formatDate(start)}
          </Text>
        </View>
        {pending(b) ? <Text style={[styles.muted, { fontSize: 12 }]}>{formatDate(start)} · {t('bookings.pendingHint')}</Text> : null}
        {b.requestOutcome === 'refused' ? (
          <Text style={[styles.muted, { fontSize: 12 }]}>
            {t('bookings.refused')}
            {b.refuseReason ? `: ${b.refuseReason}` : ''}
          </Text>
        ) : b.requestOutcome === 'expired' ? (
          <Text style={[styles.muted, { fontSize: 12 }]}>{t('bookings.expired')}</Text>
        ) : null}
        <Text style={styles.text}>{service?.name ?? b.serviceName}</Text>
        {(b.extras ?? []).map((e) => (
          <View key={e.id} style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <Text style={[styles.text, { flex: 1 }]}>+ {serviceById(e.serviceId)?.name ?? e.name}</Text>
            {canCancel && canExtra(b) ? (
              <Text
                onPress={() => removeExtra(b, e.id, serviceById(e.serviceId)?.name ?? e.name)}
                style={{ color: colors.muted, fontSize: 18, paddingHorizontal: space.sm }}
                accessibilityRole="button"
                accessibilityLabel={t('extra.removeTitle')}
              >
                ✕
              </Text>
            ) : null}
          </View>
        ))}
        {/* Locația, doar când salonul are mai multe. */}
        {locations.length > 1 && (b.locationName || locationById(b.locationId)) ? (
          <Text style={styles.muted}>{locationById(b.locationId)?.name ?? b.locationName}</Text>
        ) : null}
        <Text style={styles.muted}>
          {t('common.with', { name: barberById(b.barberId)?.name ?? b.barberName ?? '' })} ·{' '}
          {b.payment === 'subscription' ? t('bookings.onSubscription') : t('common.lei', { n: (b.payment === 'paid' ? b.paidAmount : (b.price ?? service?.price)) ?? 0 })}
          {b.onlinePaid ? (b.onlineRefunded ? t('bookings.refunded') : b.onlineCredited ? t('bookings.credited') : t('bookings.paidOnline')) : ''}
        </Text>
        {(b.lateMin || b.lateNote) && b.status === 'confirmed' ? (
          <Text style={{ color: colors.gold, fontWeight: '600' }}>
            {t('late.told')} {[b.lateMin ? t('late.min', { n: b.lateMin }) : '', b.lateNote ? `„${b.lateNote}”` : ''].filter(Boolean).join(' · ')}
          </Text>
        ) : null}
        {canCancel && canExtra(b) && addableServices(b, services, barberById(b.barberId), { hideMembersOnly: true, addons }).length ? (
          <View style={{ marginTop: space.sm }}>
            <Button title={t('extra.add')} variant="ghost" onPress={() => setExtraFor(b)} />
          </View>
        ) : null}
        {canCancel && canMessage(b) ? (
          <View style={{ marginTop: space.sm }}>
            <Button title={b.lateMin || b.lateNote ? t('late.again') : t('late.button')} variant="ghost" onPress={() => setLate(b)} />
          </View>
        ) : null}
        {b.payDue && business?.onlinePayments ? (
          <Text style={{ color: colors.gold, fontWeight: '700' }}>{t('pay.due', { amount: lei(b.payDue) })}</Text>
        ) : null}
        {canCancel && !pending(b) && business?.onlinePayments && !b.onlinePaid && !b.payDue && (b.price ?? 0) > 0 ? (
          <View style={{ marginTop: space.sm }}>
            <Button title={t('bookings.payNow')} variant="ghost" onPress={() => pay(b)} />
          </View>
        ) : null}
        {canCancel && pending(b) ? (
          // O cerere neconfirmată se poate retrage oricând.
          <View style={{ marginTop: space.sm }}>
            <Button title={t('bookings.withdraw')} variant="ghost" onPress={() => confirmCancel(b)} />
          </View>
        ) : canCancel && start.getTime() <= Date.now() ? null : canCancel && start.getTime() - Date.now() < cancelMs ? (
          <>
            <Text style={[styles.muted, { fontSize: 12, marginTop: space.xs }]}>
              {canMove(b) ? t('bookings.moveOnly', { h: business?.cancelHours ?? 0 }) : t('bookings.phoneOnly', { h: business?.cancelHours ?? 0 })}
            </Text>
            {canMove(b) ? (
              <View style={{ marginTop: space.sm }}>
                <Button title={t('move.button')} variant="ghost" onPress={() => moveIt(b)} />
              </View>
            ) : null}
          </>
        ) : canCancel ? (
          <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.sm }}>
            {canMove(b) ? (
              <View style={{ flex: 1 }}>
                <Button title={t('move.button')} variant="ghost" onPress={() => moveIt(b)} />
              </View>
            ) : null}
            <View style={{ flex: 1 }}>
              <Button title={t('bookings.cancel')} variant="danger" onPress={() => confirmCancel(b)} />
            </View>
          </View>
        ) : null}
      </Card>
    );
  };

  const list = tab === 0 ? upcoming : past;

  const leave = async (w: WaitlistEntry) => {
    if (!token) return;
    try {
      await api.leaveWaitlist(token, w.id);
    } catch (e) {
      notify(errorMessage(e));
    }
    loadWaitlist();
  };
  const confirmLeave = (w: WaitlistEntry) => {
    if (Platform.OS === 'web') {
      if (window.confirm(t('wait.removeAsk'))) leave(w);
      return;
    }
    Alert.alert(t('wait.title'), t('wait.removeAsk'), [
      { text: t('common.no'), style: 'cancel' },
      { text: t('wait.remove'), style: 'destructive', onPress: () => leave(w) },
    ]);
  };
  const seeTimes = (w: WaitlistEntry) => {
    resetDraft();
    setDraft({ serviceId: w.serviceId, presetService: true, barberId: w.barberId, locationId: w.barberId ? (barberById(w.barberId)?.locationId ?? null) : (w.locationId ?? null) });
    router.push({ pathname: '/book/time', params: { day: w.day } });
  };
  const waitStatus = (w: WaitlistEntry) =>
    w.status === 'booked' ? t('wait.booked') : !w.active ? t('wait.done', { n: String(w.notifyCount) }) : w.status === 'notified' ? t('wait.notified') : t('wait.waiting');
  // Se văd cele încă deschise și cele încheiate de curând (cu starea lor), cât timp ziua n-a trecut.
  const waiting = waitlist.filter((w) => w.status !== 'expired');

  return (
    <Screen tab>
      <Title>{t('bookings.title')}</Title>
      <PayDueBanner />
      {user?.credit ? (
        <Text style={{ color: colors.gold, fontWeight: '700', marginBottom: space.sm }}>💳 {t('bookings.creditBalance', { amount: user.credit })}</Text>
      ) : null}
      <Segmented options={[t('bookings.upcoming'), t('bookings.past')]} value={tab} onChange={setTab} />
      {tab === 0 && waiting.length > 0 ? (
        <View style={{ gap: space.sm }}>
          <Text style={styles.section}>{t('wait.title')}</Text>
          {waiting.map((w) => (
            <Card key={w.id} style={{ gap: 6 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.sm }}>
                <Text style={styles.cardTitle}>{formatDate(fromDayKey(w.day))}</Text>
                <Text style={{ color: w.status === 'notified' && w.active ? colors.gold : colors.muted, fontSize: 13, flexShrink: 1, textAlign: 'right' }}>
                  {t(`wait.${w.part}`)}
                </Text>
              </View>
              <Text style={styles.text}>{serviceById(w.serviceId)?.name ?? w.serviceName}</Text>
              <Text style={styles.muted}>
                {t('common.with', { name: w.barberId ? (barberById(w.barberId)?.name ?? w.barberName ?? '') : t('wait.anyBarber') })} · {waitStatus(w)}
              </Text>
              {w.active ? (
                <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.sm }}>
                  <View style={{ flex: 1 }}>
                    <Button title={t('wait.see')} variant="ghost" onPress={() => seeTimes(w)} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Button title={t('wait.remove')} variant="danger" onPress={() => confirmLeave(w)} />
                  </View>
                </View>
              ) : null}
            </Card>
          ))}
        </View>
      ) : null}
      {list.length === 0 ? (
        <Card style={{ alignItems: 'center', gap: space.md, paddingVertical: space.lg }}>
          <Text style={[styles.title, { fontSize: 22, textAlign: 'center' }]}>{t('bookings.none')}</Text>
          <Text style={[styles.muted, { textAlign: 'center' }]}>
            {tab === 0 ? t('bookings.noneUpcoming') : t('bookings.nonePast')}
          </Text>
          <Button title={t('bookings.bookOne')} onPress={book} />
        </Card>
      ) : (
        list.map((b) => renderItem(b, tab === 0))
      )}
      {extraFor ? (
        <ExtraSheet
          booking={extraFor}
          services={services}
          barber={barberById(extraFor.barberId)}
          onClose={() => setExtraFor(null)}
          onAdd={async (serviceId) => {
            if (!token) return;
            addBooking(await api.addBookingExtra(token, extraFor.id, serviceId));
          }}
        />
      ) : null}
      {late ? <LateSheet booking={{ ...late, barberName: barberById(late.barberId)?.name ?? late.barberName }} onClose={() => setLate(null)} onSend={(m, n) => reportLate(late.id, m, n)} /> : null}
    </Screen>
  );
}
