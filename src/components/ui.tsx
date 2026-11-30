import { Ionicons } from '@expo/vector-icons';
import { useContext, type ComponentProps, type ReactNode } from 'react';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { ActivityIndicator, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { dirIcon } from '@/lib/rtl';
import type { Barber, Service } from '@/data/types';
import { mediaUrl } from '@/api/staff';
import { usePriceLabel } from '@/lib/price';
import { useT } from '@/i18n';
import { Backdrop } from '@/components/Backdrop';
import { colors, radius, space } from '@/theme';
import { trackEvent } from '@/lib/analytics';

// Bara de taburi e lipită de marginea de jos, pe toată lățimea: înălțimea rândului cu butoane, plus spațiul de sub el
// pentru bara de navigare a telefonului (3 butoane sau gesturi), ca butoanele să nu ajungă sub ea (ex. pe Samsung).
export const TAB_BAR_HEIGHT = 60;
export const tabBarInset = (inset: number) => Math.max(inset, 8);
/** Cât ocupă bara de taburi de jos, cu tot cu spațiul pentru bara de navigare a telefonului. */
export const tabBarSpace = (inset: number) => TAB_BAR_HEIGHT + tabBarInset(inset);

// `tab`: ecranele din taburi se termină deasupra barei (nu mai plutește peste conținut); lăsăm doar puțin aer la final.
export function Screen({ children, scroll = true, edges, tab }: { children: ReactNode; scroll?: boolean; edges?: Array<'top' | 'bottom'>; tab?: boolean }) {
  const pad = tab ? { paddingBottom: space.xl + space.md } : null;
  // Câmpurile de jos (ex. formularul de cont) nu rămân sub tastatură: pe iPhone derularea își mărește singură spațiul de jos,
  // pe Android (aplicație edge-to-edge, fereastra nu se mai micșorează) conținutul primește jos spațiul tastaturii.
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const scrollView = (
    <ScrollView
      contentContainerStyle={[styles.scroll, pad]}
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
    >
      {children}
    </ScrollView>
  );
  return (
    <SafeAreaView style={styles.screen} edges={edges ?? ['top']}>
      <Backdrop />
      {scroll ? (
        Platform.OS === 'android' ? (
          <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={headerHeight}>
            {scrollView}
          </KeyboardAvoidingView>
        ) : (
          scrollView
        )
      ) : (
        <View style={[styles.scroll, pad, { flex: 1 }]}>{children}</View>
      )}
    </SafeAreaView>
  );
}

export function Title({ children, sub }: { children: ReactNode; sub?: string }) {
  return (
    <View style={{ marginBottom: space.md }}>
      <Text style={styles.title}>{children}</Text>
      {sub ? <Text style={styles.muted}>{sub}</Text> : null}
    </View>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <Text style={styles.section}>{children}</Text>;
}

export function Card({ children, style, onPress, selected }: { children: ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void; selected?: boolean }) {
  const s = [styles.card, selected && styles.cardSelected, style];
  if (!onPress) return <View style={s}>{children}</View>;
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [...s, pressed && { opacity: 0.8 }]}>
      {children}
    </Pressable>
  );
}

export function Button({ title, onPress, variant = 'primary', disabled, loading }: { title: string; onPress: () => void; variant?: 'primary' | 'ghost' | 'danger'; disabled?: boolean; loading?: boolean }) {
  const bg = variant === 'primary' ? colors.gold : 'transparent';
  const fg = variant === 'primary' ? colors.onGold : variant === 'danger' ? colors.danger : colors.text;
  return (
    <Pressable
      onPress={() => {
        // Statistici anonime (doar cu acordul clientului): pe ce buton s-a apăsat.
        trackEvent('clic_buton', { link_text: title.slice(0, 80) });
        onPress();
      }}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, borderColor: variant === 'primary' ? colors.gold : variant === 'danger' ? colors.danger : colors.border },
        (disabled || pressed) && { opacity: disabled ? 0.4 : 0.8 },
      ]}
    >
      {loading ? <ActivityIndicator color={fg} /> : <Text style={[styles.buttonText, { color: fg }]}>{title}</Text>}
    </Pressable>
  );
}

