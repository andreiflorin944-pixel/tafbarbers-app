import { memo, useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform, StyleSheet, View, useWindowDimensions } from 'react-native';

// Decorul de Crăciun pornit din panou (Aspect aplicație → Decor de Crăciun): căciula de pe logo și ninsoarea de pe Acasă.
// Desenate din forme simple, fără poze sau biblioteci noi, ca să ajungă prin „Actualizare rapidă”.

const RED = '#C8102E';
const RED_DARK = '#9E0B23';

/** Căciulă de Moș Crăciun mică, pusă peste colțul din stânga al logoului. */
export function SantaHat({ style }: { style?: object }) {
  return (
    <View pointerEvents="none" style={[st.hat, style]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={st.hatBody} />
      <View style={st.hatTip} />
      <View style={st.hatBrim} />
      <View style={st.hatPom} />
    </View>
  );
}

type Flake = { x: number; size: number; duration: number; phase: number; drift: number; opacity: number };

// Fulgii sunt desenați o singură dată: ecranul Acasă se redesenează des (date noi, ora liberă, tombola),
// iar înainte fiecare redesenare refăcea animația celor 24 de fulgi și aplicația sacada.
const FallingFlake = memo(function FallingFlake({ f, height }: { f: Flake; height: number }) {
  const style = useMemo(() => {
    const v = new Animated.Value(0);
    // Fiecare fulg pornește din alt punct al căderii, ca să nu apară toți odată sus.
    const p = Animated.modulo(Animated.add(v, f.phase), 1);
    return {
      v,
      css: {
        position: 'absolute' as const,
        left: f.x,
        top: 0,
        width: f.size,
        height: f.size,
        borderRadius: f.size / 2,
        backgroundColor: '#FFFFFF',
        opacity: f.opacity,
        transform: [
          { translateY: p.interpolate({ inputRange: [0, 1], outputRange: [-12, height + 12] }) },
          { translateX: p.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, f.drift, 0] }) },
        ],
      },
    };
  }, [f, height]);
  useEffect(() => {
    const anim = Animated.loop(Animated.timing(style.v, { toValue: 1, duration: f.duration, easing: Easing.linear, useNativeDriver: Platform.OS !== 'web' }));
    anim.start();
    return () => anim.stop();
  }, [style, f.duration]);
  return <Animated.View style={style.css} />;
});

/** Fulgi mici care cad încet peste ecran. Nu se poate apăsa pe ei; dacă telefonul are „Reducere mișcare”, nu apar. */
export const Snowfall = memo(function Snowfall({ count = 14 }: { count?: number }) {
  const { width, height } = useWindowDimensions();
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled()
      .then(setReduce)
      .catch(() => {});
  }, []);
  const flakes = useMemo<Flake[]>(
    () =>
      Array.from({ length: count }, () => ({
        x: Math.random() * width,
        size: 2 + Math.random() * 3,
        duration: 9000 + Math.random() * 8000,
        phase: Math.random(),
        drift: (Math.random() - 0.5) * 50,
        opacity: 0.3 + Math.random() * 0.45,
      })),
    [count, width],
  );
  if (reduce) return null;
  return (
    <View
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {flakes.map((f, i) => (
        <FallingFlake key={i} f={f} height={height} />
      ))}
    </View>
  );
});

const st = StyleSheet.create({
  hat: { position: 'absolute', width: 32, height: 26, transform: [{ rotate: '-16deg' }], zIndex: 2 },
  hatBody: { position: 'absolute', left: 4, top: 3, width: 22, height: 17, backgroundColor: RED, borderTopLeftRadius: 17, borderTopRightRadius: 12 },
  hatTip: { position: 'absolute', left: 19, top: 5, width: 11, height: 8, backgroundColor: RED_DARK, borderRadius: 4, transform: [{ rotate: '40deg' }] },
  hatBrim: { position: 'absolute', left: 1, top: 17, width: 28, height: 8, borderRadius: 4, backgroundColor: '#FFFFFF' },
  hatPom: { position: 'absolute', left: 25, top: 10, width: 8, height: 8, borderRadius: 4, backgroundColor: '#FFFFFF' },
});
