import { useCallback, useEffect, useState } from 'react';
import { ScrollView, RefreshControl, View } from 'react-native';
import { useRouter } from 'expo-router';
import firestore from '@react-native-firebase/firestore';
import { spacing } from '@pc/tokens';
import AdminScreen from '../../components/AdminScreen';
import { Card, Mono, Meta, Row, Stat, StatGrid, Title, inr, listStyle } from '../../components/admin/kit';
import { useThemeColors } from '../../theme';
import { CRON_TASKS, cronHealthState, type CronHealthLike } from '../../lib/cron-tasks';
import { toDate } from '../../lib/sessions';

interface BookingLite { id: string; status?: string; total: number; customerName?: string; createdAt?: unknown }
interface WorkerLite { id: string; name?: string; isOnline?: boolean; totalJobs?: number; carsCompletedToday?: number }

// Mirrors the web /dashboard: society KPIs (fetched once, pull to refresh) plus
// live bookings / workers and the automation-health banner.
export default function DashboardScreen() {
  const c = useThemeColors();
  const router = useRouter();
  const [bookings, setBookings] = useState<BookingLite[]>([]);
  const [workers, setWorkers] = useState<WorkerLite[]>([]);
  const [cronIssues, setCronIssues] = useState<number | null>(null);
  const [society, setSociety] = useState<{ members: number; approvals: number; upcoming: number; income: number } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => firestore().collection('cronHealth').onSnapshot(snap => {
    const byId = new Map(snap.docs.map(d => [d.id, d.data() as CronHealthLike]));
    setCronIssues(CRON_TASKS.filter(t => cronHealthState(t, byId.get(t)) !== 'healthy').length);
  }, () => {}), []);

  useEffect(() => firestore().collection('bookings').orderBy('createdAt', 'desc').limit(50).onSnapshot(snap => {
    setBookings(snap.docs.map(d => {
      const x = d.data();
      return { id: d.id, status: x.status, total: x.priceBreakdown?.total ?? 0, customerName: x.customerName, createdAt: x.createdAt };
    }));
  }, () => {}), []);

  useEffect(() => firestore().collection('workers').onSnapshot(snap => {
    setWorkers(snap.docs.map(d => ({ id: d.id, ...d.data() }) as WorkerLite));
  }, () => {}), []);

  const loadSociety = useCallback(async () => {
    const db = firestore();
    try {
      // Aggregate counts, not full reads — the member list can run to thousands.
      const [members, approvals, upcoming, billed] = await Promise.all([
        db.collection('customerSocietyRecords').where('status', '==', 'active').count().get(),
        db.collection('pendingApprovals').where('status', '==', 'pending').count().get(),
        db.collection('cleaningSessions').where('scheduledDate', '>=', new Date()).count().get(),
        db.collection('cleaningLogs').where('billed', '==', true).get(),
      ]);
      setSociety({
        members: members.data().count,
        approvals: approvals.data().count,
        upcoming: upcoming.data().count,
        income: billed.docs.reduce((n, d) => n + ((d.data().servicePrice as number | undefined) ?? 0), 0),
      });
    } catch {
      setSociety(prev => prev ?? { members: 0, approvals: 0, upcoming: 0, income: 0 });
    }
  }, []);

  useEffect(() => { loadSociety(); }, [loadSociety]);

  const revenue = bookings.filter(b => b.status === 'done').reduce((n, b) => n + b.total, 0);
  const activeJobs = bookings.filter(b => ['enroute', 'arrived', 'inprogress'].includes(b.status ?? '')).length;
  const online = workers.filter(w => w.isOnline).length;
  const carsToday = workers.reduce((n, w) => n + (w.carsCompletedToday ?? 0), 0);
  const top = [...workers].sort((a, b) => (b.carsCompletedToday ?? 0) - (a.carsCompletedToday ?? 0) || (b.totalJobs ?? 0) - (a.totalJobs ?? 0)).slice(0, 5);
  const dash = (v: number | undefined, f: (n: number) => string = String) => (society ? f(v ?? 0) : '—');

  return (
    <AdminScreen back eyebrow="[OVERVIEW]" title="Dashboard">
      <ScrollView
        contentContainerStyle={listStyle}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={c.fg3} onRefresh={async () => { setRefreshing(true); await loadSociety(); setRefreshing(false); }} />}
      >
        {cronIssues !== null ? (
          <Card accent={cronIssues ? c.danger : c.success} onPress={() => router.push('/(admin)/system-health')}>
            <Mono color={cronIssues ? c.danger : c.success}>AUTOMATION</Mono>
            <Meta color={c.fg}>
              {cronIssues ? `${cronIssues} automated job${cronIssues === 1 ? '' : 's'} need attention. Tap to see which.` : 'All automated jobs are running.'}
            </Meta>
          </Card>
        ) : null}

        <Mono>SOCIETY PROGRAMME</Mono>
        <StatGrid>
          <Stat label="ACTIVE MEMBERS" value={dash(society?.members)} hint="enrolled residents" />
          <Stat label="APPROVALS" value={dash(society?.approvals)} hint="awaiting review" color={society?.approvals ? c.warning : undefined} />
          <Stat label="UPCOMING SESSIONS" value={dash(society?.upcoming)} hint="scheduled" />
          <Stat label="SOCIETY INCOME" value={dash(society?.income, inr)} hint="billed cleans" />
        </StatGrid>

        <Mono style={{ marginTop: spacing[2] }}>TEAM TODAY</Mono>
        <StatGrid>
          <Stat label="WORKERS ONLINE" value={String(online)} hint={`of ${workers.length}`} />
          <Stat label="CARS CLEANED" value={String(carsToday)} hint="today, all workers" />
        </StatGrid>

        {top.length ? (
          <Card>
            <Mono>TOP WORKERS TODAY</Mono>
            {top.map(w => (
              <Row key={w.id}>
                <Meta color={c.fg}>{w.isOnline ? '● ' : '○ '}{w.name || '—'}</Meta>
                <Mono>{w.carsCompletedToday ?? 0} TODAY · {w.totalJobs ?? 0} ALL</Mono>
              </Row>
            ))}
          </Card>
        ) : null}

        <Mono style={{ marginTop: spacing[2] }}>INDIVIDUAL BOOKINGS · LAST 50</Mono>
        <StatGrid>
          <Stat label="REVENUE" value={inr(revenue)} hint="completed jobs" />
          <Stat label="ACTIVE JOBS" value={String(activeJobs)} hint="en route / active" />
        </StatGrid>
        {bookings.slice(0, 5).map(b => (
          <Card key={b.id}>
            <Row>
              <Title>{b.customerName || 'Customer'}</Title>
              <Meta color={c.fg}>{inr(b.total)}</Meta>
            </Row>
            <View>
              <Mono>{(b.status ?? '').toUpperCase()}{b.createdAt ? ` · ${toDate(b.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).toUpperCase()}` : ''}</Mono>
            </View>
          </Card>
        ))}
      </ScrollView>
    </AdminScreen>
  );
}
