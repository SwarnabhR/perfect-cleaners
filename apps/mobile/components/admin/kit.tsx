import type { ReactNode } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, Modal, ScrollView, KeyboardAvoidingView, Platform,
  Switch, Linking, StyleSheet, type TextInputProps, type ViewStyle, type TextStyle, type StyleProp,
} from 'react-native';
import { Phone, X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { typography, spacing, radii } from '@pc/tokens';
import { useThemeColors } from '../../theme';
import { DialogHost, dismissTopDialog } from '../AppDialog';

// Small shared building blocks for the admin screens, so each screen file holds
// its logic rather than another copy of the same card/chip/button styles.

export const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function Mono({ children, color, style }: { children: ReactNode; color?: string; style?: StyleProp<TextStyle> }) {
  const c = useThemeColors();
  return <Text style={[k.mono, { color: color ?? c.fg3 }, style]}>{children}</Text>;
}

export function Note({ children, danger }: { children: ReactNode; danger?: boolean }) {
  const c = useThemeColors();
  return <Text style={[k.note, { color: danger ? c.danger : c.fg3 }]}>{children}</Text>;
}

export function Card({ children, onPress, accent, style }: {
  children: ReactNode; onPress?: () => void; accent?: string; style?: StyleProp<ViewStyle>;
}) {
  const c = useThemeColors();
  const base = [k.card, { backgroundColor: c.card, borderColor: c.line }, accent ? { borderLeftWidth: 3, borderLeftColor: accent } : null, style];
  if (!onPress) return <View style={base}>{children}</View>;
  return <TouchableOpacity activeOpacity={0.8} onPress={onPress} style={base}>{children}</TouchableOpacity>;
}

export function Row({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[k.row, style]}>{children}</View>;
}

export function Title({ children }: { children: ReactNode }) {
  const c = useThemeColors();
  return <Text style={[k.title, { color: c.fg }]} numberOfLines={1}>{children}</Text>;
}

export function Meta({ children, color }: { children: ReactNode; color?: string }) {
  const c = useThemeColors();
  return <Text style={[k.meta, { color: color ?? c.fg2 }]}>{children}</Text>;
}

export function Chip({ label, active, onPress, color }: { label: string; active: boolean; onPress: () => void; color?: string }) {
  const c = useThemeColors();
  return (
    <TouchableOpacity
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={[k.chip, { borderColor: active ? c.sage : c.line, backgroundColor: active ? c.sageFaint : 'transparent' }]}
    >
      <Text style={[k.chipText, { color: color ?? (active ? c.fg : c.fg2) }]}>{label.toUpperCase()}</Text>
    </TouchableOpacity>
  );
}

export function Chips({ children }: { children: ReactNode }) {
  return <View style={k.chips}>{children}</View>;
}

/** Single- or multi-select over a fixed option list, rendered as chips. */
export function ChipSelect<T extends string | number>({ options, value, onChange, label }: {
  options: { value: T; label: string }[];
  value: T | T[];
  onChange: (next: T) => void;
  label?: string;
}) {
  const isOn = (v: T) => (Array.isArray(value) ? value.includes(v) : value === v);
  return (
    <View style={{ gap: 6 }}>
      {label ? <Mono>{label}</Mono> : null}
      <Chips>
        {options.map(o => <Chip key={String(o.value)} label={o.label} active={isOn(o.value)} onPress={() => onChange(o.value)} />)}
      </Chips>
    </View>
  );
}

export function DayPicker({ value, onChange, label }: { value: number[]; onChange: (days: number[]) => void; label?: string }) {
  return (
    <ChipSelect
      label={label}
      options={DAY_SHORT.map((d, i) => ({ value: i, label: d }))}
      value={value}
      onChange={d => onChange(value.includes(d) ? value.filter(x => x !== d) : [...value, d].sort((a, b) => a - b))}
    />
  );
}

type BtnVariant = 'primary' | 'ghost' | 'danger';

export function Btn({ label, onPress, variant = 'primary', disabled, busy, flex = 1, small }: {
  label: string; onPress: () => void; variant?: BtnVariant; disabled?: boolean; busy?: boolean; flex?: number; small?: boolean;
}) {
  const c = useThemeColors();
  const off = disabled || busy;
  const style = variant === 'primary'
    ? { backgroundColor: c.warm, borderColor: c.warm }
    : { backgroundColor: 'transparent', borderColor: variant === 'danger' ? c.danger : c.lineStrong };
  const color = variant === 'primary' ? c.ink : variant === 'danger' ? c.danger : c.fg2;
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      style={[k.btn, style, small ? { paddingHorizontal: 16, flex: undefined } : { flex }, { opacity: off ? 0.45 : 1 }]}
    >
      <Text style={[k.btnText, { color }]}>{busy ? 'SAVING...' : label.toUpperCase()}</Text>
    </TouchableOpacity>
  );
}

