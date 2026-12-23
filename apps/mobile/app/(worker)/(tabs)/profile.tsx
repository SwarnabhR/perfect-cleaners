import { useEffect, useRef, useState } from 'react';
import { ScrollView, View, Text, TextInput, TouchableOpacity, StyleSheet, ActivityIndicator, Linking } from 'react-native';
import { showDialog } from '../../../components/AppDialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Bell, Shield, HelpCircle, Star, CalendarDays, MessageCircle, FileText } from 'lucide-react-native';
import auth from '@react-native-firebase/auth';
import { signOutEverywhere, signOutMessage } from '../../../lib/authFlow';
import firestore from '@react-native-firebase/firestore';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Worker } from '@pc/firebase';
import { typography, spacing, radii } from '@pc/tokens';
import { useThemeColors } from '../../../theme';
import { useSharedStyles } from '../../../theme/sharedStyles';
import TabTopBar from '../../../components/TabTopBar';
import RoleSwitcher from '../../../components/RoleSwitcher';
import SignInMethods from '../../../components/SignInMethods';
import { Group, Row } from '../../../components/RowGroup';
import { WEB_API_URL } from '../../../lib/webApi';
import { useConnectivity } from '../../../lib/connectivity';

export default function WorkerProfileTab() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const c      = useThemeColors();
  const ss     = useSharedStyles();

  const [worker,  setWorker]  = useState<Worker | null>(null);
  const [loading, setLoading] = useState(true);

  const uid = auth().currentUser?.uid;

  useEffect(() => {
    if (!uid) return;
    return firestore()
      .collection('workers')
      .doc(uid)
      .onSnapshot(snap => {
        if (snap.exists()) setWorker(snap.data() as Worker);
        setLoading(false);
      }, () => setLoading(false));
  }, [uid]);

  // Seed the form once from the live profile; later snapshots (e.g. the duty
  // toggle) must not overwrite what the worker is typing.
  const [nameDraft,  setNameDraft]  = useState('');
  const [emailDraft, setEmailDraft] = useState('');
  const [saved,      setSaved]      = useState(false);
  const seeded = useRef(false);
  useEffect(() => {
    if (!worker || seeded.current) return;
    seeded.current = true;
    setNameDraft(worker.name ?? '');
    setEmailDraft((worker as Worker & { email?: string }).email ?? '');
  }, [worker]);

  const { isOnline, pending } = useConnectivity();
  const canSave = Boolean(uid && nameDraft.trim()) && !saved;

  function handleSaveProfile() {
    if (!uid || !nameDraft.trim()) return;
    // Not awaited: offline, Firestore keeps the write in its on-device queue and
    // the promise only settles once the server has it — awaiting would leave
    // the button spinning until the worker is back in network.
    firestore().collection('workers').doc(uid)
      .update({ name: nameDraft.trim(), email: emailDraft.trim(), updatedAt: firestore.FieldValue.serverTimestamp() })
      .catch(err => {
        setSaved(false);
        showDialog('Could not save profile', err?.message ?? 'Please try again.');
      });
    setSaved(true);
  }

  async function handleSignOut() {
    showDialog('Sign out', signOutMessage('Are you sure you want to sign out?', pending), [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign Out',
        style: 'destructive',
        onPress: async () => {
          try {
            await AsyncStorage.multiRemove(['@pc/onboarding', '@pc/role', '@pc/profile']);
            await signOutEverywhere();
            router.replace('/(auth)/login');
          } catch (err: any) {
            showDialog('Error', err?.message ?? 'Failed to sign out. Please try again.');
          }
        },
      },
    ]);
  }

  const name     = worker?.name ?? '—';
  const phone    = worker?.phone ?? auth().currentUser?.phoneNumber ?? '';
  const initials = name.split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase();
  const rating   = (worker?.rating  ?? 0).toFixed(1);
  const jobs     = worker?.totalJobs ?? 0;

  const fmtPhone = phone
    ? `+91 ${phone.replace('+91', '').slice(0, 5)} ${phone.replace('+91', '').slice(5)}`
    : '—';

  return (
    <ScrollView
      style={ss.screen}
      contentContainerStyle={{ paddingBottom: spacing[10] }}
      showsVerticalScrollIndicator={false}
    >
      <View style={{ paddingTop: insets.top }}>
        <TabTopBar />
      </View>

      {loading ? (
        <ActivityIndicator style={{ marginTop: 60 }} color={c.fg3} />
      ) : (
        <>
          <View style={{ paddingHorizontal: spacing[5], paddingBottom: spacing[4] }}>
            <RoleSwitcher current="worker" />
          </View>
          {/* Avatar + name */}
          <View style={s.avatarSection}>
            <View style={[s.avatar, { backgroundColor: c.sage }]}>
              <Text style={s.avatarInitials}>{initials || '?'}</Text>
            </View>
            <View style={s.nameBlock}>
              <Text style={ss.eyebrow}>[TECHNICIAN ACCOUNT]</Text>
              <Text style={[ss.pageTitle, { color: c.fg }]}>{name}</Text>
              <Text style={[s.phone, { color: c.fg2 }]}>{fmtPhone}</Text>
            </View>
          </View>

          {/* Rating + jobs badge */}
          <View style={s.ratingRow}>
            <View style={[s.ratingBadge, { backgroundColor: c.card, borderColor: c.line }]}>
              <Star size={13} color={c.gold ?? c.warm} strokeWidth={1.5} fill={c.gold ?? c.warm} />
              <Text style={[s.ratingText, { color: c.fg }]}>{rating}</Text>
              <Text style={[s.ratingCount, { color: c.fg3 }]}>· {jobs} {jobs === 1 ? 'job' : 'jobs'}</Text>
            </View>
          </View>

          {/* Edit profile — same fields the web worker portal lets a worker change
              (name, optional email); the rules allow nothing else on workers/{uid}. */}
          <View style={s.form}>
            <Text style={ss.eyebrow}>[EDIT PROFILE]</Text>
            <View style={ss.fieldArea}>
              <Text style={ss.fieldLabel}>Full name</Text>
              <TextInput
                value={nameDraft}
                onChangeText={t => { setNameDraft(t); setSaved(false); }}
                placeholder="Your name"
                placeholderTextColor={c.fg4}
                style={ss.formInput}
                autoCapitalize="words"
              />
            </View>
            <View style={ss.fieldArea}>
              <Text style={ss.fieldLabel}>Email (optional)</Text>
              <TextInput
                value={emailDraft}
                onChangeText={t => { setEmailDraft(t); setSaved(false); }}
                placeholder="you@example.com"
                placeholderTextColor={c.fg4}
                style={ss.formInput}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
              />
            </View>
            <TouchableOpacity
              style={[ss.primaryBtn, !canSave && ss.primaryBtnOff]}
              activeOpacity={0.85}
              disabled={!canSave}
              onPress={handleSaveProfile}
            >
              <Text style={ss.primaryBtnText}>{saved ? 'SAVED' : 'SAVE PROFILE'}</Text>
            </TouchableOpacity>
            {saved && !isOnline && (
              <Text style={[s.formNote, { color: c.fg3 }]}>Saved on this phone. It will sync when you are back online.</Text>
            )}
          </View>

          <View style={{ paddingHorizontal: spacing[5], marginBottom: spacing[4] }}>
            <SignInMethods username={worker?.username} />
          </View>

          <Group header="Account">
            <Row icon={<Bell     size={16} color={c.sageInk} strokeWidth={1.5} />} title="Notifications" onPress={() => router.push('/(worker)/notifications')} />
            <Row icon={<CalendarDays size={16} color={c.sageInk} strokeWidth={1.5} />} title="Calendar & my cleans" isLast onPress={() => router.push('/(worker)/(tabs)/history')} />
          </Group>

          {/* Same workplace-privacy notice the web worker profile shows. */}
          <View style={[s.notice, { backgroundColor: c.card, borderColor: c.line }]}>
            <Text style={ss.eyebrow}>[WORKPLACE PRIVACY]</Text>
            <Text style={[s.noticeText, { color: c.fg2 }]}>
              Customer details are provided only to complete your assigned cleaning work. Do not save, share, or contact residents outside an active job. Report incorrect details or access issues to Operations.
            </Text>
          </View>

          <Group header="Support">
            <Row icon={<MessageCircle size={16} color={c.sageInk} strokeWidth={1.5} />} title="Raise a complaint" onPress={() => Linking.openURL('mailto:hello@perfectcleaners.in?subject=Worker%20Complaint')} />
            <Row icon={<HelpCircle size={16} color={c.sageInk} strokeWidth={1.5} />} title="Help & Support" onPress={() => Linking.openURL(`${WEB_API_URL}/contact`)} />
            <Row icon={<Shield   size={16} color={c.sageInk} strokeWidth={1.5} />} title="Privacy Policy" onPress={() => Linking.openURL(`${WEB_API_URL}/privacy`)} />
            <Row icon={<FileText size={16} color={c.sageInk} strokeWidth={1.5} />} title="Terms of Service" isLast onPress={() => Linking.openURL(`${WEB_API_URL}/terms`)} />
          </Group>

          <View style={s.signOutWrap}>
            <TouchableOpacity style={ss.ghostBtn} activeOpacity={0.75} onPress={handleSignOut}>
              <Text style={ss.ghostBtnText}>Sign Out</Text>
            </TouchableOpacity>
          </View>
        </>
      )}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  avatarSection: { flexDirection: 'row', alignItems: 'center', gap: spacing[4], paddingHorizontal: spacing[5], paddingBottom: spacing[4] },
  avatar:        { width: 64, height: 64, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  avatarInitials:{ fontFamily: typography.sansSemiBold, fontSize: 22, color: '#fff' },
  nameBlock:     { flex: 1, gap: 2 },
  phone:         { fontFamily: typography.sans, fontSize: 13 },
  ratingRow:     { paddingHorizontal: spacing[5], marginBottom: spacing[2] },
  ratingBadge:   { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', borderWidth: 1, borderRadius: radii.pill, paddingHorizontal: 12, paddingVertical: 6 },
  ratingText:    { fontFamily: typography.sansSemiBold, fontSize: 14 },
  ratingCount:   { fontFamily: typography.mono, fontSize: 10.5, letterSpacing: 0.4 },
  signOutWrap:   { paddingHorizontal: spacing[5], marginTop: spacing[2] },
  form:          { paddingHorizontal: spacing[5], gap: spacing[3], marginTop: spacing[2], marginBottom: spacing[4] },
  formNote:      { fontFamily: typography.sans, fontSize: 12, lineHeight: 17 },
  notice:        { marginHorizontal: spacing[5], marginBottom: spacing[4], padding: spacing[4], borderWidth: 1, borderRadius: radii.md, gap: spacing[2] },
  noticeText:    { fontFamily: typography.sans, fontSize: 13, lineHeight: 19 },
});
