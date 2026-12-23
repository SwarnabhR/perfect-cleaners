import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { CloudOff } from 'lucide-react-native';
import { radii, spacing, typography } from '@pc/tokens';
import { sun } from '../theme/worker';

/** Shown in place of a worker's list when it could not be loaded, so a failure never reads as "no work". */
export default function WorkerLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <View style={s.box} accessibilityRole="alert">
      <CloudOff size={32} color={sun.danger} strokeWidth={1.75} />
      <Text style={s.title}>Could not load your work</Text>
      <Text style={s.body}>
        You may still have cars to clean. Check your internet and try again.{'\n'}काम लोड नहीं हुआ। इंटरनेट देखकर फिर कोशिश करें।
      </Text>
      <TouchableOpacity style={s.btn} onPress={onRetry} activeOpacity={0.85} accessibilityRole="button">
        <Text style={s.btnText}>TRY AGAIN · फिर कोशिश करें</Text>
      </TouchableOpacity>
    </View>
  );
}

const s = StyleSheet.create({
  box:     { marginHorizontal: spacing[5], marginTop: spacing[4], backgroundColor: sun.card, borderRadius: radii.lg, borderWidth: 1.5, borderColor: sun.danger, padding: spacing[6], alignItems: 'center', gap: spacing[3] },
  title:   { fontFamily: typography.sansBold, fontSize: 20, color: sun.text, textAlign: 'center' },
  body:    { fontFamily: typography.sans, fontSize: 15, color: sun.textSec, textAlign: 'center', lineHeight: 22 },
  btn:     { minHeight: 52, alignSelf: 'stretch', borderRadius: radii.md, backgroundColor: sun.sage, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing[4] },
  btnText: { fontFamily: typography.sansBold, fontSize: 15, color: '#fff', letterSpacing: 0.4 },
});
