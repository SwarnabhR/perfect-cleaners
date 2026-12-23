import { useEffect, useMemo, useState } from 'react';
import {
  ScrollView, View, Text, TouchableOpacity,
  StyleSheet, ActivityIndicator,
} from 'react-native';
import { showDialog } from '../../../components/AppDialog';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Building2, ChevronRight } from 'lucide-react-native';
import auth from '@react-native-firebase/auth';
import firestore from '@react-native-firebase/firestore';
import type { Worker } from '@pc/firebase';
import { resolveTodaysSocieties, resolveTowerGroups, sessionHasOpenWork } from '@pc/firebase/src/worker';
import type { TowerGroupSummary } from '@pc/firebase';
import { typography, spacing, radii } from '@pc/tokens';
import OfflineStrip from '../../../components/OfflineStrip';
import WorkerLoadError from '../../../components/WorkerLoadError';
import { dayBucket, toDate, useNowTick } from '../../../lib/sessions';
import { useConnectivity } from '../../../lib/connectivity';
import { leaveWorkerArea } from '../../../lib/authFlow';
import { sun, say } from '../../../theme/worker';

// ─── Types ────────────────────────────────────────────────────────────────────

interface SessionSummary {
  id: string;
  societyId: string;
  societyName: string;
  tower: string;
  scheduledDate: Date;
  status: string;
  autoClosedBySystem: boolean;
  totalCars: number;
  completedCars: number;
}

// ─── Main Screen ──────────────────────────────────────────────────────────────

