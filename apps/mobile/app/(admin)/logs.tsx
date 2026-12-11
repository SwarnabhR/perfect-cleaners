import { useEffect, useMemo, useState } from 'react';
import { FlatList, View, ActivityIndicator } from 'react-native';
import firestore, { FirebaseFirestoreTypes } from '@react-native-firebase/firestore';
import { spacing } from '@pc/tokens';
import AdminScreen from '../../components/AdminScreen';
import { Card, Chip, Chips, KV, Meta, Mono, Note, Row, SearchBox, Stat, StatGrid, Title, listStyle } from '../../components/admin/kit';
import { useThemeColors } from '../../theme';
import { toDate } from '../../lib/sessions';

type Window = 'today' | '7d' | 'all';
interface Log {
  id: string; societyName?: string; tower?: string; vehicleRegistration?: string; vehicleMake?: string; vehicleModel?: string;
  customerName?: string; unitNumber?: string; workerId?: string; workerName?: string; cleanedAt?: unknown;
  serviceType?: 'exterior' | 'interior' | 'both'; rating?: number;
}
interface WorkerLite { id: string; name?: string }

const SERVICE: Record<string, string> = { exterior: 'Exterior', interior: 'Interior', both: 'Interior + exterior' };

function windowStart(w: Window): Date | null {
  if (w === 'all') return null;
  if (w === '7d') return new Date(Date.now() - 7 * 86_400_000);
  const d = new Date(); d.setHours(0, 0, 0, 0); return d;
}

export default function CleaningLogsScreen() {
  const c = useThemeColors();
  const [logs, setLogs] = useState<Log[]>([]);
  const [workers, setWorkers] = useState<WorkerLite[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [win, setWin] = useState<Window>('today');
  const [search, setSearch] = useState('');
  const [workerFilter, setWorkerFilter] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  // The list is a capped feed of the newest logs for the chosen window.
  useEffect(() => {
    setLoading(true);
    const start = windowStart(win);
    let q: FirebaseFirestoreTypes.Query = firestore().collection('cleaningLogs');
    if (start) q = q.where('cleanedAt', '>=', start);
    return q.orderBy('cleanedAt', 'desc').limit(500).onSnapshot(
      snap => { setLogs(snap.docs.map(d => ({ id: d.id, ...d.data() }) as Log)); setLoading(false); setError(''); },
      err => { setError(err.message); setLoading(false); },
    );
  }, [win]);

  useEffect(() => firestore().collection('workers').onSnapshot(
    snap => setWorkers(snap.docs.map(d => ({ id: d.id, name: d.data().name }))),
    () => {},
  ), []);

  // Per-worker totals come from aggregate counts, not the capped feed, so a
  // busy worker is never undercounted once volume passes the feed limit.
  useEffect(() => {
    if (workers.length === 0) return;
    let cancelled = false;
    const start = windowStart(win);
    Promise.all(workers.map(async w => {
      let q: FirebaseFirestoreTypes.Query = firestore().collection('cleaningLogs').where('workerId', '==', w.id);
      if (start) q = q.where('cleanedAt', '>=', start);
      try { return [w.id, (await q.count().get()).data().count] as const; } catch { return [w.id, 0] as const; }
    })).then(entries => { if (!cancelled) setCounts(Object.fromEntries(entries)); });
    return () => { cancelled = true; };
  }, [workers, win]);

  const q = search.trim().toLowerCase();
  const shown = useMemo(() => logs.filter(l =>
    (!workerFilter || l.workerId === workerFilter)
    && (!q || [l.vehicleRegistration, l.customerName, l.unitNumber, l.societyName, l.tower, l.workerName]
      .some(v => (v ?? '').toLowerCase().includes(q)))), [logs, workerFilter, q]);

  // Every clean in the window — including ones an admin marked, which no
  // per-worker count covers.
  const [total, setTotal] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const start = windowStart(win);
    let q: FirebaseFirestoreTypes.Query = firestore().collection('cleaningLogs');
    if (start) q = q.where('cleanedAt', '>=', start);
    q.count().get().then(s => { if (!cancelled) setTotal(s.data().count); }).catch(() => {});
    return () => { cancelled = true; };
  }, [win, logs.length]);
  const ranked = workers.filter(w => (counts[w.id] ?? 0) > 0).sort((a, b) => (counts[b.id] ?? 0) - (counts[a.id] ?? 0));

  const header = (
    <View style={{ gap: spacing[3] }}>
      <Chips>
        {([['today', 'Today'], ['7d', 'Last 7 days'], ['all', 'All time']] as [Window, string][]).map(([k, label]) => (
          <Chip key={k} label={label} active={win === k} onPress={() => setWin(k)} />
        ))}
      </Chips>
      <StatGrid>
        <Stat label="CLEANS" value={String(total)} hint="workers and admins" />
        <Stat label="WORKERS ACTIVE" value={String(ranked.length)} />
      </StatGrid>
      {ranked.length ? (
        <Card>
          <Mono>BY WORKER · TAP TO FILTER</Mono>
          <Chips>
            {ranked.map(w => (
              <Chip
                key={w.id}
                label={`${w.name ?? 'Worker'} · ${counts[w.id]}`}
                active={workerFilter === w.id}
                onPress={() => setWorkerFilter(workerFilter === w.id ? null : w.id)}
              />
            ))}
          </Chips>
        </Card>
      ) : null}
      <SearchBox value={search} onChangeText={setSearch} placeholder="Search plate, flat, resident, tower" />
      {logs.length >= 500 ? <Mono>SHOWING NEWEST 500 · COUNTS ABOVE ARE COMPLETE</Mono> : null}
      {error ? <Note danger>{error}</Note> : null}
    </View>
  );

  return (
    <AdminScreen back eyebrow="[OPERATIONS]" title="Cleaning logs">
      {loading && logs.length === 0 ? <ActivityIndicator style={{ marginTop: spacing[8] }} color={c.fg3} /> : (
        <FlatList
          data={shown}
          keyExtractor={l => l.id}
          contentContainerStyle={listStyle}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={header}
          ListEmptyComponent={<Note>No cleans in this window.</Note>}
          renderItem={({ item: l }) => (
            <Card onPress={() => setOpenId(openId === l.id ? null : l.id)}>
              <Row>
                <Title>{l.vehicleRegistration || '—'}</Title>
                <Mono>{l.cleanedAt ? toDate(l.cleanedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }).toUpperCase() : ''}</Mono>
              </Row>
              <Meta>{[l.societyName, l.tower, l.unitNumber && `Flat ${l.unitNumber}`].filter(Boolean).join(' · ')}</Meta>
              <Mono>{(l.workerName ?? 'WORKER').toUpperCase()}</Mono>
              {openId === l.id ? (
                <View style={{ gap: 6, marginTop: spacing[2] }}>
                  <KV label="Resident" value={l.customerName || '—'} />
                  <KV label="Vehicle" value={[l.vehicleMake, l.vehicleModel].filter(Boolean).join(' ') || '—'} />
                  <KV label="Service" value={SERVICE[l.serviceType ?? 'exterior']} />
                  <KV label="Cleaned at" value={l.cleanedAt ? toDate(l.cleanedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'} />
                  {l.rating ? <KV label="Rating" value={`${l.rating} / 5`} /> : null}
                </View>
              ) : null}
            </Card>
          )}
        />
      )}
    </AdminScreen>
  );
}