export function Icon(props: ComponentProps<typeof Ionicons>) {
  return <Ionicons color={colors.muted} size={18} {...props} />;
}

export function Avatar({ barber, size = 56 }: { barber?: Barber; size?: number }) {
  return (
    <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]}>
      {barber?.photoUrl ? (
        <Image source={{ uri: mediaUrl(barber.photoUrl)! }} style={{ width: size, height: size, borderRadius: size / 2 }} accessibilityLabel={barber.name} />
      ) : barber ? (
        <Text style={[styles.avatarText, { fontSize: size * 0.4 }]}>{barber.initials}</Text>
      ) : (
        <Ionicons name="people" size={size * 0.45} color={colors.gold} />
      )}
    </View>
  );
}

/** Un serviciu în listă. `price` / `duration`: ale frizerului ales (altfel prețul „de la” și durata standard). */
export function ServiceRow({
  service,
  onPress,
  selected,
  price,
  duration,
}: {
  service: Service;
  onPress?: () => void;
  selected?: boolean;
  price?: string;
  duration?: number;
}) {
  const priceText = usePriceLabel();
  const { t, lang } = useT();
  // Pachetul de sezon fără voucher: arătăm prețul de cumpărare (ex. 149,99 lei), nu valoarea lui la salon.
  const buy = service.packageBuy?.price;
  const buyText = buy ? t('common.lei', { n: buy % 1 ? buy.toFixed(2).replace('.', lang === 'en' ? '.' : ',') : String(buy) }) : null;
  return (
    <Card onPress={onPress} selected={selected} style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
      {service.imageUrl ? (
        <Image source={{ uri: mediaUrl(service.imageUrl)! }} style={styles.thumb} />
      ) : (
        <View style={[styles.thumb, { backgroundColor: colors.cardAlt, alignItems: 'center', justifyContent: 'center', borderLeftWidth: 4, borderLeftColor: service.color }]}>
          <Ionicons name="cut-outline" size={24} color={colors.gold} />
        </View>
      )}
      <View style={{ flex: 1 }}>
        <Text style={styles.cardTitle}>{service.name}</Text>
        {service.membersOnly ? <Text style={styles.clubBadge}>TAF Club</Text> : null}
        {service.packageBuy ? <Text style={styles.clubBadge}>{t('service.packageBadge')}</Text> : null}
        {/* La rezervare, serviciul ales își arată descrierea întreagă (din panou → Servicii → Descriere). */}
        {service.description ? (
          <Text style={styles.muted} numberOfLines={selected ? undefined : 2}>
            {service.description}
          </Text>
        ) : null}
      </View>
      <View style={{ alignItems: 'flex-end' }}>
        <Text style={styles.price}>{price ?? buyText ?? priceText(service)}</Text>
        <Text style={styles.muted}>{duration ?? service.durationMin} min</Text>
      </View>
    </Card>
  );
}

/** Pașii programării: locația, frizerul, serviciul, ora, confirmarea. */
export function Steps({ current }: { current: 1 | 2 | 3 | 4 | 5 }) {
  const { t } = useT();
  const labels = [t('steps.location'), t('steps.barber'), t('steps.service'), t('steps.time'), t('steps.confirm')];
  return (
    <View style={styles.steps}>
      {labels.map((l, i) => (
        <View key={l} style={{ flex: 1, gap: 6 }}>
          <View style={[styles.stepBar, i < current && { backgroundColor: colors.gold }]} />
          <Text numberOfLines={1} style={[styles.stepLabel, i + 1 === current && { color: colors.text }]}>{l}</Text>
        </View>
      ))}
    </View>
  );
}

