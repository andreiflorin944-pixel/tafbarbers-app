import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, Text } from 'react-native';
import { dirIcon } from '@/lib/rtl';
import { useT } from '@/i18n';
import { colors } from '@/theme';

/**
 * Butonul „Înapoi” din colțul ecranelor deschise ca fereastră (modal): pe iPhone ele n-au săgeată de întoarcere,
 * iar clienții nu știu să tragă fereastra în jos. Închide fereastra sau, dacă nu are unde reveni, duce la Acasă.
 */
export function HeaderBack({ round }: { round?: boolean } = {}) {
  const { t } = useT();
  // `round`: peste o poză (ex. pagina serviciului), săgeata stă într-un cerc închis la culoare, ca să se vadă pe orice poză.
  if (round)
    return (
      <Pressable
        onPress={goBack}
        hitSlop={12}
        style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' }}
        accessibilityRole="button"
        accessibilityLabel={t('nav.back')}
      >
        <Ionicons name={dirIcon('chevron-back')} size={24} color={colors.gold} />
      </Pressable>
    );
  return (
    <Pressable
      onPress={goBack}
      hitSlop={12}
      style={{ flexDirection: 'row', alignItems: 'center', paddingRight: 8 }}
      accessibilityRole="button"
      accessibilityLabel={t('nav.back')}
    >
      <Ionicons name={dirIcon('chevron-back')} size={24} color={colors.gold} />
      <Text style={{ color: colors.gold, fontSize: 16, fontWeight: '600' }}>{t('nav.back')}</Text>
    </Pressable>
  );
}

/** Înapoi la ecranul de dinainte; dacă nu există (ecran deschis dintr-un link), la Acasă. */
export function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

/** Din aplicația echipei înapoi în aplicația clienților, fără să se adune ecrane unul peste altul. */
export function goClientApp() {
  if (router.canDismiss()) router.dismissAll();
  else router.replace('/');
}

/** Rândul „‹ Înapoi” pus sus pe ecranele fără bară de titlu (ex. Despre salon). */
export function BackRow({ label, onPress }: { label?: string; onPress?: () => void }) {
  const { t } = useT();
  return (
    <Pressable
      onPress={onPress ?? goBack}
      hitSlop={12}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', minHeight: 44, opacity: pressed ? 0.7 : 1 })}
      accessibilityRole="button"
      accessibilityLabel={label ?? t('nav.back')}
    >
      <Ionicons name={dirIcon('chevron-back')} size={24} color={colors.gold} />
      <Text style={{ color: colors.gold, fontSize: 16, fontWeight: '600' }}>{label ?? t('nav.back')}</Text>
    </Pressable>
  );
}
