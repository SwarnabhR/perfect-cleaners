import { useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, ScrollView, StyleSheet } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import firestore from '@react-native-firebase/firestore';
import {
  LayoutDashboard, AlertTriangle, Radio, ClipboardList, Building2, IndianRupee,
  HardHat, MessageSquare, Activity, Settings, Contact, ChevronRight,
} from 'lucide-react-native';
import { typography, spacing, radii } from '@pc/tokens';
import AdminScreen from '../../../components/AdminScreen';
import RoleSwitcher from '../../../components/RoleSwitcher';
import { Mono } from '../../../components/admin/kit';
import { useThemeColors } from '../../../theme';
import { CRON_TASKS, cronHealthState, type CronHealthLike } from '../../../lib/cron-tasks';

type IconType = typeof Activity;
interface Item { href: Href; label: string; hint: string; Icon: IconType; badge?: number }

export default function MoreScreen() {
  const c = useThemeColors();
  const router = useRouter();
  const [cronIssues, setCronIssues] = useState(0);
  const [openIssues, setOpenIssues] = useState(0);

  useEffect(() => firestore().collection('cronHealth').onSnapshot(
    snap => {
      const byId = new Map(snap.docs.map(d => [d.id, d.data() as CronHealthLike]));
      setCronIssues(CRON_TASKS.filter(t => cronHealthState(t, byId.get(t)) !== 'healthy').length);
    },
    () => {},
  ), []);

  useEffect(() => firestore().collection('workerIssues').orderBy('createdAt', 'desc').limit(100).onSnapshot(
    snap => setOpenIssues(snap.docs.filter(d => d.data().status !== 'resolved').length),
    () => {},
  ), []);

  const groups: { title: string; items: Item[] }[] = [
    {
      title: 'OVERVIEW',
      items: [
        { href: '/(admin)/dashboard', label: 'Dashboard', hint: 'Members, sessions, income', Icon: LayoutDashboard },
        { href: '/(admin)/operations', label: 'Needs attention', hint: 'Everything waiting on a person', Icon: AlertTriangle, badge: openIssues + cronIssues },
      ],
    },
    {
      title: 'OPERATIONS',
      items: [
        { href: '/(admin)/live', label: 'Live cleaning board', hint: 'Every open car, all towers', Icon: Radio },
        { href: '/(admin)/logs', label: 'Cleaning logs', hint: 'Completed cleans by worker', Icon: ClipboardList },
        { href: '/(admin)/system-health', label: 'System health', hint: 'Automated jobs', Icon: Activity, badge: cronIssues },
      ],
    },
    {
      title: 'SETUP',
      items: [
        { href: '/(admin)/societies', label: 'Societies', hint: 'Towers, contacts, tower rosters', Icon: Building2 },
        { href: '/(admin)/tower-pricing', label: 'Tower pricing', hint: 'Tiers, days, time, parking levels', Icon: IndianRupee },
        { href: '/(admin)/workers', label: 'Workers', hint: 'Add, edit, assign societies', Icon: HardHat },
      ],
    },
    {
      title: 'RECORDS',
      items: [
        { href: '/(admin)/notifications', label: 'SMS history', hint: 'Every message sent', Icon: MessageSquare },
        { href: '/(admin)/customers', label: 'Booking customers', hint: 'App accounts and bookings', Icon: Contact },
        { href: '/(admin)/settings', label: 'Settings', hint: 'Business and defaults', Icon: Settings },
      ],
    },
  ];

  return (
    <AdminScreen eyebrow="[ADMIN] [05]" title="More">
      <ScrollView contentContainerStyle={s.list}>
        <RoleSwitcher current="admin" />
        {groups.map(g => (
          <View key={g.title} style={{ gap: spacing[2] }}>
            <Mono>{g.title}</Mono>
            <View style={[s.group, { backgroundColor: c.card, borderColor: c.line }]}>
              {g.items.map((it, i) => (
                <TouchableOpacity
                  key={it.label}
                  onPress={() => router.push(it.href)}
                  activeOpacity={0.75}
                  style={[s.row, i > 0 && { borderTopWidth: 1, borderTopColor: c.line }]}
                  accessibilityRole="button"
                  accessibilityLabel={it.label}
                >
                  <it.Icon size={20} color={c.fg2} strokeWidth={1.5} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[s.label, { color: c.fg }]}>{it.label}</Text>
                    <Text style={[s.hint, { color: c.fg3 }]}>{it.hint}</Text>
                  </View>
                  {it.badge ? (
                    <View style={[s.badge, { backgroundColor: c.danger }]}>
                      <Text style={s.badgeText}>{it.badge}</Text>
                    </View>
                  ) : null}
                  <ChevronRight size={18} color={c.fg4} strokeWidth={1.5} />
                </TouchableOpacity>
              ))}
            </View>
          </View>
        ))}
      </ScrollView>
    </AdminScreen>
  );
}

const s = StyleSheet.create({
  list:      { padding: spacing[5], gap: spacing[5], paddingBottom: spacing[10] },
  group:     { borderWidth: 1, borderRadius: radii.md, overflow: 'hidden' },
  row:       { flexDirection: 'row', alignItems: 'center', gap: spacing[3], paddingHorizontal: spacing[4], minHeight: 64, paddingVertical: spacing[3] },
  label:     { fontFamily: typography.sansMedium, fontSize: 15 },
  hint:      { fontFamily: typography.sans, fontSize: 12 },
  badge:     { minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontFamily: typography.sansSemiBold, fontSize: 11, color: '#FFFFFF' },
});
