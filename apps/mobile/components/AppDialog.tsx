import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Modal, Pressable, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { typography, spacing, radii } from '@pc/tokens';
import { useThemeColors } from '../theme';

/**
 * In-app replacement for React Native's Alert.alert: same call shape, but drawn
 * in the app's own card / pill-button styling instead of the OS dialog.
 *
 *   showDialog('Sign out', 'Are you sure?', [
 *     { text: 'Cancel', style: 'cancel' },
 *     { text: 'Sign out', style: 'destructive', onPress: signOut },
 *   ]);
 *
 * Callable from anywhere (event handlers, async code, non-component modules).
 * Requests queue, so a second dialog waits for the first to close. Requires
 * <DialogHost /> to be mounted once near the root (app/_layout.tsx).
 */

export interface DialogButton {
  text: string;
  style?: 'default' | 'cancel' | 'destructive';
  onPress?: () => void;
}

interface DialogRequest {
  id: number;
  title: string;
  message?: string;
  buttons: DialogButton[];
  /** Custom body (e.g. the time picker) drawn in place of message + buttons. */
  render?: (close: () => void) => ReactNode;
  /** Called when a custom dialog is dismissed by back / backdrop tap. */
  onDismiss?: () => void;
}

let nextId = 1;
let queue: DialogRequest[] = [];
const listeners = new Set<(q: DialogRequest[]) => void>();

function emit() {
  listeners.forEach(l => l(queue));
}

export function showDialog(title: string, message?: string, buttons?: DialogButton[]): void {
  queue = [...queue, { id: nextId++, title, message, buttons: buttons?.length ? buttons : [{ text: 'OK' }] }];
  emit();
}

/**
 * A dialog with custom content, drawn by the same host stack as showDialog so
 * it appears above bottom sheets too. `render` gets a close() to call when done.
 */
export function showCustomDialog(title: string, render: (close: () => void) => ReactNode, onDismiss?: () => void): void {
  queue = [...queue, { id: nextId++, title, buttons: [], render, onDismiss }];
  emit();
}

function closeCurrent(id: number) {
  queue = queue.filter(r => r.id !== id);
  emit();
}

// Hosts stack: the root host plus one per open bottom sheet. Only the newest
// renders. On Android a dialog Modal opened over a sheet's Modal was drawn
// BEHIND it — invisible, yet holding focus, so the sheet looked frozen — so
// a sheet hosts its own dialogs inline, inside its window.
let hostSeq = 0;
let hosts: number[] = [];
const hostListeners = new Set<() => void>();
const emitHosts = () => hostListeners.forEach(l => l());

/** For a sheet's back button: closes the open dialog (as Cancel would) instead of the sheet. */
export function dismissTopDialog(): boolean {
  const current = queue[0];
  if (!current) return false;
  if (current.render) { closeCurrent(current.id); current.onDismiss?.(); return true; }
  const btn = current.buttons.find(b => b.style === 'cancel') ?? (current.buttons.length === 1 ? current.buttons[0] : undefined);
  if (btn) { closeCurrent(current.id); btn.onPress?.(); }
  return true; // a dialog without a cancel button swallows back, like a native alert
}