export function Empty({ icon, text }: { icon: ComponentProps<typeof Ionicons>['name']; text: string }) {
  return (
    <View style={styles.empty}>
      <Ionicons name={icon} size={40} color={colors.goldDark} />
      <Text style={[styles.muted, { textAlign: 'center' }]}>{text}</Text>
    </View>
  );
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  scroll: { padding: space.md, gap: space.sm, paddingBottom: space.xl, width: '100%', maxWidth: 720, alignSelf: 'center' },
  title: { color: colors.text, fontSize: 28, fontWeight: '700' },
  section: { color: colors.gold, fontSize: 13, fontWeight: '700', letterSpacing: 1.2, textTransform: 'uppercase', marginTop: space.md, marginBottom: space.xs },
  muted: { color: colors.muted, fontSize: 14 },
  text: { color: colors.text, fontSize: 15 },
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: space.md, borderWidth: 1, borderColor: colors.border },
  cardSelected: { borderColor: colors.gold, backgroundColor: colors.cardAlt },
  cardTitle: { color: colors.text, fontSize: 16, fontWeight: '600', marginBottom: 2 },
  price: { color: colors.gold, fontSize: 16, fontWeight: '700' },
  clubBadge: { alignSelf: 'flex-start', color: colors.onGold, backgroundColor: colors.gold, fontSize: 11, fontWeight: '800', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, overflow: 'hidden', marginVertical: 2 },
  swatch: { width: 6, alignSelf: 'stretch', borderRadius: 3 },
  thumb: { width: 52, height: 52, borderRadius: radius.sm },
  button: { height: 52, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', borderWidth: 1, paddingHorizontal: space.lg },
  buttonText: { fontSize: 16, fontWeight: '700' },
  avatar: { overflow: 'hidden', backgroundColor: colors.cardAlt, borderWidth: 1, borderColor: colors.goldDark, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.gold, fontWeight: '700' },
  steps: { flexDirection: 'row', gap: space.sm, marginBottom: space.md },
  stepBar: { height: 4, borderRadius: 2, backgroundColor: colors.border },
  stepLabel: { color: colors.muted, fontSize: 11 },
  empty: { alignItems: 'center', gap: space.sm, paddingVertical: space.xl },
  input: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, color: colors.text, fontSize: 16, paddingHorizontal: space.md, height: 52 },
  label: { color: colors.muted, fontSize: 13, marginBottom: 6, marginTop: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  menuButton: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: colors.gold, borderRadius: radius.pill, paddingHorizontal: space.lg, height: 72 },
  menuButtonText: { flex: 1, color: colors.onGold, fontSize: 22, fontWeight: '600' },
  segmented: { flexDirection: 'row', backgroundColor: colors.card, borderRadius: radius.md, padding: 4, marginBottom: space.md },
  segment: { flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: radius.sm },
});

// Text version of the TAF Barber's logo until we get the real image file.
export function Logo({ size = 1 }: { size?: number }) {
  return (
    <View style={{ alignItems: 'center' }}>
      <Text style={{ color: colors.text, fontSize: 72 * size, fontWeight: '800', letterSpacing: 6 * size, lineHeight: 80 * size }}>TAF</Text>
      <View style={{ height: 2, backgroundColor: colors.text, alignSelf: 'stretch', marginVertical: 6 * size }} />
      <Text style={{ color: colors.text, fontSize: 44 * size, fontWeight: '700', fontStyle: 'italic', fontFamily: 'Georgia' }}>Barber’s</Text>
      <View style={{ height: 2, backgroundColor: colors.text, alignSelf: 'stretch', marginTop: 6 * size }} />
    </View>
  );
}

export function MenuButton({ icon, title, onPress }: { icon: ComponentProps<typeof Ionicons>['name']; title: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.menuButton, pressed && { opacity: 0.85 }]}>
      <Ionicons name={icon} size={30} color={colors.onGold} />
      <Text style={styles.menuButtonText}>{title}</Text>
      <Ionicons name={dirIcon('chevron-forward')} size={22} color={colors.onGold} />
    </Pressable>
  );
}

export function Segmented({ options, value, onChange }: { options: string[]; value: number; onChange: (i: number) => void }) {
  return (
    <View style={styles.segmented}>
      {options.map((o, i) => (
        <Pressable key={o} onPress={() => onChange(i)} style={[styles.segment, value === i && { backgroundColor: colors.gold }]}>
          <Text style={{ color: value === i ? colors.onGold : colors.text, fontSize: 15, fontWeight: '600' }}>{o}</Text>
        </Pressable>
      ))}
    </View>
  );
}