export function Actions({ children }: { children: ReactNode }) {
  return <View style={k.actions}>{children}</View>;
}

export function Field({ label, ...props }: TextInputProps & { label?: string }) {
  const c = useThemeColors();
  return (
    <View style={{ gap: 6, flex: 1 }}>
      {label ? <Mono>{label}</Mono> : null}
      <TextInput
        placeholderTextColor={c.fg4}
        {...props}
        style={[k.input, { backgroundColor: c.inkRaised, borderColor: c.lineStrong, color: c.fg }, props.multiline ? { height: 88, paddingTop: 12, textAlignVertical: 'top' } : null]}
      />
    </View>
  );
}

export function SearchBox(props: TextInputProps) {
  const c = useThemeColors();
  return (
    <TextInput
      placeholderTextColor={c.fg4}
      autoCapitalize="none"
      autoCorrect={false}
      {...props}
      style={[k.input, { backgroundColor: c.card, borderColor: c.lineStrong, color: c.fg }]}
    />
  );
}

export function ToggleRow({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  const c = useThemeColors();
  return (
    <View style={[k.row, { minHeight: 48 }]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[k.meta, { color: c.fg, fontFamily: typography.sansMedium, fontSize: 14 }]}>{label}</Text>
        {hint ? <Text style={[k.meta, { color: c.fg3 }]}>{hint}</Text> : null}
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ false: c.cardHi, true: c.sage }}
        thumbColor="#FFFFFF"
        accessibilityLabel={label}
      />
    </View>
  );
}

export function Bar({ value, fill }: { value: number; fill?: string }) {
  const c = useThemeColors();
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: c.line, overflow: 'hidden' }}>
      <View style={{ height: 6, width: `${Math.min(Math.max(value, 0), 1) * 100}%`, backgroundColor: fill ?? c.sage }} />
    </View>
  );
}