export default function WorkerHome() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [worker,   setWorker]   = useState<(Worker & { id: string }) | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [loading,  setLoading]  = useState(true);
  const [toggling, setToggling] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const uid = auth().currentUser?.uid;

  const { queue, isOnline } = useConnectivity();

  // Live worker profile
  useEffect(() => {
    if (!uid) return;
    return firestore().collection('workers').doc(uid).onSnapshot(snap => {
      if (snap.exists()) setWorker({ ...(snap.data() as Worker), id: snap.id });
      // Only the server's word counts: an empty cache is not a removal.
      else if (!snap.metadata.fromCache) void leaveWorkerArea(uid).catch(() => {});
    }, err => console.warn('[WorkerHome] profile:', err.message));
  }, [uid]);

  // Every cleaning session this worker is assigned to; bucketed by day below.
  useEffect(() => {
    if (!uid) { setLoading(false); return; }

    return firestore()
      .collection('cleaningSessions')
      .where('workerIds', 'array-contains', uid)
      .onSnapshot(snap => {
        const all: SessionSummary[] = [];
        snap.docs.forEach(d => {
          const data = d.data() as any;
          if (!data.scheduledDate) return;
          const sessionDate = toDate(data.scheduledDate);
          if (Number.isNaN(sessionDate.getTime())) return;
          all.push({
            id: d.id,
            societyId: data.societyId ?? '',
            societyName: data.societyName ?? '',
            tower: data.tower ?? '',
            scheduledDate: sessionDate,
            status: data.status ?? 'scheduled',
            autoClosedBySystem: data.autoClosedBySystem === true,
            totalCars: data.totalCars ?? (data.cars ?? []).length,
            completedCars: data.completedCars ?? 0,
          });
        });
        setSessions(all);
        // With no signal and nothing saved on the phone, Firestore reports an empty list.
        setLoadFailed(snap.empty && snap.metadata.fromCache);
        setLoading(false);
      }, err => {
        console.warn('[WorkerHome] sessions:', err.message);
        setLoadFailed(true);
        setLoading(false);
      });
  }, [uid, isOnline, attempt]);

  const now = useNowTick();

  // Taps made without signal are still in the outbox: count them now so a car
  // done offline isn't still "left" on this screen until the network returns.
  const adjusted = useMemo(() => {
    if (queue.length === 0) return sessions;
    const delta = new Map<string, { done: number; total: number }>();
    for (const item of queue) {
      const m = item.path.match(/^\/api\/session\/([^/]+)$/);
      if (!m) continue;
      const id = decodeURIComponent(m[1]);
      const b = item.body as { action?: string; unavailable?: boolean };
      const d = delta.get(id) ?? { done: 0, total: 0 };
      if (b.action === 'clean_car') d.done++;
      else if (b.action === 'undo_car') d.done--;
      else if (b.action === 'set_car_unavailable') d.total += b.unavailable ? -1 : 1;
      delta.set(id, d);
    }
    return sessions.map(s => {
      const d = delta.get(s.id);
      if (!d) return s;
      const totalCars = Math.max(0, s.totalCars + d.total);
      return { ...s, totalCars, completedCars: Math.min(totalCars, Math.max(0, s.completedCars + d.done)) };
    });
  }, [sessions, queue]);

  // Today's towers lead. Earlier days that were never finished stay listed —
  // and completable — but sit underneath as MISSED, so the backlog never
  // crowds out today's round (same ordering as the web worker dashboard).
  const { towerGroups, missedGroups } = useMemo(() => {
    const today: SessionSummary[] = [];
    const missed: SessionSummary[] = [];
    for (const sess of adjusted) {
      const bucket = dayBucket(sess.scheduledDate, now);
      if (bucket === 'today') today.push(sess);
      else if (bucket === 'overdue' && sessionHasOpenWork(sess)) missed.push(sess);
    }
    return {
      towerGroups: resolveTowerGroups(today),
      missedGroups: resolveTowerGroups(missed).filter(g => g.openCars > 0),
    };
  }, [adjusted, now]);

  const { total, done } = useMemo(() => ({
    total: towerGroups.reduce((sum, g) => sum + g.totalCars, 0),
    done:  towerGroups.reduce((sum, g) => sum + g.completedCars, 0),
  }), [towerGroups]);
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const left = Math.max(total - done, 0);

  // Being on a tower's roster is enough to have work here, whether or not an
  // admin also set the worker's own society list.
  const assignedSocieties = worker ? resolveTodaysSocieties(worker, sessions) : [];
  const hasWork = towerGroups.length > 0 || missedGroups.length > 0;

  const hour      = now.getHours();
  const greeting  = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const firstName = (worker?.name ?? 'Worker').split(' ')[0];
  const initials  = (worker?.name ?? '?').split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase();
  const online    = Boolean(worker?.isOnline);

  function openTower(group: TowerGroupSummary) {
    router.push({
      pathname: '/(worker)/tower-detail',
      params: { societyId: group.societyId, tower: group.tower },
    });
  }

  function toggleDuty() {
    if (!uid || !worker) return;
    // Not awaited: offline, Firestore queues the write on the phone and the
    // promise only settles once the server has it, so waiting on it would keep
    // the switch spinning until the worker is back in network. The local
    // snapshot listener flips the switch straight away either way.
    setToggling(true);
    firestore().collection('workers').doc(uid).update({ isOnline: !worker.isOnline })
      .catch(err => showDialog('Could not update duty status', err?.message ?? 'Please try again.'));
    setTimeout(() => setToggling(false), 400);
  }

  return (
    <ScrollView
      style={s.root}
      contentContainerStyle={{ paddingBottom: spacing[10] }}
      showsVerticalScrollIndicator={false}
    >
      {/* Greeting */}
      <View style={[s.topBar, { paddingTop: insets.top + spacing[3] }]}>
        <View style={s.avatar}>
          <Text style={s.avatarText}>{initials}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.date}>
            {now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' }).toUpperCase()}
          </Text>
          <Text style={s.greetingText} numberOfLines={1}>{greeting}, {firstName}. 👋</Text>
        </View>
      </View>

      {/* Duty switch — a full-width control, not a small pill: it decides whether work is routed to you. */}
      <TouchableOpacity
        style={[s.duty, online ? s.dutyOn : s.dutyOff]}
        onPress={toggleDuty}
        disabled={toggling || !worker}
        activeOpacity={0.85}
        accessibilityRole="switch"
        accessibilityState={{ checked: online, busy: toggling }}
        accessibilityLabel={online ? 'On duty. Tap to go off duty.' : 'Off duty. Tap to go on duty.'}
      >
        <View style={[s.dutyDot, { backgroundColor: online ? '#fff' : sun.textSec }]} />
        <View style={{ flex: 1 }}>
          <Text style={[s.dutyEn, online && { color: '#fff' }]}>{online ? say.onDuty[0] : say.offDuty[0]}</Text>
          <Text style={[s.dutyHi, online && { color: '#fff' }]}>{online ? say.onDuty[1] : say.offDuty[1]}</Text>
        </View>
        {toggling
          ? <ActivityIndicator color={online ? '#fff' : sun.text} />
          : <Text style={[s.dutyAction, online && { color: '#fff' }]}>{online ? 'TAP TO GO OFF' : 'TAP TO START'}</Text>}
      </TouchableOpacity>

      <OfflineStrip />

      {loadFailed && sessions.length === 0 ? (
        <WorkerLoadError onRetry={() => { setLoadFailed(false); setLoading(true); setAttempt(n => n + 1); }} />
      ) : !loading && !hasWork && assignedSocieties.length === 0 ? (
        <View style={s.noSociety}>
          <Building2 size={32} color={sun.textSec} strokeWidth={1.75} />
          <Text style={s.noSocietyTitle}>No society assigned</Text>
          <Text style={s.noSocietyBody}>
            Ask your admin to assign you to a society before your shift.{'\n'}एडमिन से सोसाइटी असाइन करवाएं।
          </Text>
        </View>
      ) : (
        <>
          {/* Today's progress — the one number a worker needs on arrival. */}
          <View style={s.hero} accessibilityLabel={`${done} of ${total} cars done today, ${left} left`}>
            <Text style={s.heroLabel}>{assignedSocieties.map(a => a.name).join(', ').toUpperCase()}</Text>
            <View style={s.heroRow}>
              <Text style={s.heroBig}>{left}</Text>
              <View style={{ flex: 1 }}>
                <Text style={s.heroLeft}>{left === 1 ? 'car' : 'cars'} left today</Text>
                <Text style={s.heroLeftHi}>आज की बाकी गाड़ियाँ</Text>
              </View>
            </View>
            <View style={s.track}>
              <View style={[s.fill, { width: `${pct}%` }]} />
            </View>
            <Text style={s.heroMeta}>{done} of {total} done · {pct}%</Text>
          </View>

          {loading ? (
            <ActivityIndicator style={{ marginTop: spacing[8] }} color={sun.textSec} size="large" />
          ) : (
            <>
              <SectionTitle en="TODAY'S TOWERS" hi="आज के टावर" />
              {towerGroups.length === 0 ? (
                <Text style={s.empty}>No cars scheduled for today. Sessions are created by your admin.</Text>
              ) : towerGroups.map(group => (
                <TowerCard key={group.key} group={group} onPress={() => openTower(group)} />
              ))}

              {missedGroups.length > 0 && (
                <>
                  <SectionTitle en={say.missed[0]} hi={say.missed[1]} danger />
                  {missedGroups.map(group => (
                    <TowerCard key={`missed-${group.key}`} group={group} missed onPress={() => openTower(group)} />
                  ))}
                </>
              )}
            </>
          )}
        </>
      )}
    </ScrollView>
  );
}

