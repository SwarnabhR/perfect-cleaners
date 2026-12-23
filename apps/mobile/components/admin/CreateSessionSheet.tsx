import { useEffect, useMemo, useState } from 'react';
import firestore from '@react-native-firebase/firestore';
import { buildSessionCars, type SocietyCarSourceCustomer } from '@pc/firebase/src/societyCars';
import { computeSessionStartAt, resolveTowerStartMinutes } from '@pc/firebase/src/sessionTime';
import { showDialog } from '../AppDialog';
import { Btn, Chip, ChipSelect, Chips, Meta, Mono, Sheet } from './kit';
import { useThemeColors } from '../../theme';
import { saveWrite } from '../../lib/saveWrite';
import { adminPost } from '../../lib/webApi';

interface SocietyLite { id: string; name: string; towers: string[]; roster: Record<string, string[]> }
interface WorkerLite { id: string; name: string }

/** YYYY-MM-DD for the next `n` days, in local time. */
function upcomingDays(n: number) {
  const out: { key: string; label: string }[] = [];
  const d = new Date();
  for (let i = 0; i < n; i++) {
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
    const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    const label = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : day.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
    out.push({ key, label });
  }
  return out;
}

// Manual session creation — the same id scheme, overwrite guard and car-list
// builder as the web schedule page and the generate-sessions cron.
export default function CreateSessionSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const c = useThemeColors();
  const [societies, setSocieties] = useState<SocietyLite[]>([]);
  const [workers, setWorkers] = useState<WorkerLite[]>([]);
  const [societyId, setSocietyId] = useState('');
  const [tower, setTower] = useState('');
  const [date, setDate] = useState('');
  const [type, setType] = useState<'wash' | 'deep-clean'>('wash');
  const [workerIds, setWorkerIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const days = useMemo(() => upcomingDays(14), [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!visible) return;
    setSocietyId(''); setTower(''); setDate(days[0]?.key ?? ''); setType('wash'); setWorkerIds([]);
    const u1 = firestore().collection('societies').onSnapshot(snap => setSocieties(snap.docs.map(d => ({
      id: d.id, name: String(d.data().name ?? ''), towers: (d.data().towers as string[] | undefined) ?? [],
      roster: (d.data().towerWorkerAssignments as Record<string, string[]> | undefined) ?? {},
    })).sort((a, b) => a.name.localeCompare(b.name))), () => {});
    const u2 = firestore().collection('workers').onSnapshot(snap => setWorkers(snap.docs.map(d => ({ id: d.id, name: String(d.data().name ?? 'Worker') }))
      .sort((a, b) => a.name.localeCompare(b.name))), () => {});
    return () => { u1(); u2(); };
  }, [visible, days]);

  const society = societies.find(s => s.id === societyId);

  async function create() {
    if (!society || !tower || !date || workerIds.length === 0) return;
    setBusy(true);
    try {
      const scheduledDate = new Date(date); // date-only ISO parses as UTC midnight, same as the web form
      const slug = tower.trim().replace(/\s+/g, '-');
      const base = `${society.id}_${slug}_${date}`;
      const sessionId = type === 'deep-clean' ? `${base}_deep` : base;
      const altId = type === 'deep-clean' ? base : `${base}_deep`;
      const col = firestore().collection('cleaningSessions');
      // Never overwrite an existing session for this tower and date: that would wipe its progress.
      const [a, b] = await Promise.all([col.doc(sessionId).get(), col.doc(altId).get()]);
      if (a.exists() || b.exists()) {
        showDialog('Session exists', 'A session for this tower and date already exists. Open it from the schedule to reassign or edit.');
        return;
      }
      const [recs, cfgs] = await Promise.all([
        firestore().collection('customerSocietyRecords')
          .where('societyId', '==', society.id).where('tower', '==', tower).where('status', '==', 'active').get(),
        firestore().collection('societyBillingConfig').where('societyId', '==', society.id).where('tower', '==', tower).limit(1).get(),
      ]);
      // start-sessions only promotes sessions that carry startAt.
      const startAt = computeSessionStartAt(scheduledDate, resolveTowerStartMinutes(cfgs.docs[0]?.data()));
      const cars = buildSessionCars(recs.docs.map(d => d.data() as SocietyCarSourceCustomer), scheduledDate, type);
      if (type === 'deep-clean' && cars.length === 0) {
        showDialog('No deep cleans', 'No residents in this tower have deep cleaning for that date.');
        return;
      }
      const taskCounts = cars.map(car => Object.values(car.services ?? {}));
      const confirmed = await saveWrite(col.doc(sessionId).set({
        societyId: society.id, societyName: society.name, tower,
        scheduledDate, startAt, sessionType: type, status: 'scheduled', cars,
        totalCars: taskCounts.reduce((n, t) => n + t.filter(x => x.status !== 'skipped').length, 0),
        completedCars: 0,
        skippedCars: taskCounts.reduce((n, t) => n + t.filter(x => x.status === 'skipped').length, 0),
        workerIds,
        workerNames: workers.filter(w => workerIds.includes(w.id)).map(w => w.name),
        createdAt: firestore.FieldValue.serverTimestamp(),
        updatedAt: firestore.FieldValue.serverTimestamp(),
      }));
      onClose();
      if (!confirmed) return;
      // The session exists either way; only the workers' alert can be lost here.
      const alerted = await adminPost('/api/admin/assign-workers', { sessionId, workerIds, isNew: true }).then(() => true, () => false);
      showDialog('Session created', `${society.name} · ${tower}, ${cars.length} car${cars.length === 1 ? '' : 's'}.${alerted ? '' : ' The workers could not be alerted, so please tell them.'}`);
    } catch (err) {
      showDialog('Could not create session', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      visible={visible}
      title="New session"
      onClose={onClose}
      footer={<><Btn variant="ghost" label="Cancel" onPress={onClose} /><Btn label="Create" onPress={create} disabled={!society || !tower || !date || workerIds.length === 0} busy={busy} flex={1.4} /></>}
    >
      <Meta>Sessions are generated automatically. Use this only for an extra or catch-up cleaning.</Meta>
      <ChipSelect
        label="SOCIETY"
        options={societies.map(s => ({ value: s.id, label: s.name }))}
        value={societyId}
        onChange={id => { setSocietyId(id); setTower(''); setWorkerIds([]); }}
      />
      {society ? (
        society.towers.length ? (
          <ChipSelect
            label="TOWER"
            options={society.towers.map(t => ({ value: t, label: t }))}
            value={tower}
            onChange={t => { setTower(t); setWorkerIds(society.roster[t] ?? []); }}
          />
        ) : <Meta color={c.warning}>This society has no towers yet.</Meta>
      ) : null}
      <ChipSelect label="DATE" options={days.map(d => ({ value: d.key, label: d.label }))} value={date} onChange={setDate} />
      <ChipSelect
        label="TYPE"
        options={[{ value: 'wash', label: 'Wash' }, { value: 'deep-clean', label: 'Deep clean' }]}
        value={type}
        onChange={v => setType(v as 'wash' | 'deep-clean')}
      />
      <Mono>WORKERS{tower && society?.roster[tower]?.length ? ' · PREFILLED FROM TOWER ROSTER' : ''}</Mono>
      <Chips>
        {workers.map(w => (
          <Chip key={w.id} label={w.name} active={workerIds.includes(w.id)} onPress={() => setWorkerIds(p => p.includes(w.id) ? p.filter(x => x !== w.id) : [...p, w.id])} />
        ))}
      </Chips>
    </Sheet>
  );
}
