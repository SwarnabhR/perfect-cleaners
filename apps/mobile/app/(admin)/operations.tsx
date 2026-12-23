import { useEffect, useMemo, useState } from 'react';
import { FlatList, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import firestore from '@react-native-firebase/firestore';
import { spacing } from '@pc/tokens';
import AdminScreen from '../../components/AdminScreen';
import { showDialog } from '../../components/AppDialog';
import { Actions, Btn, Card, Chip, Chips, Meta, Mono, Note, Title, listStyle } from '../../components/admin/kit';
import { useThemeColors } from '../../theme';
import { CRON_TASKS, CRON_TASK_MAX_AGE_MINUTES, cronHealthState, formatCronInterval, type CronHealthLike } from '../../lib/cron-tasks';
import { dateLabel, toDate } from '../../lib/sessions';
import { saveWrite } from '../../lib/saveWrite';

// Mirrors the web /operations work queue: only things a person must act on.
type Severity = 'critical' | 'high' | 'medium' | 'low';
interface Item {
  id: string; kind: string; severity: Severity; title: string; detail: string;
  /** Firestore path — set only for items resolvable in place. */
  ref?: string;
  href?: Href;
}

const ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

export default function OperationsScreen() {
  const c = useThemeColors();
  const router = useRouter();
  const [sessionItems, setSessionItems] = useState<Item[]>([]);
  const [cronItems, setCronItems] = useState<Item[]>([]);
  const [issueItems, setIssueItems] = useState<Item[]>([]);
  const [notifItems, setNotifItems] = useState<Item[]>([]);
  const [paymentItems, setPaymentItems] = useState<Item[]>([]);
  const [supportItems, setSupportItems] = useState<Item[]>([]);
  const [enquiryItems, setEnquiryItems] = useState<Item[]>([]);
  const [waitlistItems, setWaitlistItems] = useState<Item[]>([]);
  const [resolved, setResolved] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<Severity | 'all'>('all');

  const color: Record<Severity, string> = { critical: c.danger, high: c.warning, medium: c.info, low: c.fg3 };

  useEffect(() => firestore().collection('cleaningSessions').where('status', 'in', ['scheduled', 'missed']).onSnapshot(snap => {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const cutoff = today.getTime() - 14 * 86_400_000;
    const next: Item[] = [];
    // One tower without a roster yields a session per cleaning day — group them.
    const unassigned = new Map<string, { place: string; count: number; earliest: Date }>();
    snap.docs.forEach(d => {
      const s = d.data();
      if (!s.scheduledDate) return;
      const when = toDate(s.scheduledDate);
      const place = `${s.societyName ?? ''}${s.tower ? ` · ${s.tower}` : ''}` || 'Cleaning session';
      if (s.status === 'missed') {
        if (when.getTime() < cutoff) return;
        const left = Math.max(0, (s.totalCars ?? 0) - (s.completedCars ?? 0));
        next.push({
          id: d.id, kind: s.missedReason === 'cars_left' ? 'Cars missed' : 'Missed session', severity: 'high', title: place,
          detail: `${dateLabel(when)} — ${s.autoClosedBySystem && left > 0
            ? `${left} of ${s.totalCars} car${s.totalCars === 1 ? '' : 's'} not cleaned`
            : String(s.missedReason ?? '').replace(/_/g, ' ') || 'unknown reason'}`,
          href: { pathname: '/(admin)/session/[id]', params: { id: d.id } },
        });
        return;
      }
      if (((s.workerIds as string[] | undefined) ?? []).length === 0 && when >= today) {
        const key = `${s.societyId ?? ''}::${s.tower ?? ''}`;
        const g = unassigned.get(key);
        if (!g) unassigned.set(key, { place, count: 1, earliest: when });
        else { g.count++; if (when < g.earliest) g.earliest = when; }
      }
    });
    unassigned.forEach((g, key) => next.push({
      id: key, kind: 'No worker assigned', severity: 'high', title: g.place,
      detail: `${g.count} upcoming session${g.count === 1 ? ' has' : 's have'} no worker, from ${dateLabel(g.earliest)}. Set this tower's roster.`,
      href: '/(admin)/societies',
    }));
    setSessionItems(next);
  }, () => {}), []);

  useEffect(() => firestore().collection('cronHealth').onSnapshot(snap => {
    const byId = new Map(snap.docs.map(d => [d.id, d.data() as CronHealthLike & { lastRunDetail?: string }]));
    setCronItems(CRON_TASKS.filter(t => cronHealthState(t, byId.get(t)) !== 'healthy').map(t => {
      const state = cronHealthState(t, byId.get(t));
      return {
        id: t, severity: 'critical' as Severity, title: t.replace(/-/g, ' '), href: '/(admin)/system-health' as Href,
        kind: state === 'never' ? 'Never run' : state === 'stale' ? 'Automation stale' : 'Automation failing',
        detail: state === 'never'
          ? 'No run ever recorded. Check the job is registered with the scheduler.'
          : state === 'stale'
            ? `No successful run in over ${formatCronInterval(CRON_TASK_MAX_AGE_MINUTES[t])}.`
            : (byId.get(t)?.lastRunDetail ?? 'Last run did not succeed'),
      };
    }));
  }, () => {}), []);

  useEffect(() => firestore().collection('workerIssues').orderBy('createdAt', 'desc').limit(100).onSnapshot(snap => {
    setIssueItems(snap.docs.filter(d => d.data().status !== 'resolved').map(d => ({
      id: d.id, kind: 'Worker issue', severity: 'medium' as Severity,
      title: String(d.data().reason ?? 'Job issue'),
      detail: `${d.data().workerName ? `${d.data().workerName} · ` : ''}Session ${d.data().sessionId ?? '—'}`,
      ref: `workerIssues/${d.id}`,
    })));
  }, () => {}), []);

  useEffect(() => firestore().collection('notifications').where('status', '==', 'failed').limit(50).onSnapshot(snap => {
    setNotifItems(snap.docs.map(d => {
      const n = d.data();
      return {
        id: d.id, kind: 'Failed SMS', severity: 'medium' as Severity, href: '/(admin)/notifications' as Href,
        title: `${String(n.type ?? 'SMS').replace(/_/g, ' ')} → ${n.recipientName ?? n.recipientPhone ?? 'customer'}`,
        detail: String(n.error ?? 'Delivery failed'),
      };
    }));
  }, () => {}), []);

  useEffect(() => firestore().collection('customerSocietyRecords').where('paymentStatus', '==', 'pending_payment').onSnapshot(snap => {
    setPaymentItems(snap.docs.map(d => {
      const r = d.data();
      const amount = (r.pendingAmount ?? r.monthlyFee ?? 0) as number;
      return {
        id: d.id, kind: 'Payment due', severity: 'low' as Severity, href: '/(admin)/(tabs)/billing' as Href,
        title: String(r.customerName ?? 'Customer'),
        detail: `₹${amount.toLocaleString('en-IN')} — ${r.societyName ?? ''}${r.tower ? ` · ${r.tower}` : ''}`,
      };
    }));
  }, () => {}), []);

  // A message only holds its text; who sent it is the parent document's id.
  useEffect(() => {
    let latest = 0;
    const unsub = firestore().collectionGroup('messages').orderBy('createdAt', 'desc').limit(100).onSnapshot(async snap => {
      const run = ++latest;
      const open = snap.docs.filter(d => d.ref.path.startsWith('support/') && d.data().status !== 'resolved' && d.data().from === 'customer');
      const uids = [...new Set(open.map(d => d.ref.path.split('/')[1]))];
      const people = new Map(await Promise.all(uids.map(async uid => {
        const person = await firestore().collection('customers').doc(uid).get().then(s => s.data(), () => undefined);
        return [uid, { name: String(person?.name ?? ''), phone: String(person?.phone ?? '') }] as const;
      })));
      if (run !== latest) return; // a newer snapshot has already been handled
      setSupportItems(open.map(d => {
        const from = people.get(d.ref.path.split('/')[1]);
        return {
          id: d.id, kind: 'Customer support', severity: 'medium' as Severity,
          title: from?.name || 'Customer message',
          detail: [from?.phone, String(d.data().text ?? '')].filter(Boolean).join(' · '),
          ref: d.ref.path,
        };
      }));
    }, () => {});
    return () => { latest = -1; unsub(); };
  }, []);

  useEffect(() => firestore().collection('contactInquiries').orderBy('createdAt', 'desc').limit(100).onSnapshot(snap => {
    setEnquiryItems(snap.docs.filter(d => d.data().status !== 'resolved').map(d => {
      const e = d.data();
      return {
        id: d.id, kind: 'Website enquiry', severity: 'medium' as Severity, title: String(e.name ?? 'Enquiry'),
        detail: [e.phone, e.email, e.service, e.message].filter(Boolean).map(String).join(' · '),
        ref: `contactInquiries/${d.id}`,
      };
    }));
  }, () => {}), []);

  useEffect(() => firestore().collection('appWaitlist').orderBy('createdAt', 'desc').limit(100).onSnapshot(snap => {
    setWaitlistItems(snap.docs.filter(d => d.data().status !== 'resolved').map(d => ({
      id: d.id, kind: 'App waitlist', severity: 'low' as Severity, title: String(d.data().phone ?? 'Waitlist'),
      detail: `Wants to know when the app is ready (${String(d.data().platform ?? 'any phone')}).`,
      ref: `appWaitlist/${d.id}`,
    })));
  }, () => {}), []);

  const items = useMemo(() => [...cronItems, ...sessionItems, ...issueItems, ...notifItems, ...paymentItems, ...supportItems, ...enquiryItems, ...waitlistItems]
    .filter(i => !resolved.has(`${i.kind}-${i.id}`))
    .sort((a, b) => ORDER[a.severity] - ORDER[b.severity]),
  [cronItems, sessionItems, issueItems, notifItems, paymentItems, supportItems, enquiryItems, waitlistItems, resolved]);

  const counts = useMemo(() => {
    const n: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
    items.forEach(i => { n[i.severity]++; });
    return n;
  }, [items]);

  async function resolve(item: Item) {
    if (!item.ref) return;
    const key = `${item.kind}-${item.id}`;
    setResolved(prev => new Set(prev).add(key)); // hide now; the listener confirms
    try {
      await saveWrite(firestore().doc(item.ref).update({ status: 'resolved' }));
    } catch (err) {
      setResolved(prev => { const next = new Set(prev); next.delete(key); return next; });
      showDialog('Could not resolve', err instanceof Error ? err.message : 'Please try again.');
    }
  }

  const shown = filter === 'all' ? items : items.filter(i => i.severity === filter);

  return (
    <AdminScreen back eyebrow="[WORK QUEUE]" title={`Needs attention${items.length ? ` · ${items.length}` : ''}`}>
      <FlatList
        data={shown}
        keyExtractor={i => `${i.kind}-${i.id}`}
        contentContainerStyle={listStyle}
        ListHeaderComponent={
          <View style={{ gap: spacing[3] }}>
            <Meta>Everything waiting on a person, in one list. Routine work runs automatically and never appears here.</Meta>
            {items.length ? (
              <Chips>
                <Chip label={`All · ${items.length}`} active={filter === 'all'} onPress={() => setFilter('all')} />
                {(['critical', 'high', 'medium', 'low'] as const).filter(sv => counts[sv] > 0).map(sv => (
                  <Chip key={sv} label={`${sv} · ${counts[sv]}`} color={color[sv]} active={filter === sv} onPress={() => setFilter(sv)} />
                ))}
              </Chips>
            ) : null}
          </View>
        }
        ListEmptyComponent={<Note>Nothing needs attention. Sessions, billing and messages are running on their own.</Note>}
        renderItem={({ item }) => (
          <Card accent={color[item.severity]}>
            <Mono color={color[item.severity]}>{item.kind.toUpperCase()}</Mono>
            <Title>{item.title}</Title>
            <Meta>{item.detail}</Meta>
            {item.href || item.ref ? (
              <Actions>
                {item.href ? <Btn variant="ghost" label="Open" onPress={() => router.push(item.href!)} /> : null}
                {item.ref ? <Btn label="Mark resolved" onPress={() => resolve(item)} /> : null}
              </Actions>
            ) : null}
          </Card>
        )}
      />
    </AdminScreen>
  );
}
