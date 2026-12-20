import { useState } from 'react';
import { View, Text, type ColorValue } from 'react-native';
import { Tabs } from 'expo-router';
import { Briefcase, CalendarDays, User } from 'lucide-react-native';
import { layout, typography } from '@pc/tokens';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFCM } from '../../../hooks/useFCM';
import InAppBanner from '../../../components/InAppBanner';
import { sun } from '../../../theme/worker';

type IconType = typeof Briefcase;

// Labelled tabs (EN + हिंदी): an icon alone is guesswork for a new worker.
function TabIcon({ Icon, color, focused, en, hi }: { Icon: IconType; color: ColorValue; focused: boolean; en: string; hi: string }) {
  return (
    <View style={{ alignItems: 'center', gap: 2, minWidth: 88 }}>
      <Icon size={24} color={color} strokeWidth={focused ? 2.25 : 1.75} />
      <Text style={{ fontFamily: focused ? typography.sansBold : typography.sansMedium, fontSize: 13, color }}>{en}</Text>
      <Text style={{ fontFamily: typography.sans, fontSize: 11, color }}>{hi}</Text>
    </View>
  );
}

export default function WorkerTabsLayout() {
  const insets = useSafeAreaInsets();

  const [banner, setBanner] = useState<{ title: string; body: string } | null>(null);

  useFCM('workers', (title, body) => setBanner({ title, body }));

  return (
    <View style={{ flex: 1 }}>
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarShowLabel: false,
          tabBarStyle: {
            backgroundColor: sun.card,
            borderTopColor: sun.hairline,
            borderTopWidth: 1,
            height: layout.bottomTab + 8 + Math.max(insets.bottom - 6, 0),
            paddingBottom: Math.max(insets.bottom, 10),
            paddingTop: 10,
          },
          tabBarActiveTintColor: sun.sage,
          tabBarInactiveTintColor: sun.textSec,
        }}
      >
        <Tabs.Screen name="index"
          options={{ title: 'Jobs', tabBarAccessibilityLabel: 'Jobs', tabBarIcon: ({ color, focused }) => (
            <TabIcon Icon={Briefcase} color={color} focused={focused} en="Jobs" hi="काम" />
          )}} />
        <Tabs.Screen name="history"
          options={{ title: 'History', tabBarAccessibilityLabel: 'History', tabBarIcon: ({ color, focused }) => (
            <TabIcon Icon={CalendarDays} color={color} focused={focused} en="History" hi="इतिहास" />
          )}} />
        <Tabs.Screen name="profile"
          options={{ title: 'Profile', tabBarAccessibilityLabel: 'Profile', tabBarIcon: ({ color, focused }) => (
            <TabIcon Icon={User} color={color} focused={focused} en="Profile" hi="प्रोफ़ाइल" />
          )}} />
      </Tabs>

      {banner && (
        <InAppBanner
          title={banner.title}
          body={banner.body}
          onDismiss={() => setBanner(null)}
        />
      )}
    </View>
  );
}