export function DialogHost({ inline = false }: { inline?: boolean }) {
  const c = useThemeColors();
  const [items, setItems] = useState<DialogRequest[]>(queue);
  const scale = useRef(new Animated.Value(0.96)).current;
  const [myId] = useState(() => ++hostSeq);
  const [isTop, setIsTop] = useState(false);

  useEffect(() => {
    listeners.add(setItems);
    return () => { listeners.delete(setItems); };
  }, []);

  useEffect(() => {
    const update = () => setIsTop(hosts[hosts.length - 1] === myId);
    hostListeners.add(update);
    hosts = [...hosts, myId];
    emitHosts();
    return () => {
      hosts = hosts.filter(h => h !== myId);
      hostListeners.delete(update);
      emitHosts();
    };
  }, [myId]);

  const current = isTop ? items[0] : undefined;

  useEffect(() => {
    if (!current) return;
    scale.setValue(0.96);
    Animated.spring(scale, { toValue: 1, useNativeDriver: true, tension: 140, friction: 12 }).start();
  }, [current?.id, scale]);

  if (!current) return null;
  const currentId = current.id;

  function press(btn: DialogButton) {
    closeCurrent(currentId);
    btn.onPress?.();
  }

  // Android back / outside tap behave like a native alert: they act as the
  // cancel button, or acknowledge a single-button notice.
  const cancelBtn = current.buttons.find(b => b.style === 'cancel');
  const dismissBtn = cancelBtn ?? (current.buttons.length === 1 ? current.buttons[0] : undefined);
  const dismiss = () => {
    if (current.render) { closeCurrent(currentId); current.onDismiss?.(); return; }
    if (dismissBtn) press(dismissBtn);
  };

  const stacked = current.buttons.length > 2;

  const body = (
      <Pressable style={[s.backdrop, inline && StyleSheet.absoluteFill]} onPress={dismiss} accessible={false}>
        <Animated.View style={{ transform: [{ scale }], width: '100%', alignItems: 'center' }}>
          {/* Inner Pressable swallows taps so touching the card doesn't dismiss it. */}
          <Pressable
            style={[s.card, { backgroundColor: c.ink, borderColor: c.line }]}
            onPress={() => {}}
            accessibilityViewIsModal
            accessibilityRole="alert"
          >
            <Text style={[s.title, { color: c.fg }]}>{current.title}</Text>
            {current.message ? <Text style={[s.message, { color: c.fg2 }]}>{current.message}</Text> : null}
            {current.render ? current.render(() => closeCurrent(currentId)) : null}

            {current.render ? null : <View style={[s.actions, stacked && s.actionsStacked]}>
              {current.buttons.map((btn, i) => {
                const kind = btn.style === 'cancel' ? 'cancel' : btn.style === 'destructive' ? 'destructive' : 'primary';
                return (
                  <TouchableOpacity
                    key={`${current.id}-${i}`}
                    onPress={() => press(btn)}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    style={[
                      s.btn,
                      !stacked && s.btnFlex,
                      kind === 'primary' && { backgroundColor: c.warm, borderColor: c.warm },
                      kind === 'cancel' && { borderColor: c.lineStrong },
                      kind === 'destructive' && { backgroundColor: c.danger, borderColor: c.danger },
                    ]}
                  >
                    <Text
                      style={[
                        s.btnText,
                        { color: kind === 'primary' ? c.ink : kind === 'destructive' ? '#fff' : c.fg2 },
                      ]}
                      numberOfLines={1}
                    >
                      {btn.text.toUpperCase()}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>}
          </Pressable>
        </Animated.View>
      </Pressable>
  );

  // Inline: drawn over the sheet inside its own window; the sheet's
  // onRequestClose routes Android back through dismissTopDialog().
  if (inline) return <View style={[StyleSheet.absoluteFill, { zIndex: 1000, elevation: 1000 }]}>{body}</View>;

  return (
    <Modal transparent visible animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={dismiss}>
      {body}
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop:       { flex: 1, backgroundColor: 'rgba(14,13,11,0.45)', alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing[5] },
  card:           { width: '100%', maxWidth: 420, borderWidth: 1, borderRadius: radii.lg, padding: spacing[6], gap: spacing[3] },
  title:          { fontFamily: typography.sansSemiBold, fontSize: 18, letterSpacing: -0.2 },
  message:        { fontFamily: typography.sans, fontSize: 14, lineHeight: 21 },
  actions:        { flexDirection: 'row', gap: 10, marginTop: spacing[3] },
  actionsStacked: { flexDirection: 'column' },
  btn:            { minHeight: 44, borderWidth: 1, borderRadius: radii.pill, paddingHorizontal: spacing[4], alignItems: 'center', justifyContent: 'center' },
  btnFlex:        { flex: 1 },
  btnText:        { fontFamily: typography.sansSemiBold, fontSize: 12, letterSpacing: 0.6 },
});
