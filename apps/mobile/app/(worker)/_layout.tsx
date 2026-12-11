import { useEffect, useState } from 'react';
import { Stack, useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useThemeColors } from '../../theme';

export default function WorkerStackLayout() {
  const [checked, setChecked] = useState(false);
  const router = useRouter();
  const c = useThemeColors();

  useEffect(() => {
    AsyncStorage.getItem('@pc/role').then(role => {
      // Not (or no longer) cached as a worker: re-run role resolution at the
      // root instead of guessing — it reads workers/{uid} and routes correctly.
      if (role !== 'worker') router.replace('/');
      else setChecked(true);
    });
  }, [router]);

  if (!checked) return null;

  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.ink } }}>
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="tower-detail" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="notifications" options={{ animation: 'slide_from_right' }} />
    </Stack>
  );
}
