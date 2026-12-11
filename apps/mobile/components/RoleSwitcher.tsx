import { useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import auth from '@react-native-firebase/auth';
import { typography, spacing, radii } from '@pc/tokens';
import { useThemeColors } from '../theme';
import {
  KEY_ONBOARDING, ROLE_HOME, cacheRole, cachedRoles, resolveRoles, type StaffRole,
} from '../lib/role';

const LABEL: Record<StaffRole, string> = { admin: 'ADMIN', worker: 'WORKER', customer: 'CUSTOMER' };

/**
 * "View as" switch for accounts that hold more than one role (e.g. an owner
 * who is also a worker and a customer). Renders nothing for single-role users.
 */
export default function RoleSwitcher({ current }: { current: StaffRole }) {
  const c = useThemeColors();
  const router = useRouter();
  const [roles, setRoles] = useState<StaffRole[]>([]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const cached = await cachedRoles();
      if (cached && alive) setRoles(cached);
      const uid = auth().currentUser?.uid;
      if (!uid) return;
      // Refresh in the background so a role granted or removed shows up.
      const fresh = await resolveRoles(uid).catch(() => null);
      if (fresh && alive) {
        setRoles(fresh);
        await AsyncStorage.setItem('@pc/roles', JSON.stringify(fresh));
      }
    })();
    return () => { alive = false; };
  }, []);

  if (roles.length < 2) return null;

  async function switchTo(role: StaffRole) {
    if (role === current) return;
    await cacheRole(role, roles);
    // The customer area expects onboarding to be finished before it opens.
    if (role === 'customer') await AsyncStorage.setItem(KEY_ONBOARDING, 'done');
    router.replace(ROLE_HOME[role]);
  }

  return (
    <View style={[s.wrap, { borderColor: c.line, backgroundColor: c.card }]}>
      <Text style={[s.label, { color: c.fg3 }]}>VIEW AS</Text>
      <View style={s.row}>
        {roles.map(role => {
          const active = role === current;
          return (
            <TouchableOpacity
              key={role}
              onPress={() => { void switchTo(role); }}
              disabled={active}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[s.chip, { borderColor: active ? c.sage : c.lineStrong, backgroundColor: active ? c.sage : 'transparent' }]}
            >
              <Text style={[s.chipText, { color: active ? c.sageInk : c.fg }]}>{LABEL[role]}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap:     { borderWidth: 1, borderRadius: radii.md, padding: spacing[4], gap: spacing[3] },
  label:    { fontFamily: typography.mono, fontSize: 10, letterSpacing: 1.2 },
  row:      { flexDirection: 'row', gap: spacing[2] },
  chip:     { flex: 1, minHeight: 44, borderWidth: 1, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center' },
  chipText: { fontFamily: typography.sansSemiBold, fontSize: 12, letterSpacing: 0.8 },
});
