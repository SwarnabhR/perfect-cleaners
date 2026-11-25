import { memo } from 'react';
import { View, Text, StyleSheet, useWindowDimensions } from 'react-native';
import { typography } from '@pc/tokens';
import { useThemeColors } from '../theme';
import PCMonogram, { MONOGRAM_ON_SAGE } from './PCMonogram';

interface Props {
  /** Size of the monogram tile. Defaults to 'lg'. */
  size?: 'sm' | 'md' | 'lg';
  /** Optional tagline below the wordmark. */
  tagline?: string;
}

// Base sizes at a 390dp-wide reference screen; scaled to the device width below.
const SIZES = {
  sm: { tile: 40, mark: 20, radius: 10, wordmark: 15, spacing: 3,   stroke: 1.4 },
  md: { tile: 52, mark: 26, radius: 12, wordmark: 18, spacing: 3.5, stroke: 1.6 },
  lg: { tile: 72, mark: 36, radius: 16, wordmark: 22, spacing: 4,   stroke: 1.8 },
} as const;

const REFERENCE_WIDTH = 390;

/**
 * Shared brand block: sage monogram tile + "PERFECT CLEANERS" wordmark.
 * Scales with screen width (clamped) so the lockup never overflows on narrow
 * phones or looks undersized on large ones.
 */
function BrandLogo({ size = 'lg', tagline }: Props) {
  const c = useThemeColors();
  const { width } = useWindowDimensions();
  const base = SIZES[size];

  // 0.85× on a 330dp phone, 1.15× cap on tablets / foldables.
  const scale = Math.min(1.15, Math.max(0.85, width / REFERENCE_WIDTH));
  const tile = Math.round(base.tile * scale);
  const mark = Math.round(base.mark * scale);
  const wordmarkSize = Math.round(base.wordmark * scale);

  return (
    <View style={styles.root}>
      <View
        style={[
          styles.tile,
          { width: tile, height: tile, borderRadius: base.radius * scale, backgroundColor: c.sage },
        ]}
      >
        <PCMonogram size={mark} color={MONOGRAM_ON_SAGE} strokeDp={base.stroke} />
      </View>
      <Text
        style={[
          styles.wordmark,
          { color: c.fg, fontSize: wordmarkSize, letterSpacing: base.spacing * scale },
        ]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.7}
      >
        PERFECT CLEANERS
      </Text>
      {tagline ? (
        <Text style={[styles.tagline, { color: c.fg3 }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
          {tagline}
        </Text>
      ) : null}
    </View>
  );
}

export default memo(BrandLogo);

const styles = StyleSheet.create({
  root: { alignItems: 'center', gap: 8, alignSelf: 'stretch', paddingHorizontal: 8 },
  tile: { alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  wordmark: {
    fontFamily: typography.serif,
    textTransform: 'uppercase',
    textAlign: 'center',
  },
  tagline: {
    fontFamily: typography.sans,
    fontSize: 11,
    letterSpacing: 2,
    textTransform: 'uppercase',
    textAlign: 'center',
  },
});
