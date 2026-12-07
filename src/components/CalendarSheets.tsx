import { Ionicons } from '@expo/vector-icons';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError } from '@/api/client';
import { blockLabel, staffApi, type BlockKind, type StaffBarber, type StaffBooking } from '@/api/staff';
import { Button, styles as ui } from '@/components/ui';
import { useT } from '@/i18n';
import { formatDate, formatTime, fromDayKey, pad } from '@/lib/dates';
import { errorMessage } from '@/lib/errors';
import { colors, radius, space } from '@/theme';

// Ferestrele calendarului din aplicația echipei, ca în calendarul din panou:
// meniul unei ore libere, blocarea unui interval, ștergerea unui bloc și „Muți programarea?” după tragere.

const hm = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
type IconName = ComponentProps<typeof Ionicons>['name'];

/** Fereastră de jos, peste calendar. */
function Sheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const { t } = useT();
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable style={[StyleSheet.absoluteFill, s.backdrop]} onPress={onClose} accessibilityLabel={t('common.close')} />
        <View style={[s.sheet, { paddingBottom: space.xl + insets.bottom }]}>
          <View style={s.handle} />
          <ScrollView keyboardShouldPersistTaps="handled">{children}</ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export type SlotAsk = { barberId: string; barberName: string; day: string; min: number };
export type BlockChoice = { kind: BlockKind; label: string; len: number };

