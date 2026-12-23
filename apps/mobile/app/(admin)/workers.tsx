import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, View, ActivityIndicator, TouchableOpacity } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import auth from '@react-native-firebase/auth';
import firestore from '@react-native-firebase/firestore';
import { Plus } from 'lucide-react-native';
import { spacing } from '@pc/tokens';
import AdminScreen from '../../components/AdminScreen';
import { showDialog } from '../../components/AppDialog';
import {
  Btn, CallBtn, Card, Chip, Chips, Field, KV, Meta, Mono, Note, Row, SearchBox, Sheet, Stat, StatGrid, Title, listStyle,
} from '../../components/admin/kit';
import { useThemeColors } from '../../theme';
import { adminPost } from '../../lib/webApi';
import { toDate } from '../../lib/sessions';
import { MIN_PASSWORD_LENGTH, USERNAME_HELP, USERNAME_RE } from '../../lib/authFlow';
import { saveWrite } from '../../lib/saveWrite';

interface WorkerRow {
  id: string; name?: string; username?: string; phone?: string; isOnline?: boolean; activeBookingId?: string | null;
  rating?: number; totalJobs?: number; carsCompletedToday?: number; createdAt?: unknown;
  assignedSocietyIds?: string[]; assignedSocietyNames?: string[]; assignedSocietyId?: string | null; assignedSocietyName?: string | null;
}
interface SocietyLite { id: string; name: string }
type StatusFilter = 'All' | 'Available' | 'On job' | 'Off today';

const statusOf = (w: WorkerRow): StatusFilter => (!w.isOnline ? 'Off today' : w.activeBookingId ? 'On job' : 'Available');
const assignedIds = (w: WorkerRow) => w.assignedSocietyIds?.length ? w.assignedSocietyIds : w.assignedSocietyId ? [w.assignedSocietyId] : [];
const assignedNames = (w: WorkerRow) => w.assignedSocietyNames?.length ? w.assignedSocietyNames : w.assignedSocietyName ? [w.assignedSocietyName] : [];

