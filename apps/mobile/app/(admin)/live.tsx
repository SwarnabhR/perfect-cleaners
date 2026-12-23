import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, View, ActivityIndicator, type ListRenderItemInfo } from 'react-native';
import firestore from '@react-native-firebase/firestore';
import { sessionHasOpenWork } from '@pc/firebase/src/worker';
import { spacing } from '@pc/tokens';
import AdminScreen from '../../components/AdminScreen';
import CarTaskRow from '../../components/admin/CarTaskRow';
import { useCarActions } from '../../components/admin/useCarActions';
import { Chip, Chips, Meta, Mono, Note, Row, SearchBox, listStyle } from '../../components/admin/kit';
import { useThemeColors } from '../../theme';
import { BUCKET_LABELS, dayBucket, toDate, useNowTick, type DayBucket, type LiveSession } from '../../lib/sessions';
import { expandTasks, taskMatches, type AdminTask } from '../../lib/adminCars';

const BUCKETS: DayBucket[] = ['overdue', 'today', 'tomorrow', 'later'];
type Item =
  | { kind: 'bucket'; key: string; bucket: DayBucket; count: number }
  | { kind: 'tower'; key: string; title: string; open: number; workers: string }
  | { kind: 'task'; key: string; task: AdminTask; actionable: boolean };

// Mirrors the web Live Cleaning board: every not-done car across all open
// sessions, grouped Overdue / Today / Tomorrow / Upcoming, then by tower.
export default function LiveBoardScreen() {
  const c = useThemeColors();
  const now = useNowTick();
  const [sessions, setSessions] = useState<LiveSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [society, setSociety] = useState('all');
  const [showDone, setShowDone] = useState(false);
  const { busyKey, onDone, onUnavailable } = useCarActions();

  useEffect(() => firestore().collection('cleaningSessions').where('status', 'in', ['scheduled', 'inprogress', 'missed']).onSnapshot(
    // Keeps a day the nightly cleanup closed with cars left; one an admin marked missed is settled.
    snap => { setSessions(snap.docs.map(d => ({ id: d.id, ...d.data() }) as LiveSession).filter(sessionHasOpenWork)); setLoading(false); setError(''); },
    err => { setError(err.message); setLoading(false); },
  ), []);

  const societies = useMemo(() => [...new Set(sessions.map(s => s.societyName).filter(Boolean))].sort(), [sessions]);

  const { items, matched } = useMemo(() => {
    const out: Item[] = [];
    let matchedCount = 0;
    BUCKETS.forEach(bucket => {
      const inBucket = sessions
        .filter(s => (society === 'all' || s.societyName === society) && dayBucket(toDate(s.scheduledDate), now) === bucket);
      // A tower can have more than one session in a bucket (e.g. two overdue days).
      const byTower = new Map<string, { title: string; workers: Set<string>; tasks: AdminTask[] }>();
      inBucket.forEach(s => {
        const key = `${s.societyId}::${s.tower}`;
        const g = byTower.get(key) ?? { title: `${s.societyName} · ${s.tower}`, workers: new Set<string>(), tasks: [] };
        (s.workerNames ?? []).filter(Boolean).forEach(w => g.workers.add(w));
        expandTasks(s).forEach(t => {
          if (!showDone && t.state === 'done') return;
          if (!taskMatches(t, search)) return;
          g.tasks.push(t);
        });
        byTower.set(key, g);
      });
      const groups = [...byTower.entries()].filter(([, g]) => g.tasks.length > 0).sort((a, b) => a[1].title.localeCompare(b[1].title));
      const count = groups.reduce((n, [, g]) => n + g.tasks.length, 0);
      if (count === 0) return;
      matchedCount += count;
      out.push({ kind: 'bucket', key: `b-${bucket}`, bucket, count });
      const actionable = bucket === 'overdue' || bucket === 'today';
      groups.forEach(([key, g]) => {
        const stateOrder = { in_progress: 0, pending: 1, unavailable: 2, done: 3 } as const;
        g.tasks.sort((a, b) => stateOrder[a.state] - stateOrder[b.state]
          || (a.car.preferredTime ?? 99) - (b.car.preferredTime ?? 99)
          || String(a.car.unitNumber ?? '').localeCompare(String(b.car.unitNumber ?? ''), 'en', { numeric: true }));
        out.push({
          kind: 'tower', key: `t-${bucket}-${key}`, title: g.title,
          open: g.tasks.filter(t => t.state !== 'done').length,
          workers: [...g.workers].join(', '),
        });
        g.tasks.forEach(t => out.push({ kind: 'task', key: `${bucket}-${t.key}`, task: t, actionable }));
      });
    });
    return { items: out, matched: matchedCount };
  }, [sessions, society, search, showDone, now]);

  const renderItem = useCallback(({ item }: ListRenderItemInfo<Item>) => {
    if (item.kind === 'bucket') {
      return <Mono color={item.bucket === 'overdue' ? c.danger : c.fg3} style={{ marginTop: spacing[3] }}>{BUCKET_LABELS[item.bucket]} · {item.count}</Mono>;
    }
    if (item.kind === 'tower') {
      return (
        <View style={{ gap: 2, marginTop: spacing[1] }}>
          <Row>
            <Meta color={c.fg}>{item.title}</Meta>
            <Mono>{item.open} OPEN</Mono>
          </Row>
          <Mono color={item.workers ? c.fg3 : c.warning}>{item.workers ? item.workers.toUpperCase() : 'UNASSIGNED'}</Mono>
        </View>
      );
    }
    return (
      <CarTaskRow
        task={item.task}
        actionable={item.actionable}
        busy={busyKey === item.task.key}
        disabled={busyKey !== null}
        onDone={onDone}
        onUnavailable={onUnavailable}
      />
    );
  }, [c, busyKey, onDone, onUnavailable]);

  return (
    <AdminScreen back eyebrow="[OPERATIONS]" title="Live cleaning">
      {loading ? <ActivityIndicator style={{ marginTop: spacing[8] }} color={c.fg3} /> : (
        <FlatList
          data={items}
          keyExtractor={i => i.key}
          renderItem={renderItem}
          contentContainerStyle={listStyle}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={20}
          windowSize={9}
          ListHeaderComponent={
            <View style={{ gap: spacing[3] }}>
              <SearchBox value={search} onChangeText={setSearch} placeholder="Level (B1, G), flat, plate, name, phone" />
              <Mono>{search.trim() ? `${matched} CAR${matched === 1 ? '' : 'S'} MATCH · COMMAS WIDEN: "B1, B2"` : 'FUTURE DAYS ARE VIEW-ONLY'}</Mono>
              <Chips>
                <Chip label="All societies" active={society === 'all'} onPress={() => setSociety('all')} />
                {societies.map(n => <Chip key={n} label={n} active={society === n} onPress={() => setSociety(n)} />)}
                <Chip label="Show done" active={showDone} onPress={() => setShowDone(v => !v)} />
              </Chips>
              {error ? <Note danger>{error}</Note> : null}
            </View>
          }
          ListEmptyComponent={error ? null : <Note>{search.trim() ? 'No cars match.' : 'No open cars. Everything scheduled is done.'}</Note>}
        />
      )}
    </AdminScreen>
  );
}