export function Stat({ label, value, hint, color }: { label: string; value: string; hint?: string; color?: string }) {
  const c = useThemeColors();
  return (
    <View style={[k.stat, { backgroundColor: c.card, borderColor: c.line }]}>
      <Mono>{label}</Mono>
      <Text style={[k.statValue, { color: color ?? c.fg }]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      {hint ? <Text style={[k.meta, { color: c.fg3, fontSize: 12 }]} numberOfLines={1}>{hint}</Text> : null}
    </View>
  );
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <View style={k.statGrid}>{children}</View>;
}

export function CallBtn({ phone, name }: { phone?: string; name?: string }) {
  const c = useThemeColors();
  if (!phone) return null;
  return (
    <TouchableOpacity onPress={() => Linking.openURL(`tel:${phone}`)} style={k.call} accessibilityLabel={`Call ${name ?? ''}`.trim()}>
      <Phone size={16} color={c.info} strokeWidth={1.5} />
    </TouchableOpacity>
  );
}

export function KV({ label, value }: { label: string; value: ReactNode }) {
  const c = useThemeColors();
  return (
    <View style={[k.row, { alignItems: 'flex-start' }]}>
      <Mono color={c.fg4}>{label.toUpperCase()}</Mono>
      <Text style={[k.meta, { color: c.fg, flexShrink: 1, textAlign: 'right' }]}>{value}</Text>
    </View>
  );
}

/** Full-height bottom sheet for create/edit forms. */
export function Sheet({ visible, title, onClose, children, footer }: {
  visible: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode;
}) {
  const c = useThemeColors();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={() => { if (!dismissTopDialog()) onClose(); }} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={[k.scrim, { backgroundColor: 'rgba(14,13,11,0.45)' }]}>
        <View style={[k.sheet, { backgroundColor: c.ink, borderColor: c.line, marginTop: insets.top + spacing[6] }]}>
          <View style={[k.sheetHead, { borderBottomColor: c.line }]}>
            <Text style={[k.sheetTitle, { color: c.fg }]} numberOfLines={1}>{title}</Text>
            <TouchableOpacity onPress={onClose} style={k.call} accessibilityLabel="Close">
              <X size={20} color={c.fg2} strokeWidth={1.5} />
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={k.sheetBody} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
          {footer ? (
            <View style={[k.sheetFoot, { borderTopColor: c.line, paddingBottom: spacing[3] + insets.bottom }]}>{footer}</View>
          ) : null}
        </View>
      </KeyboardAvoidingView>
      {/* Dialogs raised while this sheet is open draw inside its window — see AppDialog. */}
      <DialogHost inline />
    </Modal>
  );
}

export const listStyle = { padding: spacing[5], gap: spacing[3], paddingBottom: spacing[10] } as const;

const k = StyleSheet.create({
  mono:       { fontFamily: typography.mono, fontSize: 10, letterSpacing: 0.8, flexShrink: 1 },
  note:       { fontFamily: typography.sans, fontSize: 14, textAlign: 'center', marginTop: spacing[4] },
  card:       { borderWidth: 1, borderRadius: radii.md, padding: spacing[4], gap: 6 },
  row:        { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  title:      { fontFamily: typography.sansSemiBold, fontSize: 16, flexShrink: 1 },
  meta:       { fontFamily: typography.sans, fontSize: 13 },
  chips:      { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip:       { borderWidth: 1, borderRadius: radii.pill, paddingHorizontal: 14, minHeight: 44, justifyContent: 'center' },
  chipText:   { fontFamily: typography.mono, fontSize: 11, letterSpacing: 0.8 },
  btn:        { borderWidth: 1, borderRadius: radii.pill, minHeight: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  btnText:    { fontFamily: typography.sansSemiBold, fontSize: 12, letterSpacing: 0.6 },
  actions:    { flexDirection: 'row', gap: 10, marginTop: spacing[2] },
  input:      { borderWidth: 1, borderRadius: radii.sm, paddingHorizontal: spacing[3], height: 48, fontFamily: typography.sans, fontSize: 14 },
  stat:       { borderWidth: 1, borderRadius: radii.md, padding: spacing[3], gap: 4, flexGrow: 1, flexBasis: '45%' },
  statValue:  { fontFamily: typography.sansSemiBold, fontSize: 22 },
  statGrid:   { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[3] },
  call:       { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  scrim:      { flex: 1, justifyContent: 'flex-end' },
  sheet:      { flex: 1, borderTopLeftRadius: radii.lg, borderTopRightRadius: radii.lg, borderWidth: 1, overflow: 'hidden' },
  sheetHead:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: spacing[5], paddingRight: spacing[2], paddingVertical: spacing[2], borderBottomWidth: 1 },
  sheetTitle: { fontFamily: typography.sansSemiBold, fontSize: 18, flexShrink: 1 },
  sheetBody:  { padding: spacing[5], gap: spacing[4], paddingBottom: spacing[8] },
  sheetFoot:  { flexDirection: 'row', gap: 10, paddingHorizontal: spacing[5], paddingTop: spacing[3], borderTopWidth: 1 },
});