export default function WorkersScreen() {
  const c = useThemeColors();
  const params = useLocalSearchParams<{ id?: string }>();
  const [workers, setWorkers] = useState<WorkerRow[]>([]);
  const [societies, setSocieties] = useState<SocietyLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StatusFilter>('All');
  const [selectedId, setSelectedId] = useState<string | null>(params.id ?? null);
  const [formOpen, setFormOpen] = useState<'add' | 'edit' | 'password' | null>(null);
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => firestore().collection('workers').orderBy('createdAt', 'desc').onSnapshot(
    snap => { setWorkers(snap.docs.map(d => ({ id: d.id, ...d.data() }) as WorkerRow)); setLoading(false); setError(''); },
    err => { setError((err as Error & { code?: string }).code === 'firestore/permission-denied' ? 'Permission denied. This account may not have admin access.' : err.message); setLoading(false); },
  ), []);

  useEffect(() => firestore().collection('societies').where('isActive', '==', true).onSnapshot(
    snap => setSocieties(snap.docs.map(d => ({ id: d.id, name: String(d.data().name ?? '') })).sort((a, b) => a.name.localeCompare(b.name))),
    () => {},
  ), []);

  // Workers from the OTP days have no password and are locked out until one is
  // set. Only the server can see that; without signal the hint is just absent.
  const [signIn, setSignIn] = useState<Record<string, { password: boolean; google: boolean }>>({});
  const loadSignIn = useCallback(() => {
    adminPost<{ workers: typeof signIn }>('/api/admin/worker', { action: 'sign-in-status' })
      .then(res => setSignIn(res.workers)).catch(() => {});
  }, []);
  useEffect(loadSignIn, [loadSignIn, workers.length]);
  const lockedOut = (w: WorkerRow) => Boolean(signIn[w.id]) && !signIn[w.id].password && !signIn[w.id].google;

  const selected = workers.find(w => w.id === selectedId) ?? null;
  useEffect(() => { if (selected) setPicked(assignedIds(selected)); }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const q = search.trim().toLowerCase();
  const shown = useMemo(() => workers.filter(w =>
    (!q || (w.name ?? '').toLowerCase().includes(q) || (w.username ?? '').includes(q) || (w.phone ?? '').includes(q))
    && (filter === 'All' || statusOf(w) === filter)), [workers, q, filter]);

  const online = workers.filter(w => w.isOnline).length;
  const avg = workers.length ? (workers.reduce((n, w) => n + (w.rating ?? 0), 0) / workers.length).toFixed(1) : '—';

  function openAdd() { setName(''); setUsername(''); setPhone(''); setPassword(''); setFormOpen('add'); }
  function openPassword() { setPassword(''); setFormOpen('password'); }
  function openEdit(w: WorkerRow) { setName(w.name ?? ''); setUsername(w.username ?? ''); setPhone((w.phone ?? '').replace(/\D/g, '').slice(-10)); setFormOpen('edit'); }

  async function saveForm() {
    if (formOpen === 'password') { await savePassword(); return; }
    if (!name.trim()) { showDialog('Name required', 'Enter the worker\'s name.'); return; }
    // Indian mobiles are 10 digits starting 6–9; Firebase Auth rejects anything else.
    if (!/^[6-9]\d{9}$/.test(phone)) { showDialog('Check phone', 'Enter a 10-digit mobile number starting with 6, 7, 8 or 9.'); return; }
    if (username ? !USERNAME_RE.test(username) : Boolean(formOpen === 'edit' && selected?.username)) { showDialog('Check username', USERNAME_HELP); return; }
    if (formOpen === 'add' && password.length < MIN_PASSWORD_LENGTH) { showDialog('Check password', `Set a sign-in password of at least ${MIN_PASSWORD_LENGTH} characters.`); return; }
    setBusy(true);
    try {
      if (formOpen === 'edit' && selected) {
        // First, because the server can refuse it (name already taken).
        if (username && username !== selected.username) await adminPost('/api/auth/username', { uid: selected.id, username });
        // Server-side, because the phone number is also what they sign in with.
        const res = await adminPost<{ loginChanged?: boolean }>('/api/admin/worker', { action: 'update', uid: selected.id, name: name.trim(), phone });
        if (res.loginChanged) showDialog('Number changed', `${name.trim()} now signs in with +91 ${phone}. The old number no longer works.`);
      } else {
        // Creates (or finds) the phone-auth user and the workers doc server-side.
        const idToken = await auth().currentUser?.getIdToken();
        const res = await adminPost<{ passwordKept?: boolean }>('/api/admin/create-worker', { name: name.trim(), phone, idToken, password, username: username || undefined });
        showDialog('Worker added', res.passwordKept
          ? `+91 ${phone} already had an account, so its existing password was kept. ${name.trim()} signs in the way they already do.`
          : `${name.trim()} signs in with ${username ? `username ${username} or ` : ''}+91 ${phone} and the password you set. Share it with them in person.`);
      }
      setFormOpen(null);
    } catch (err) {
      showDialog('Could not save worker', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function savePassword() {
    if (!selected) return;
    if (password.length < MIN_PASSWORD_LENGTH) { showDialog('Check password', `Use at least ${MIN_PASSWORD_LENGTH} characters.`); return; }
    setBusy(true);
    try {
      await adminPost('/api/admin/set-worker-password', { uid: selected.id, password });
      setFormOpen(null);
      loadSignIn();
      showDialog('Password set', `${selected.name ?? 'The worker'} can now sign in with ${selected.username ?? selected.phone ?? 'their phone number'} and this password. Any phone they were signed in on is signed out.`);
    } catch (err) {
      showDialog('Could not set password', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function saveAssignments(w: WorkerRow) {
    setBusy(true);
    const chosen = societies.filter(s => picked.includes(s.id));
    try {
      const confirmed = await saveWrite(firestore().collection('workers').doc(w.id).update({
        assignedSocietyIds: chosen.map(s => s.id),
        assignedSocietyNames: chosen.map(s => s.name),
        // Clear the legacy singular fields so old readers don't show stale data.
        assignedSocietyId: null,
        assignedSocietyName: null,
      }));
      if (confirmed) showDialog('Saved', `${w.name ?? 'Worker'} now covers ${chosen.length} societ${chosen.length === 1 ? 'y' : 'ies'}.`);
    } catch (err) {
      showDialog('Could not save', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  function remove(w: WorkerRow) {
    showDialog('Remove worker', `Remove ${w.name ?? 'this worker'}? They lose access to the worker app straight away and come off every tower roster and upcoming cleaning. Past work stays in the logs.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove', style: 'destructive', onPress: async () => {
          try {
            const { unassigned } = await adminPost<{ unassigned: number }>('/api/admin/worker', { action: 'remove', uid: w.id });
            setSelectedId(null);
            if (unassigned > 0) {
              showDialog('Worker removed', `${unassigned} upcoming cleaning${unassigned === 1 ? ' has' : 's have'} no worker now. Assign someone from Schedule.`);
            }
          } catch (err) {
            showDialog('Could not remove', err instanceof Error ? err.message : 'Please try again.');
          }
        },
      },
    ]);
  }

  const assignDirty = selected
    ? picked.length !== assignedIds(selected).length || picked.some(id => !assignedIds(selected).includes(id))
    : false;

  return (
    <AdminScreen
      back
      eyebrow="[TEAM]"
      title="Workers"
      right={
        <TouchableOpacity onPress={openAdd} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }} accessibilityLabel="Add worker">
          <Plus size={22} color={c.fg} strokeWidth={1.5} />
        </TouchableOpacity>
      }
    >
      {loading ? <ActivityIndicator style={{ marginTop: spacing[8] }} color={c.fg3} /> : (
        <FlatList
          data={shown}
          keyExtractor={w => w.id}
          contentContainerStyle={listStyle}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <View style={{ gap: spacing[3] }}>
              <StatGrid>
                <Stat label="WORKERS" value={String(workers.length)} />
                <Stat label="ON DUTY" value={String(online)} />
                <Stat label="AVG RATING" value={avg} />
              </StatGrid>
              <SearchBox value={search} onChangeText={setSearch} placeholder="Search name, username or phone" />
              <Chips>
                {(['All', 'Available', 'On job', 'Off today'] as StatusFilter[]).map(f => <Chip key={f} label={f} active={filter === f} onPress={() => setFilter(f)} />)}
              </Chips>
              {error ? <Note danger>{error}</Note> : null}
            </View>
          }
          ListEmptyComponent={<Note>No workers found.</Note>}
          renderItem={({ item: w }) => {
            const st = statusOf(w);
            const names = assignedNames(w);
            return (
              <Card onPress={() => setSelectedId(w.id)}>
                <Row>
                  <Title>{w.name || '—'}</Title>
                  <CallBtn phone={w.phone} name={w.name} />
                </Row>
                {w.username ? <Mono>@{w.username}</Mono> : null}
                {lockedOut(w) ? <Mono color={c.danger}>CANNOT SIGN IN · SET A PASSWORD</Mono> : null}
                <Mono color={st === 'Available' ? c.success : st === 'On job' ? c.warning : c.fg3}>{st.toUpperCase()}</Mono>
                <Meta>{names.length ? names.join(', ') : 'No society assigned'}</Meta>
                <Mono>{w.carsCompletedToday ?? 0} CARS TODAY · {w.totalJobs ?? 0} JOBS · {typeof w.rating === 'number' ? `${w.rating.toFixed(1)}★` : 'NO RATING'}</Mono>
              </Card>
            );
          }}
        />
      )}

      <Sheet
        visible={Boolean(selected) && formOpen === null}
        title={selected?.name ?? 'Worker'}
        onClose={() => setSelectedId(null)}
        // Four buttons do not fit one row on a phone: "Save societies" takes
        // over the footer only while there is a changed choice to save.
        footer={!selected ? null : assignDirty ? (
          <>
            <Btn variant="ghost" label="Undo" onPress={() => setPicked(assignedIds(selected))} />
            <Btn label="Save societies" onPress={() => saveAssignments(selected)} busy={busy} flex={1.4} />
          </>
        ) : (
          <>
            <Btn variant="danger" label="Remove" onPress={() => remove(selected)} />
            <Btn variant="ghost" label="Edit" onPress={() => openEdit(selected)} />
            <Btn variant="ghost" label="Password" onPress={openPassword} flex={1.2} />
          </>
        )}
      >
        {selected ? (
          <>
            <Row>
              <Meta color={c.fg}>{selected.phone ?? 'No phone'}</Meta>
              <CallBtn phone={selected.phone} name={selected.name} />
            </Row>
            <StatGrid>
              <Stat label="JOBS DONE" value={String(selected.totalJobs ?? 0)} />
              <Stat label="CARS TODAY" value={String(selected.carsCompletedToday ?? 0)} />
            </StatGrid>
            {lockedOut(selected) ? <Note danger>This worker has no password yet, so they cannot sign in. Tap Password to set one.</Note> : null}
            <KV label="Username" value={selected.username ?? 'Not set'} />
            <KV label="Rating" value={typeof selected.rating === 'number' ? `${selected.rating.toFixed(1)} / 5` : '—'} />
            <KV label="Joined" value={selected.createdAt ? toDate(selected.createdAt).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) : '—'} />
            <Mono>ASSIGNED SOCIETIES</Mono>
            {societies.length === 0 ? <Meta>No active societies yet.</Meta> : (
              <Chips>
                {societies.map(s => (
                  <Chip
                    key={s.id}
                    label={s.name}
                    active={picked.includes(s.id)}
                    onPress={() => setPicked(p => p.includes(s.id) ? p.filter(x => x !== s.id) : [...p, s.id])}
                  />
                ))}
              </Chips>
            )}
            <Meta>Per-tower rosters (who gets each tower's sessions) are set under Societies.</Meta>
          </>
        ) : null}
      </Sheet>

      <Sheet
        visible={formOpen !== null}
        title={formOpen === 'password' ? `Set password · ${selected?.name ?? 'Worker'}` : formOpen === 'edit' ? 'Edit worker' : 'Add worker'}
        onClose={() => setFormOpen(null)}
        footer={
          <>
            <Btn variant="ghost" label="Cancel" onPress={() => setFormOpen(null)} />
            <Btn label={formOpen === 'password' ? 'Set password' : formOpen === 'edit' ? 'Save changes' : 'Add worker'} onPress={saveForm} busy={busy} flex={1.4} />
          </>
        }
      >
        {formOpen === 'password' ? (
          <>
            <Field
              label="NEW PASSWORD"
              value={password}
              onChangeText={setPassword}
              placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
            />
            <Meta>The worker signs in with {selected?.username ?? selected?.phone ?? 'their phone number'} and this password. Setting it signs them out everywhere.</Meta>
          </>
        ) : (
          <>
            <Field label="FULL NAME" value={name} onChangeText={setName} placeholder="Ravi Kumar" autoFocus />
            <Field
              label="USERNAME"
              value={username}
              onChangeText={t => setUsername(t.toLowerCase().replace(/\s/g, ''))}
              placeholder="ravi.kumar"
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={20}
            />
            <Field
              label="MOBILE NUMBER (+91)"
              value={phone}
              onChangeText={t => setPhone(t.replace(/\D/g, '').slice(0, 10))}
              placeholder="98765 43210"
              keyboardType="number-pad"
              maxLength={10}
            />
            {formOpen === 'add' ? (
              <>
                <Field
                  label="SIGN-IN PASSWORD"
                  value={password}
                  onChangeText={setPassword}
                  placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Meta>The worker signs in with their username or this number, and this password.</Meta>
              </>
            ) : null}
          </>
        )}
      </Sheet>
    </AdminScreen>
  );
}