function SectionTitle({ en, hi, danger }: { en: string; hi: string; danger?: boolean }) {
  return (
    <View style={s.section}>
      <Text style={[s.sectionEn, danger && { color: sun.danger }]}>{en}</Text>
      <Text style={[s.sectionHi, danger && { color: sun.danger }]}>{hi}</Text>
    </View>
  );
}

function TowerCard({ group, missed, onPress }: { group: TowerGroupSummary; missed?: boolean; onPress: () => void }) {
  const pct = group.totalCars > 0 ? Math.round((group.completedCars / group.totalCars) * 100) : 0;
  const allDone = !missed && group.totalCars > 0 && group.openCars <= 0;
  return (
    <TouchableOpacity
      style={[s.tower, missed && s.towerMissed]}
      onPress={onPress}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={`${group.tower}, ${group.societyName}. ${missed ? `${group.openCars} missed` : `${group.openCars} left of ${group.totalCars}`}`}
    >
      <View style={[s.towerIcon, { backgroundColor: missed ? sun.danger : sun.sage }]}>
        <Building2 size={22} color="#fff" strokeWidth={1.75} />
      </View>
      <View style={{ flex: 1, gap: 6 }}>
        <Text style={s.towerName} numberOfLines={1}>{group.tower}</Text>
        <Text style={s.towerSociety} numberOfLines={1}>{group.societyName}</Text>
        {!missed ? (
          <View style={s.towerTrack}>
            <View style={[s.towerFill, { width: `${pct}%` }]} />
          </View>
        ) : null}
      </View>
      <View style={s.towerCount}>
        <Text style={[s.towerCountBig, missed && { color: sun.danger }, allDone && { color: sun.success }]}>
          {allDone ? '✓' : Math.max(group.openCars, 0)}
        </Text>
        <Text style={[s.towerCountLabel, missed && { color: sun.danger }]}>
          {allDone ? 'DONE' : missed ? 'MISSED' : 'LEFT'}
        </Text>
      </View>
      <ChevronRight size={22} color={sun.textSec} strokeWidth={2} />
    </TouchableOpacity>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root:           { flex: 1, backgroundColor: sun.bg },
  topBar:         { flexDirection: 'row', alignItems: 'center', gap: spacing[3], paddingHorizontal: spacing[5], paddingBottom: spacing[4] },
  avatar:         { width: 48, height: 48, borderRadius: 24, backgroundColor: sun.sage, alignItems: 'center', justifyContent: 'center' },
  avatarText:     { fontFamily: typography.sansBold, fontSize: 18, color: '#fff' },
  date:           { fontFamily: typography.monoMedium, fontSize: 12, color: sun.textSec, letterSpacing: 1 },
  greetingText:   { fontFamily: typography.sansBold, fontSize: 22, color: sun.text, letterSpacing: -0.3, marginTop: 2 },

  duty:           { marginHorizontal: spacing[5], flexDirection: 'row', alignItems: 'center', gap: spacing[3], minHeight: 64, paddingHorizontal: spacing[4], borderRadius: radii.md, borderWidth: 1.5, marginBottom: spacing[3] },
  dutyOn:         { backgroundColor: sun.success, borderColor: sun.success },
  dutyOff:        { backgroundColor: sun.card, borderColor: sun.border },
  dutyDot:        { width: 12, height: 12, borderRadius: 6 },
  dutyEn:         { fontFamily: typography.sansBold, fontSize: 17, color: sun.text, letterSpacing: 0.4 },
  dutyHi:         { fontFamily: typography.sans, fontSize: 13, color: sun.textSec },
  dutyAction:     { fontFamily: typography.monoMedium, fontSize: 11, color: sun.textSec, letterSpacing: 0.8 },

  hero:           { marginHorizontal: spacing[5], backgroundColor: sun.card, borderRadius: radii.lg, borderWidth: 1, borderColor: sun.hairline, padding: spacing[5], gap: spacing[3] },
  heroLabel:      { fontFamily: typography.monoMedium, fontSize: 12, color: sun.textSec, letterSpacing: 1 },
  heroRow:        { flexDirection: 'row', alignItems: 'center', gap: spacing[4] },
  heroBig:        { fontFamily: typography.sansBold, fontSize: 56, lineHeight: 60, color: sun.sage, letterSpacing: -2 },
  heroLeft:       { fontFamily: typography.sansSemiBold, fontSize: 20, color: sun.text },
  heroLeftHi:     { fontFamily: typography.sans, fontSize: 15, color: sun.textSec, marginTop: 2 },
  track:          { height: 10, borderRadius: 5, backgroundColor: sun.cardMuted, overflow: 'hidden' },
  fill:           { height: 10, borderRadius: 5, backgroundColor: sun.success },
  heroMeta:       { fontFamily: typography.sansMedium, fontSize: 15, color: sun.textSec },

  section:        { flexDirection: 'row', alignItems: 'baseline', gap: spacing[2], paddingHorizontal: spacing[5], marginTop: spacing[6], marginBottom: spacing[3] },
  sectionEn:      { fontFamily: typography.monoMedium, fontSize: 13, color: sun.text, letterSpacing: 1 },
  sectionHi:      { fontFamily: typography.sans, fontSize: 13, color: sun.textSec },

  tower:          { marginHorizontal: spacing[5], marginBottom: spacing[3], flexDirection: 'row', alignItems: 'center', gap: spacing[3], minHeight: 88, backgroundColor: sun.card, borderRadius: radii.lg, borderWidth: 1, borderColor: sun.hairline, paddingVertical: spacing[3], paddingLeft: spacing[4], paddingRight: spacing[3] },
  towerMissed:    { borderColor: sun.danger, borderWidth: 1.5, backgroundColor: '#FFF8F6' },
  towerIcon:      { width: 48, height: 48, borderRadius: radii.md, alignItems: 'center', justifyContent: 'center' },
  towerName:      { fontFamily: typography.sansBold, fontSize: 20, color: sun.text, letterSpacing: -0.3 },
  towerSociety:   { fontFamily: typography.sans, fontSize: 14, color: sun.textSec, marginTop: -4 },
  towerTrack:     { height: 6, borderRadius: 3, backgroundColor: sun.cardMuted, overflow: 'hidden' },
  towerFill:      { height: 6, borderRadius: 3, backgroundColor: sun.success },
  towerCount:     { alignItems: 'center', minWidth: 52 },
  towerCountBig:  { fontFamily: typography.sansBold, fontSize: 28, color: sun.text, lineHeight: 32 },
  towerCountLabel:{ fontFamily: typography.monoMedium, fontSize: 11, color: sun.textSec, letterSpacing: 0.8 },

  empty:          { fontFamily: typography.sansMedium, fontSize: 15, color: sun.textSec, textAlign: 'center', lineHeight: 22, paddingHorizontal: spacing[6], paddingVertical: spacing[4] },

  noSociety:      { marginHorizontal: spacing[5], marginTop: spacing[2], backgroundColor: sun.card, borderRadius: radii.lg, borderWidth: 1, borderColor: sun.hairline, padding: spacing[8], alignItems: 'center', gap: spacing[3] },
  noSocietyTitle: { fontFamily: typography.sansBold, fontSize: 20, color: sun.text },
  noSocietyBody:  { fontFamily: typography.sans, fontSize: 15, color: sun.textSec, textAlign: 'center', lineHeight: 22 },
});
