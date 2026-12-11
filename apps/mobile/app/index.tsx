import { useEffect, useMemo, useRef } from 'react';
import { View, Text, Animated, StyleSheet, Platform } from 'react-native';
import { useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import auth from '@react-native-firebase/auth';
import firestore from '@react-native-firebase/firestore';
import { typography } from '@pc/tokens';
import { useThemeColors } from '../theme';
import BrandLogo from '../components/BrandLogo';
import { cacheRole, resolveRoles } from '../lib/role';

const KEY_ONBOARDING = '@pc/onboarding';
const KEY_ROLE       = '@pc/role';

// Firestore reads reject when offline with no cache, but a slow/flaky link could
// otherwise leave the splash spinning — bound each network-dependent step so the
// router always reaches a decision (the cached-role fast path above needs no
// network at all).
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('Routing timed out.')), ms)),
  ]);
}

export default function Index() {
  const router   = useRouter();
  const c        = useThemeColors();
  const fadeAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    // Opacity is native-driver compatible — keeps the fade off the JS thread,
    // which is busy with auth + Firestore routing during this exact window.
    Animated.timing(fadeAnim, { toValue: 1, duration: 300, useNativeDriver: true }).start();

    if (Platform.OS === 'web') return;

    let retry: ReturnType<typeof setTimeout> | undefined;

    // The role is read once and cached; a signed-in person is never sent back
    // to sign-in or onboarding just because there is no network right now.
    async function route(user: NonNullable<ReturnType<typeof auth>['currentUser']>) {
      try {
        const [cachedOnboarding, cachedRole] = await Promise.all([
          AsyncStorage.getItem(KEY_ONBOARDING),
          AsyncStorage.getItem(KEY_ROLE),
        ]);

        if (cachedOnboarding === 'done' && cachedRole) {
          routeByRole(cachedRole);
          return;
        }

        // Fresh install or cleared storage: staff are identified by admins/{uid} or workers/{uid}.
        const roles = await withTimeout(resolveRoles(user.uid), 6000);
        const staffRole = roles[0];
        if (staffRole !== 'customer') {
          await cacheRole(staffRole, roles);
          routeByRole(staffRole);
          return;
        }

        const snap = await withTimeout(firestore().collection('customers').doc(user.uid).get(), 6000);
        if (snap.exists()) {
          const data = snap.data()!;
          if (data.onboardingComplete === true) {
            const role = (data.role as string) || 'customer';
            await Promise.all([
              AsyncStorage.setItem(KEY_ONBOARDING, 'done'),
              AsyncStorage.setItem(KEY_ROLE, role),
            ]);
            routeByRole(role);
            return;
          }
        }
        router.replace('/(onboarding)/name');
      } catch {
        // Couldn't read the role (offline with an empty cache): keep the splash
        // up and try again, rather than misrouting staff into customer onboarding.
        retry = setTimeout(() => { void route(user); }, 4000);
      }
    }

    const unsubscribe = auth().onAuthStateChanged(user => {
      if (retry) clearTimeout(retry);
      if (!user) { router.replace('/(auth)/login'); return; }
      void route(user);
    });

    return () => { unsubscribe(); if (retry) clearTimeout(retry); };
  }, []);

  function routeByRole(role: string) {
    if (role === 'admin') router.replace('/(admin)/(tabs)');
    else router.replace(role === 'worker' ? '/(worker)/(tabs)' : '/(customer)/(tabs)');
  }

  const s = useMemo(() => StyleSheet.create({
    root: { flex: 1, backgroundColor: c.ink, alignItems: 'center', justifyContent: 'center' },
    webNotice: { fontFamily: typography.sans, fontSize: 13, color: c.fg3, letterSpacing: 0.2 },
  }), [c]);

  if (Platform.OS === 'web') {
    return (
      <View style={[s.root, { gap: 16 }]}>
        <BrandLogo size="sm" />
        <Text style={s.webNotice}>Download the iOS or Android app to continue.</Text>
      </View>
    );
  }

  return (
    <View style={s.root}>
      <Animated.View style={{ alignItems: 'center', gap: 12, opacity: fadeAnim }}>
        <BrandLogo size="sm" />
      </Animated.View>
    </View>
  );
}
