import { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Clock } from 'lucide-react-native';
import { typography, spacing, radii } from '@pc/tokens';
import { useThemeColors } from '../theme';
import { showCustomDialog } from './AppDialog';

// In-app time picker popup (no OS picker — the app draws all of its own
// dialogs). Values are minutes past midnight: 540 = 9:00 AM.

export function formatMinutes(total: number): string {
  const h = Math.floor(total / 60) % 24;
  const m = total % 60;
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

const HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const MINUTES = [0, 15, 30, 45];

function TimeWheel({ initial, onCancel, onSet }: { initial: number; onCancel: () => void; onSet: (minutes: number) => void }) {
  const c = useThemeColors();
  const h24 = Math.floor(initial / 60) % 24;
  const [hour, setHour] = useState(h24 % 12 || 12);
  // Snap an off-grid saved time (e.g. 9:10) to the nearest quarter for the chips.
  const [minute, setMinute] = useState(Math.min(45, Math.round((initial % 60) / 15) * 15));
  const [pm, setPm] = useState(h24 >= 12);
  const value = ((hour % 12) + (pm ? 12 : 0)) * 60 + minute;

  const chip = (label: string, active: boolean, onPress: () => void, wide = false) => (
    <TouchableOpacity
      key={label}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={[t.chip, wide && t.chipWide, { borderColor: active ? c.sage : c.line, backgroundColor: active ? c.sage : 'transparent' }]}
    >
      <Text style={[t.chipText, { color: active ? c.sageInk : c.fg }]}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <View style={{ gap: spacing[3] }}>
      <Text style={[t.big, { color: c.fg }]} accessibilityLiveRegion="polite">{formatMinutes(value)}</Text>
      <Text style={[t.label, { color: c.fg3 }]}>HOUR</Text>
      <View style={t.grid}>{HOURS.map(h => chip(String(h), hour === h, () => setHour(h)))}</View>
      <Text style={[t.label, { color: c.fg3 }]}>MINUTE</Text>
      <View style={t.grid}>{MINUTES.map(m => chip(`:${String(m).padStart(2, '0')}`, minute === m, () => setMinute(m)))}</View>
      <View style={t.grid}>
        {chip('AM', !pm, () => setPm(false), true)}
        {chip('PM', pm, () => setPm(true), true)}
      </View>
      <View style={t.actions}>
        <TouchableOpacity onPress={onCancel} style={[t.btn, { borderColor: c.lineStrong }]} accessibilityRole="button">
          <Text style={[t.btnText, { color: c.fg2 }]}>CANCEL</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => onSet(value)} style={[t.btn, { backgroundColor: c.warm, borderColor: c.warm }]} accessibilityRole="button">
          <Text style={[t.btnText, { color: c.ink }]}>SET TIME</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

/** Opens the picker; resolves to the chosen minutes, or null when cancelled. */
export function pickTime(title: string, initialMinutes: number): Promise<number | null> {
  return new Promise(resolve => {
    showCustomDialog(
      title,
      close => (
        <TimeWheel
          initial={initialMinutes}
          onCancel={() => { close(); resolve(null); }}
          onSet={m => { close(); resolve(m); }}
        />
      ),
      () => resolve(null),
    );
  });
}

/** A field that shows a time and opens the picker when tapped. */
export function TimeField({ label, minutes, onChange, title }: { label?: string; minutes: number; onChange: (m: number) => void; title?: string }) {
  const c = useThemeColors();
  return (
    <View style={{ gap: 6 }}>
      {label ? <Text style={[t.label, { color: c.fg3 }]}>{label}</Text> : null}
      <TouchableOpacity
        onPress={async () => { const m = await pickTime(title ?? 'Pick a time', minutes); if (m !== null) onChange(m); }}
        style={[t.field, { backgroundColor: c.inkRaised, borderColor: c.lineStrong }]}
        accessibilityRole="button"
        accessibilityLabel={`${label ?? 'Time'}: ${formatMinutes(minutes)}. Tap to change`}
      >
        <Text style={[t.fieldText, { color: c.fg }]}>{formatMinutes(minutes)}</Text>
        <Clock size={18} color={c.fg2} strokeWidth={1.5} />
      </TouchableOpacity>
    </View>
  );
}

const t = StyleSheet.create({
  big:       { fontFamily: typography.sansSemiBold, fontSize: 34, textAlign: 'center' },
  label:     { fontFamily: typography.mono, fontSize: 10, letterSpacing: 0.8 },
  grid:      { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip:      { minWidth: 56, minHeight: 44, borderWidth: 1, borderRadius: radii.sm, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  chipWide:  { flex: 1 },
  chipText:  { fontFamily: typography.sansSemiBold, fontSize: 15 },
  actions:   { flexDirection: 'row', gap: 10, marginTop: spacing[2] },
  btn:       { flex: 1, minHeight: 44, borderWidth: 1, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center' },
  btnText:   { fontFamily: typography.sansSemiBold, fontSize: 12, letterSpacing: 0.6 },
  field:     { borderWidth: 1, borderRadius: radii.sm, height: 48, paddingHorizontal: spacing[3], flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  fieldText: { fontFamily: typography.sans, fontSize: 15 },
});
