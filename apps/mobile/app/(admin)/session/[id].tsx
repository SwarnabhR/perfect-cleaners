import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, View, ActivityIndicator, type ListRenderItemInfo } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import firestore from '@react-native-firebase/firestore';
import { sessionHasOpenWork } from '@pc/firebase/src/worker';
import { spacing } from '@pc/tokens';
import AdminScreen from '../../../components/AdminScreen';
import { showDialog } from '../../../components/AppDialog';
import CarTaskRow from '../../../components/admin/CarTaskRow';
import { useCarActions } from '../../../components/admin/useCarActions';
import {
  Actions, Bar, Btn, Chip, ChipSelect, Chips, Field, Meta, Mono, Note, SearchBox, Sheet, listStyle,
} from '../../../components/admin/kit';
import { useThemeColors } from '../../../theme';
import { dateLabel, dayBucket, toDate, useNowTick, type LiveSession } from '../../../lib/sessions';
import { expandTasks, taskMatches, type AdminTask } from '../../../lib/adminCars';
import { adminPost } from '../../../lib/webApi';
import { saveWrite } from '../../../lib/saveWrite';

type Filter = 'open' | 'done' | 'all';
type MissedReason = 'holiday' | 'worker_unavailable' | 'other';
interface WorkerLite { id: string; name: string }

const STATE_ORDER = { in_progress: 0, pending: 1, unavailable: 2, done: 3 } as const;