/** Atingi o oră liberă: programare nouă sau o blochezi (ocupat, pauză, liber, eveniment). */
export function SlotMenu({ ask, canBook, canBlock, step, onBook, onBlock, onClose }: {
  ask: SlotAsk;
  canBook: boolean;
  canBlock: boolean;
  step: number;
  onBook: () => void;
  onBlock: (c: BlockChoice) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const item = (icon: IconName, title: string, sub: string, go: () => void) => (
    <Pressable onPress={go} style={({ pressed }) => [s.item, pressed && { backgroundColor: colors.cardAlt }]} accessibilityRole="button" accessibilityLabel={title}>
      <Ionicons name={icon} size={22} color={colors.gold} />
      <View style={{ flex: 1 }}>
        <Text style={s.itemTitle}>{title}</Text>
        <Text style={ui.muted}>{sub}</Text>
      </View>
    </Pressable>
  );
  return (
    <Sheet onClose={onClose}>
      <Text style={s.title}>
        {hm(ask.min)} – {hm(ask.min + step)}
      </Text>
      <Text style={[ui.muted, { marginBottom: space.md }]}>
        {ask.barberName} · {formatDate(fromDayKey(ask.day))}
      </Text>
      {canBook ? item('add-circle-outline', t('cal.slotNew'), t('cal.slotNewSub'), onBook) : null}
      {canBlock ? (
        <>
          {item('ban-outline', t('cal.slotBusy'), t('cal.slotBusySub'), () => onBlock({ kind: 'other', label: t('cal.busyLabel'), len: 30 }))}
          {item('cafe-outline', t('cal.slotLunch'), t('cal.slotLunchSub'), () => onBlock({ kind: 'lunch', label: '', len: 30 }))}
          {item('lock-closed-outline', t('cal.slotOff'), t('cal.slotOffSub'), () => onBlock({ kind: 'off', label: '', len: 60 }))}
          {item('calendar-outline', t('cal.slotEvent'), t('cal.slotEventSub'), () => onBlock({ kind: 'other', label: '', len: 60 }))}
        </>
      ) : null}
    </Sheet>
  );
}

/** Ora cu „−” și „+” (din pasul calendarului), fără tastatură. */
function TimeStepper({ label, value, step, min, max, onChange }: { label: string; value: number; step: number; min: number; max: number; onChange: (m: number) => void }) {
  const btn = (icon: IconName, to: number, a11y: string) => (
    <Pressable onPress={() => onChange(Math.min(max, Math.max(min, to)))} hitSlop={6} style={({ pressed }) => [s.stepBtn, pressed && { opacity: 0.7 }]} accessibilityLabel={a11y}>
      <Ionicons name={icon} size={22} color={colors.text} />
    </Pressable>
  );
  return (
    <View style={{ flex: 1 }}>
      <Text style={ui.label}>{label}</Text>
      <View style={s.stepper}>
        {btn('remove', value - step, `${label} −${step}`)}
        <Text style={s.stepValue}>{hm(value)}</Text>
        {btn('add', value + step, `${label} +${step}`)}
      </View>
    </View>
  );
}

/** Blochează un interval într-o zi: se salvează ca bloc în program (se vede în panou, aplicație și site). */
export function BlockForm({ token, ask, choice, step, barbers, canAll, onClose, onDone }: {
  token: string;
  ask: SlotAsk;
  choice: BlockChoice;
  step: number;
  barbers: StaffBarber[];
  canAll: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useT();
  const [label, setLabel] = useState(choice.label);
  const [barberId, setBarberId] = useState<string | null>(ask.barberId);
  const [start, setStart] = useState(ask.min);
  const [end, setEnd] = useState(Math.min(24 * 60, ask.min + Math.max(choice.len, step)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  const title =
    choice.kind === 'lunch' ? t('cal.slotLunch') : choice.kind === 'off' ? t('cal.slotOff') : choice.label ? t('cal.slotBusy') : t('cal.slotEvent');
  const ok = start < end && (choice.kind !== 'other' || !!label.trim());
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await staffApi.addBlock(token, { barberId, kind: choice.kind, label: label.trim(), repeat: false, day: ask.day, start: hm(start), end: hm(end) });
      if (r.conflicts) {
        setWarn(t('cal.blockConflict', { n: r.conflicts }));
        setTimeout(onDone, 2500);
      } else onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet onClose={onClose}>
      <Text style={s.title}>{title}</Text>
      <Text style={[ui.muted, { marginBottom: space.sm }]}>{t('cal.blockHint', { day: formatDate(fromDayKey(ask.day)) })}</Text>
      {canAll && barbers.length > 1 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginVertical: space.sm }}>
          {[...barbers.map((b) => ({ id: b.id as string | null, name: b.name })), { id: null, name: t('cal.blockAll') }].map((b) => (
            <Pressable key={b.id ?? 'all'} onPress={() => setBarberId(b.id)} style={[s.chip, barberId === b.id && s.chipOn]}>
              <Text style={[s.chipText, barberId === b.id && { color: colors.onGold }]}>{b.name}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {choice.kind === 'other' ? (
        <>
          <Text style={ui.label}>{t('cal.blockName')}</Text>
          <TextInput value={label} onChangeText={setLabel} maxLength={60} style={ui.input} placeholderTextColor={colors.muted} placeholder={t('cal.busyLabel')} />
        </>
      ) : null}
      <View style={{ flexDirection: 'row', gap: space.md, marginBottom: space.md }}>
        <TimeStepper label={t('cal.blockFrom')} value={start} step={step} min={0} max={end - step} onChange={setStart} />
        <TimeStepper label={t('cal.blockTo')} value={end} step={step} min={start + step} max={24 * 60} onChange={setEnd} />
      </View>
      {error ? <Text style={{ color: colors.danger, marginBottom: space.sm }}>{error}</Text> : null}
      {warn ? <Text style={{ color: colors.gold, marginBottom: space.sm }}>{warn}</Text> : null}
      <View style={{ gap: space.sm }}>
        <Button title={t('common.save')} onPress={save} loading={busy} disabled={!ok || !!warn} />
        <Button title={t('common.cancel')} variant="ghost" onPress={onClose} />
      </View>
    </Sheet>
  );
}

export type BlockHit = { blockId: string; barberId: string | null; kind: BlockKind; label: string; customLabel?: string; repeat: boolean; day: string; start: string; end: string };

/** Atingi un bloc din calendar: ce e și ștergerea (la unul care se repetă: doar ziua aceasta sau toate săptămânile). */
export function BlockInfo({ token, block, barberName, canDelete, onClose, onDone }: {
  token: string;
  block: BlockHit;
  barberName: string;
  canDelete: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Ora salonului (nu a telefonului), ca în calendar.
  const time = (iso: string) => formatTime(new Date(iso));
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet onClose={onClose}>
      <Text style={s.title}>{blockLabel(block)}</Text>
      <Text style={ui.text}>
        {time(block.start)} – {time(block.end)}, {formatDate(fromDayKey(block.day))}
      </Text>
      <Text style={[ui.muted, { marginBottom: space.md }]}>
        {block.barberId ? barberName : t('cal.blockAll')}
        {block.repeat ? ` · ${t('cal.blockRepeats')}` : ''}
      </Text>
      {error ? <Text style={{ color: colors.danger, marginBottom: space.sm }}>{error}</Text> : null}
      <View style={{ gap: space.sm }}>
        {canDelete && block.repeat ? (
          <>
            <Button title={`${t('common.delete')}: ${t('cal.blockOnlyDay').toLowerCase()}`} variant="danger" loading={busy} onPress={() => run(() => staffApi.removeBlockPart(token, block.blockId, { day: block.day }))} />
            <Button title={`${t('common.delete')}: ${t('cal.blockAllWeeks').toLowerCase()}`} variant="danger" disabled={busy} onPress={() => run(() => staffApi.deleteBlock(token, block.blockId))} />
          </>
        ) : canDelete ? (
          <Button title={t('common.delete')} variant="danger" loading={busy} onPress={() => run(() => staffApi.deleteBlock(token, block.blockId))} />
        ) : null}
        <Button title={t('common.close')} variant="ghost" onPress={onClose} />
      </View>
    </Sheet>
  );
}

export type MoveTarget = { booking: StaffBooking; startIso: string; min: number; barberId: string; barberName: string; fromName: string };

/** „Muți programarea?”: după ce ai tras-o în calendar. Se salvează doar la „Da, mută”. */
export function MoveAsk({ token, ask, onClose, onDone }: { token: string; ask: MoveTarget; onClose: () => void; onDone: (b: StaffBooking) => void }) {
  const { t } = useT();
  const b = ask.booking;
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);
  const [busyErr, setBusyErr] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const len = Math.round((Date.parse(b.end) - Date.parse(b.start)) / 60000);
  // Ora salonului (nu a telefonului), ca în calendar.
  const time = (iso: string) => formatTime(new Date(iso));
  const otherBarber = ask.barberId !== b.barberId;
  const save = async (force: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const nb = await staffApi.editBooking(token, b.id, { start: ask.startIso, ...(otherBarber && { barberId: ask.barberId }), force, notify });
      onDone(nb);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'slot_unavailable' && !force) setBusyErr(true);
      else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet onClose={onClose}>
      <Text style={s.title}>{t('cal.moveTitle')}</Text>
      <Text style={[ui.text, { fontWeight: '700', marginBottom: space.md }]}>
        {b.clientName || b.clientPhone || t('common.client')} · {[b.serviceName, ...(b.extras ?? []).map((e) => e.name)].join(' + ')}
      </Text>
      <View style={s.moveRow}>
        <View style={s.moveBox}>
          <Text style={ui.muted}>{t('cal.moveNow')}</Text>
          <Text style={s.moveTime}>
            {time(b.start)} – {time(b.end)}
          </Text>
          <Text style={ui.muted}>{ask.fromName}</Text>
        </View>
        <Ionicons name="arrow-forward" size={22} color={colors.gold} />
        <View style={[s.moveBox, { borderColor: colors.gold }]}>
          <Text style={ui.muted}>{t('cal.moveNew')}</Text>
          <Text style={s.moveTime}>
            {hm(ask.min)} – {hm(ask.min + len)}
          </Text>
          <Text style={ui.muted}>{ask.barberName}</Text>
        </View>
      </View>
      <View style={[ui.row, { justifyContent: 'space-between', marginVertical: space.md }]}>
        <Text style={[ui.text, { flex: 1 }]}>{t('cal.moveNotify')}</Text>
        <Switch value={notify} onValueChange={setNotify} trackColor={{ true: colors.gold, false: colors.border }} />
      </View>
      {busyErr ? <Text style={{ color: colors.danger, marginBottom: space.sm }}>{t('cal.moveBusy')}</Text> : null}
      {error ? <Text style={{ color: colors.danger, marginBottom: space.sm }}>{error}</Text> : null}
      <View style={{ gap: space.sm }}>
        {busyErr ? (
          <Button title={t('cal.moveForce')} onPress={() => save(true)} loading={busy} />
        ) : (
          <Button title={t('cal.moveYes')} onPress={() => save(false)} loading={busy} />
        )}
        <Button title={t('common.cancel')} variant="ghost" onPress={onClose} />
      </View>
    </Sheet>
  );
}

const s = StyleSheet.create({
  backdrop: { backgroundColor: 'rgba(0,0,0,0.55)' },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: space.lg,
    borderWidth: 1,
    borderColor: colors.border,
    width: '100%',
    maxWidth: 720,
    maxHeight: '92%',
    alignSelf: 'center',
  },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border, alignSelf: 'center', marginBottom: space.md },
  title: { color: colors.text, fontSize: 20, fontWeight: '800', marginBottom: 4 },
  item: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: 12, paddingHorizontal: space.sm, borderRadius: radius.md },
  itemTitle: { color: colors.text, fontSize: 16, fontWeight: '700' },
  chip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.border },
  chipOn: { backgroundColor: colors.gold, borderColor: colors.gold },
  chipText: { color: colors.text, fontWeight: '600' },
  stepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: colors.bg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, height: 52, paddingHorizontal: 6 },
  stepBtn: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.cardAlt },
  stepValue: { color: colors.text, fontSize: 20, fontWeight: '800', fontVariant: ['tabular-nums'] },
  moveRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  moveBox: { flex: 1, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: space.sm, gap: 2 },
  moveTime: { color: colors.text, fontSize: 18, fontWeight: '800', fontVariant: ['tabular-nums'] },
});
