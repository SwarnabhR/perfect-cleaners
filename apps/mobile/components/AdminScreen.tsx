import type { ReactNode } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { signOutEverywhere, signOutMessage } from '../lib/authFlow';
import { useConnectivity } from '../lib/connectivity';
import { LogOut } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { typography, spacing } from '@pc/tokens';
import { useThemeColors } from '../theme';
import OfflineStrip from './OfflineStrip';
import { showDialog } from './AppDialog';
import BackButton from './BackButton';

interface Props {
  eyebrow: string;
  title: string;
  children?: ReactNode;
  /** Stack screens show a back button in place of sign-out. */
  back?: boolean;
  /** Optional control on the right of the bar (e.g. an add button) for stack screens. */
  right?: ReactNode;
}

/** Shared frame for admin tab screens: safe-area top bar with title and sign-out. */
export default function AdminScreen({ eyebrow, title, children, back, right }: Props) {
  const c = useThemeColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { pending } = useConnectivity();

  // A bare icon in the corner is easy to hit by accident; confirm first, as the
  // worker profile's sign-out already does.
  function signOut() {
    const leave = async () => {
      await signOutEverywhere();
      await AsyncStorage.multiRemove(['@pc/role', '@pc/onboarding']);
      router.replace('/(auth)/login');
    };
    showDialog('Sign out', signOutMessage('Sign out of the admin app on this phone?', pending), [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => { void leave(); } },
    ]);
  }

  return (
    <View style={[s.root, { backgroundColor: c.ink }]}>
      <View style={[s.bar, { paddingTop: insets.top + spacing[3] }]}>
        <View style={s.left}>
          {back ? <BackButton /> : null}
          <View style={{ flexShrink: 1 }}>
            <Text style={[s.eyebrow, { color: c.fg3 }]}>{eyebrow}</Text>
            <Text style={[s.title, { color: c.fg }]} numberOfLines={1}>{title}</Text>
          </View>
        </View>
        {back ? (right ?? null) : (
          <TouchableOpacity onPress={signOut} hitSlop={12} accessibilityLabel="Sign out" style={s.signOut}>
            <LogOut size={20} color={c.fg3} strokeWidth={1.5} />
          </TouchableOpacity>
        )}
      </View>
      <OfflineStrip />
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  root:    { flex: 1 },
  bar:     { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', paddingHorizontal: spacing[5], paddingBottom: spacing[3] },
  left:    { flexDirection: 'row', alignItems: 'flex-end', gap: spacing[3], flexShrink: 1 },
  eyebrow: { fontFamily: typography.mono, fontSize: 10, letterSpacing: 1.2 },
  title:   { fontFamily: typography.sansSemiBold, fontSize: 22, marginTop: 2 },
  signOut: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