export default function SessionDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const c = useThemeColors();
  const router = useRouter();
  const now = useNowTick();
  const [session, setSession] = useState<LiveSession | null>(null);
  const [workers, setWorkers] = useState<WorkerLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('open');
  const [search, setSearch] = useState('');
  const [sheet, setSheet] = useState<'reassign' | 'missed' | null>(null);
  const [pickedWorkers, setPickedWorkers] = useState<string[]>([]);
  const [reason, setReason] = useState<MissedReason>('worker_unavailable');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const { busyKey, onDone, onUnavailable } = useCarActions();

  useEffect(() => {
    if (!id) return;
    return firestore().collection('cleaningSessions').doc(id).onSnapshot(
      snap => {
        setSession(snap.exists() ? ({ id: snap.id, ...snap.data() } as LiveSession) : null);
        setLoading(false);
      },
      err => { setError(err.message); setLoading(false); },
    );
  }, [id]);

  useEffect(() => firestore().collection('workers').onSnapshot(
    snap => setWorkers(snap.docs.map(d => ({ id: d.id, name: String(d.data().name ?? 'Worker') })).sort((a, b) => a.name.localeCompare(b.name))),
    () => {},
  ), []);

  const tasks = useMemo(() => (session ? expandTasks(session) : [])
    .filter(t => filter === 'all' || (filter === 'done' ? t.state === 'done' : t.state !== 'done'))
    .filter(t => taskMatches(t, search))
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || (a.car.preferredTime ?? 99) - (b.car.preferredTime ?? 99)),
  [session, filter, search]);

  // Includes a day the nightly cleanup marked missed: its cars can still be cleaned.
  const isOpen = Boolean(session && sessionHasOpenWork(session));
  // The server refuses car actions on a future day.
  const actionable = Boolean(session && isOpen && dayBucket(toDate(session.scheduledDate), now) !== 'tomorrow'
    && dayBucket(toDate(session.scheduledDate), now) !== 'later');

  const ref = () => firestore().collection('cleaningSessions').doc(session!.id);

  function startEarly() {
    showDialog('Start early', 'Sessions start automatically at the tower\'s configured time. Start this one now anyway?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Start now', onPress: async () => {
          try {
            await saveWrite(ref().set({ status: 'inprogress', startedAt: firestore.FieldValue.serverTimestamp(), updatedAt: firestore.FieldValue.serverTimestamp() }, { merge: true }));
          } catch (err) { showDialog('Could not start', err instanceof Error ? err.message : 'Please try again.'); }
        },
      },
    ]);
  }

  async function saveWorkers() {
    if (!session || pickedWorkers.length === 0) return;
    setBusy(true);
    try {
      await adminPost('/api/admin/assign-workers', { sessionId: session.id, workerIds: pickedWorkers });
      setSheet(null);
    } catch (err) {
      showDialog('Could not reassign', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function markMissed() {
    if (!session) return;
    setBusy(true);
    try {
      // The server closes the session and texts only residents whose cars were left uncleaned.
      const res = await adminPost<{ sent: number; failed: number; noPhone: number; smsError?: boolean }>(
        '/api/admin/mark-missed', { sessionId: session.id, reason, notes: notes.trim() }, { timeoutMs: 60_000 },
      );
      setSheet(null);
      const lines = [
        res.smsError ? 'Some residents could not be texted. Check Notifications for who was reached.' : '',
        res.sent ? `${res.sent} resident${res.sent === 1 ? '' : 's'} notified by SMS.` : '',
        res.failed ? `${res.failed} SMS failed.` : '',
        res.noPhone ? `${res.noPhone} without a valid phone number.` : '',
      ].filter(Boolean);
      showDialog('Marked missed', lines.join('\n') || 'No cars were left uncleaned, so nobody was texted.');
    } catch (err) {
      showDialog('Could not mark missed', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  function remove() {
    showDialog('Delete session', 'Delete this session? Its car list and progress are removed. Cleaning logs already recorded stay. This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive', onPress: async () => {
          try { await saveWrite(ref().delete()); router.back(); } catch (err) {
            showDialog('Could not delete', err instanceof Error ? err.message : 'Please try again.');
          }
        },
      },
    ]);
  }

  const renderItem = useCallback(({ item }: ListRenderItemInfo<AdminTask>) => (
    <CarTaskRow
      task={item}
      actionable={actionable}
      busy={busyKey === item.key}
      disabled={busyKey !== null}
      onDone={onDone}
      onUnavailable={onUnavailable}
    />
  ), [actionable, busyKey, onDone, onUnavailable]);

  const total = session?.totalCars ?? 0;
  const done = session?.completedCars ?? 0;
  const names = (session?.workerNames ?? []).filter(Boolean);
  const statusLabel = session?.status === 'inprogress' ? 'IN PROGRESS' : (session?.status ?? '').toUpperCase();

  return (
    <AdminScreen back eyebrow={session ? `${dateLabel(toDate(session.scheduledDate)).toUpperCase()} · ${statusLabel}` : '[SESSION]'} title={session ? `${session.societyName} · ${session.tower}` : 'Session'}>
      {loading ? (
        <ActivityIndicator style={{ marginTop: spacing[8] }} color={c.fg3} />
      ) : !session ? (
        <Note danger={Boolean(error)}>{error || 'This session no longer exists.'}</Note>
      ) : (
        <FlatList
          data={tasks}
          keyExtractor={t => t.key}
          renderItem={renderItem}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={listStyle}
          ListHeaderComponent={
            <View style={{ gap: spacing[3] }}>
              <Meta>
                {done} / {total} done{session.status === 'missed' && total > done ? ` · ${total - done} missed` : ''}{(session.skippedCars ?? 0) > 0 ? ` · ${session.skippedCars} skipped` : ''}
                {session.sessionType === 'deep-clean' ? ' · deep clean' : ''}
              </Meta>
              <Bar value={total ? done / total : 0} />
              <Mono color={names.length ? c.fg3 : c.warning}>{names.length ? names.join(', ').toUpperCase() : 'NO WORKER ASSIGNED'}</Mono>
              {session.status === 'missed' ? (
                <Meta color={c.danger}>Missed: {String(session.missedReason ?? '').replace(/_/g, ' ') || 'no reason'}{session.missedNotes ? ` — ${session.missedNotes}` : ''}</Meta>
              ) : null}

              <Actions>
                <Btn variant="ghost" label="Reassign" onPress={() => { setPickedWorkers(session.workerIds ?? []); setSheet('reassign'); }} />
                {session.status === 'scheduled' ? <Btn variant="ghost" label="Start early" onPress={startEarly} /> : null}
              </Actions>
              <Actions>
                {isOpen ? <Btn variant="danger" label="Mark missed" onPress={() => { setReason('worker_unavailable'); setNotes(''); setSheet('missed'); }} /> : null}
                <Btn variant="danger" label="Delete" onPress={remove} />
              </Actions>

              <SearchBox value={search} onChangeText={setSearch} placeholder="Search plate, flat, name, level" />
              <Chips>
                {(['open', 'done', 'all'] as Filter[]).map(f => <Chip key={f} label={f} active={filter === f} onPress={() => setFilter(f)} />)}
              </Chips>
              {!actionable && isOpen ? <Mono>FUTURE SESSION · CAR ACTIONS OPEN ON THE DAY</Mono> : null}
            </View>
          }
          ListEmptyComponent={<Note>No cars match.</Note>}
        />
      )}

      <Sheet
        visible={sheet === 'reassign'}
        title="Assign workers"
        onClose={() => setSheet(null)}
        footer={<><Btn variant="ghost" label="Cancel" onPress={() => setSheet(null)} /><Btn label="Save" onPress={saveWorkers} disabled={pickedWorkers.length === 0} busy={busy} flex={1.4} /></>}
      >
        <Meta>Workers see this session on their dashboard. Pick one or more.</Meta>
        <Chips>
          {workers.map(w => (
            <Chip key={w.id} label={w.name} active={pickedWorkers.includes(w.id)} onPress={() => setPickedWorkers(p => p.includes(w.id) ? p.filter(x => x !== w.id) : [...p, w.id])} />
          ))}
        </Chips>
        <Meta>This changes only this session. For every future session of the tower, set its roster under Societies.</Meta>
      </Sheet>

      <Sheet
        visible={sheet === 'missed'}
        title="Mark session missed"
        onClose={() => setSheet(null)}
        footer={<><Btn variant="ghost" label="Cancel" onPress={() => setSheet(null)} /><Btn variant="danger" label="Mark missed" onPress={markMissed} busy={busy} flex={1.4} /></>}
      >
        <ChipSelect
          label="REASON"
          options={[{ value: 'worker_unavailable', label: 'Worker unavailable' }, { value: 'holiday', label: 'Holiday' }, { value: 'other', label: 'Other' }]}
          value={reason}
          onChange={v => setReason(v as MissedReason)}
        />
        <Field label="NOTES (OPTIONAL)" value={notes} onChangeText={setNotes} multiline />
        <Meta>Residents whose cars were not cleaned get an SMS naming the next cleaning day.</Meta>
      </Sheet>
    </AdminScreen>
  );
}
