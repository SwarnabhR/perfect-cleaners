import { useEffect, useMemo, useState } from 'react';
import { View, TouchableOpacity } from 'react-native';
import firestore from '@react-native-firebase/firestore';
import { Trash2 } from 'lucide-react-native';
import { spacing } from '@pc/tokens';
import { showDialog } from '../AppDialog';
import {
  Actions, Btn, Card, Chip, ChipSelect, Chips, DayPicker, Field, Meta, Mono, Row, Sheet, ToggleRow, inr,
} from './kit';
import { useThemeColors } from '../../theme';
import { formatClock, toDate } from '../../lib/sessions';
import { adminPost } from '../../lib/webApi';
import { postOrQueue } from '../../lib/outbox';
import { saveWrite } from '../../lib/saveWrite';

// Society-resident flows from the web customer-enrollments page that the People
// tab's inline editor does not cover: adding a resident directly, the per-date
// schedule (skip / reschedule / permanent time), and the cleaning plan.

export interface ResidentRecord {
  id: string; customerId?: string; customerName?: string; customerPhone?: string;
  societyId?: string; societyName?: string; tower?: string;
  unitNumber?: string; parkingNumber?: string; parkingLevel?: string;
  cars?: { plate: string; make: string; model: string; category?: string }[];
  preferredCleaningTime?: number; preferredCleaningDays?: number[]; permanentTime?: number;
  skipDates?: unknown[]; rescheduledSlots?: { date: unknown; fromTime: number; toTime: number }[];
  status?: string; paymentStatus?: string; paymentMethod?: string; paymentNotes?: string;
  monthlyFee?: number; pendingAmount?: number; tier?: string;
  deepCleanAvailable?: boolean; deepCleanEnabled?: boolean; deepCleanFee?: number;
  deepCleanFrequency?: 'weekly' | 'daily' | 'one-time'; deepCleanDay?: number; deepCleanOneTimeScheduledDate?: unknown;
}

type Tier = 'normal' | 'premium' | 'ultra';
type DeepFrequency = 'weekly' | 'daily' | 'one-time';
interface CarRow { plate: string; make: string; model: string; category: 'car' | 'two-wheeler' }
interface TowerConfig {
  tierPricing?: { normal: number; premium: number; ultra: number }; twoWheelerFee?: number; monthlyFee?: number;
  cleaningSchedule?: string; cleaningDays?: number[]; billingFrequency?: string;
  availableParkingLevels?: string[]; deepClean?: { fee?: number; frequency?: string };
}

// Same slots as the web enrollment form: 5:45 AM, then every half hour 6:00–11:00 AM.
export const TIME_OPTIONS = [5.75, ...Array.from({ length: 11 }, (_, i) => 6 + i * 0.5)].map(v => ({ value: v, label: formatClock(v) }));
const PAYMENT_METHODS = ['phone', 'upi', 'cash', 'card'];
const NAME_TO_DAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const shortDate = (d: Date) => d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

function towerDays(cfg?: TowerConfig): number[] {
  if (cfg?.cleaningDays?.length) return cfg.cleaningDays;
  return ((cfg?.cleaningSchedule ?? '').split('·')[0] ?? '').split(',').map(d => NAME_TO_DAY[d.trim()]).filter(d => d !== undefined);
}

function upcomingDates(days: number[], n: number): Date[] {
  const out: Date[] = [];
  const cur = new Date(); cur.setHours(0, 0, 0, 0);
  for (let i = 0; out.length < n && i < 400; i++) {
    if (days.includes(cur.getDay())) out.push(new Date(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

async function loadTowerConfig(societyId?: string, tower?: string): Promise<TowerConfig | undefined> {
  if (!societyId || !tower) return undefined;
  const snap = await firestore().collection('societyBillingConfig').where('societyId', '==', societyId).where('tower', '==', tower).limit(1).get();
  return snap.docs[0]?.data() as TowerConfig | undefined;
}

/** Reflect a record change on already-generated future sessions. Best-effort. */
async function resync(r: { id: string; societyId?: string; tower?: string; customerId?: string }) {
  try {
    await adminPost('/api/admin/resync-sessions', { recordId: r.id, societyId: r.societyId, tower: r.tower, customerId: r.customerId });
  } catch { /* the record is saved either way; the next generate-sessions run picks it up */ }
}

function TimeChips({ value, onChange, label }: { value: number; onChange: (v: number) => void; label?: string }) {
  return <ChipSelect label={label} options={TIME_OPTIONS} value={value} onChange={onChange} />;
}

// ─── Add resident ─────────────────────────────────────────────────────────────

interface SocietyLite { id: string; name: string; towers: string[] }

export function AddResidentSheet({ visible, onClose, onSaved }: { visible: boolean; onClose: () => void; onSaved: () => void }) {
  const c = useThemeColors();
  const [societies, setSocieties] = useState<SocietyLite[]>([]);
  const [cfg, setCfg] = useState<TowerConfig | undefined>(undefined);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [societyId, setSocietyId] = useState('');
  const [tower, setTower] = useState('');
  const [unit, setUnit] = useState('');
  const [parkingNumber, setParkingNumber] = useState('');
  const [parkingLevel, setParkingLevel] = useState('');
  const [cars, setCars] = useState<CarRow[]>([{ plate: '', make: '', model: '', category: 'car' }]);
  const [time, setTime] = useState(9);
  const [days, setDays] = useState<number[]>([]);
  const [tier, setTier] = useState<Tier>('normal');
  const [deepEnabled, setDeepEnabled] = useState(false);
  const [deepFee, setDeepFee] = useState('');
  const [deepFrequency, setDeepFrequency] = useState<DeepFrequency>('weekly');
  const [deepDay, setDeepDay] = useState(1);
  const [method, setMethod] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setName(''); setPhone(''); setSocietyId(''); setTower(''); setUnit(''); setParkingNumber(''); setParkingLevel('');
    setCars([{ plate: '', make: '', model: '', category: 'car' }]); setTime(9); setDays([]); setTier('normal');
    setDeepEnabled(false); setDeepFee(''); setDeepFrequency('weekly'); setDeepDay(1); setMethod(''); setNotes(''); setCfg(undefined);
    return firestore().collection('societies').where('isActive', '==', true).onSnapshot(
      snap => setSocieties(snap.docs.map(d => ({ id: d.id, name: String(d.data().name ?? ''), towers: (d.data().towers as string[] | undefined) ?? [] }))
        .sort((a, b) => a.name.localeCompare(b.name))),
      () => {},
    );
  }, [visible]);

  useEffect(() => {
    setCfg(undefined);
    loadTowerConfig(societyId, tower).then(x => {
      setCfg(x);
      if (x?.deepClean?.fee) setDeepFee(String(x.deepClean.fee));
    }).catch(() => {});
  }, [societyId, tower]);

  const society = societies.find(s => s.id === societyId);
  const cleaned = cars.filter(x => x.plate.trim() || x.make.trim() || x.model.trim());
  const hasTwo = cleaned.some(x => x.category === 'two-wheeler');
  const baseFee = cfg?.tierPricing ? cfg.tierPricing[tier] : (cfg?.monthlyFee ?? 500);
  const fee = baseFee + (hasTwo ? cfg?.twoWheelerFee ?? 0 : 0);
  const valid = name.trim() && (phone.length === 0 || phone.length === 10) && society && tower && unit.trim()
    && cleaned.length > 0 && cleaned.every(x => x.plate.trim());

  const updateCar = (i: number, patch: Partial<CarRow>) => setCars(cs => cs.map((x, idx) => (idx === i ? { ...x, ...patch } : x)));

  async function save() {
    if (!valid || !society) {
      showDialog('Missing details', 'Name, society, tower, flat and at least one vehicle plate are required. A phone number, if given, must be 10 digits.');
      return;
    }
    setBusy(true);
    try {
      // Admin enrolment is the verification step, so the record goes straight to active.
      // Tower + flat (or phone) is the identity: these residents may never have an account.
      const identity = phone ? phone : unit.trim().toUpperCase().replace(/\s+/g, '');
      const customerId = `admin_${identity}`;
      const recordId = `${customerId}_${society.id}_${tower}`;
      const ref = firestore().collection('customerSocietyRecords').doc(recordId);
      if ((await ref.get()).exists()) {
        showDialog('Already enrolled', phone ? 'This phone number is already enrolled in this tower.' : 'This flat is already enrolled in this tower.');
        return;
      }
      const deepAvailable = Boolean(cfg?.deepClean);
      const vehicles = cleaned.map(x => ({ plate: x.plate.trim().toUpperCase(), make: x.make.trim(), model: x.model.trim(), category: x.category }));
      const nextBilling = new Date(); nextBilling.setMonth(nextBilling.getMonth() + 1, 1); nextBilling.setHours(0, 0, 0, 0);
      await ref.set({
        customerId,
        customerName: name.trim(),
        ...(phone ? { customerPhone: `+91${phone}` } : {}),
        societyId: society.id, societyName: society.name, tower,
        unitNumber: unit.trim(), parkingNumber: parkingNumber.trim(), parkingLevel,
        cars: vehicles,
        preferredCleaningTime: time, preferredCleaningDays: days,
        ...(cfg?.tierPricing ? { tier } : {}),
        monthlyFee: fee,
        paymentMethod: method, paymentNotes: notes.trim(),
        signupSource: 'bulk_import',
        status: 'active',
        billingFrequency: cfg?.billingFrequency ?? 'monthly',
        deepCleanAvailable: deepAvailable,
        deepCleanEnabled: deepEnabled && deepAvailable,
        deepCleanFee: Number(deepFee) || cfg?.deepClean?.fee || 0,
        deepCleanFrequency: deepFrequency,
        deepCleanDay: deepDay,
        nextBillingDate: nextBilling,
        paymentStatus: method ? 'verified' : 'not_verified',
        skipDates: [], rescheduledSlots: [],
        createdAt: firestore.FieldValue.serverTimestamp(),
        updatedAt: firestore.FieldValue.serverTimestamp(),
      });
      firestore().collection('societies').doc(society.id).update({
        activeResidents: firestore.FieldValue.increment(1),
        vehicleCount: firestore.FieldValue.increment(vehicles.length),
      }).catch(() => {});
      await resync({ id: recordId, societyId: society.id, tower, customerId });
      if (phone) {
        // Often the only message a non-app resident ever gets.
        const start = new Date(Date.now() + 7 * 86_400_000).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
        adminPost('/api/notification/send', {
          type: 'approval', recipientPhone: `+91${phone}`, recipientName: name.trim(),
          data: { customerId: `+91${phone}`, societyName: society.name, tower, schedule: cfg?.cleaningSchedule ?? 'Mon, Wed, Fri · 9:00 AM', startDate: start },
        }).catch(() => {});
      }
      onSaved();
      onClose();
      showDialog('Resident added', `${name.trim()} is active${phone ? ' and has been sent a welcome SMS' : ''}.`);
    } catch (err) {
      showDialog('Could not add resident', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      visible={visible}
      title="Add resident"
      onClose={onClose}
      footer={<><Btn variant="ghost" label="Cancel" onPress={onClose} /><Btn label="Add resident" onPress={save} busy={busy} flex={1.4} /></>}
    >
      <Meta>For residents who will not sign up themselves. They go straight to active.</Meta>
      <Field label="FULL NAME" value={name} onChangeText={setName} />
      <Field label="MOBILE (OPTIONAL, 10 DIGITS)" value={phone} onChangeText={t => setPhone(t.replace(/\D/g, '').slice(0, 10))} keyboardType="number-pad" maxLength={10} />
      <ChipSelect label="SOCIETY" options={societies.map(s => ({ value: s.id, label: s.name }))} value={societyId} onChange={id => { setSocietyId(id); setTower(''); }} />
      {society ? (society.towers.length
        ? <ChipSelect label="TOWER" options={society.towers.map(t => ({ value: t, label: t }))} value={tower} onChange={setTower} />
        : <Meta color={c.warning}>This society has no towers yet.</Meta>) : null}
      {tower && !cfg ? <Meta color={c.warning}>This tower has no pricing yet. The fee defaults to ₹500.</Meta> : null}
      <Row>
        <Field label="FLAT / UNIT" value={unit} onChangeText={setUnit} />
        <Field label="PARKING SLOT" value={parkingNumber} onChangeText={setParkingNumber} />
      </Row>
      {cfg?.availableParkingLevels?.length ? (
        <ChipSelect
          label="PARKING LEVEL"
          options={cfg.availableParkingLevels.map(l => ({ value: l, label: l }))}
          value={parkingLevel}
          onChange={l => setParkingLevel(parkingLevel === l ? '' : l)}
        />
      ) : null}

      <Row>
        <Mono>VEHICLES</Mono>
        {cars.length < 4 ? <Btn small variant="ghost" label="Add vehicle" onPress={() => setCars(cs => [...cs, { plate: '', make: '', model: '', category: 'car' }])} /> : null}
      </Row>
      {cars.map((car, i) => (
        <Card key={i}>
          <Row>
            <Chips>
              <Chip label="Car" active={car.category === 'car'} onPress={() => updateCar(i, { category: 'car' })} />
              <Chip label="2W" active={car.category === 'two-wheeler'} onPress={() => updateCar(i, { category: 'two-wheeler' })} />
            </Chips>
            {cars.length > 1 ? (
              <TouchableOpacity onPress={() => setCars(cs => cs.filter((_, idx) => idx !== i))} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }} accessibilityLabel="Remove vehicle">
                <Trash2 size={16} color={c.danger} strokeWidth={1.5} />
              </TouchableOpacity>
            ) : null}
          </Row>
          <Field value={car.plate} onChangeText={t => updateCar(i, { plate: t.toUpperCase() })} placeholder="Plate, e.g. DL 01 AB 1234" autoCapitalize="characters" maxLength={16} />
          <Row>
            <Field value={car.make} onChangeText={t => updateCar(i, { make: t })} placeholder="Make" />
            <Field value={car.model} onChangeText={t => updateCar(i, { model: t })} placeholder="Model" />
          </Row>
        </Card>
      ))}
      {hasTwo && !cfg?.twoWheelerFee ? <Meta color={c.warning}>This tower has no two-wheeler price set.</Meta> : null}

      <TimeChips label="CLEANING TIME" value={time} onChange={setTime} />
      <DayPicker label="DAYS (NONE = ALL TOWER DAYS)" value={days} onChange={setDays} />
      {cfg?.tierPricing ? (
        <ChipSelect
          label="TIER"
          options={(['normal', 'premium', 'ultra'] as Tier[]).map(t => ({ value: t, label: `${t} ${inr(cfg.tierPricing![t])}` }))}
          value={tier}
          onChange={t => setTier(t as Tier)}
        />
      ) : null}
      <Mono>FEE {inr(fee)}{cfg?.billingFrequency === 'per-day' ? ' / CLEAN' : cfg?.billingFrequency === 'one-time' ? ' ONE-TIME' : ' / MONTH'}</Mono>

      {cfg?.deepClean ? (
        <>
          <ToggleRow label="Deep clean" hint="Tower offers a deep-clean add-on" value={deepEnabled} onChange={setDeepEnabled} />
          {deepEnabled ? (
            <>
              <ChipSelect options={[{ value: 'weekly', label: 'Weekly' }, { value: 'daily', label: 'Daily' }, { value: 'one-time', label: 'One-time' }]} value={deepFrequency} onChange={v => setDeepFrequency(v as DeepFrequency)} />
              {deepFrequency === 'weekly' ? <ChipSelect label="DEEP CLEAN DAY" options={['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => ({ value: i, label: d }))} value={deepDay} onChange={setDeepDay} /> : null}
              <Field label="DEEP CLEAN FEE (₹)" value={deepFee} onChangeText={t => setDeepFee(t.replace(/\D/g, ''))} keyboardType="number-pad" />
            </>
          ) : null}
        </>
      ) : null}

      <ChipSelect label="PAYMENT METHOD (IF VERIFIED)" options={PAYMENT_METHODS.map(m => ({ value: m, label: m }))} value={method} onChange={m => setMethod(method === m ? '' : m)} />
      <Field label="PAYMENT NOTES" value={notes} onChangeText={setNotes} />
    </Sheet>
  );
}

// ─── Schedule: skip a date, reschedule one date, permanent time ───────────────

export function ResidentScheduleSheet({ record, onClose, onChanged }: {
  record: ResidentRecord | null; onClose: () => void; onChanged: (patch: Partial<ResidentRecord>) => void;
}) {
  const c = useThemeColors();
  const [days, setDays] = useState<number[]>([]);
  const [skips, setSkips] = useState<Date[]>([]);
  const [slots, setSlots] = useState<{ date: Date; fromTime: number; toTime: number }[]>([]);
  const [permanent, setPermanent] = useState(9);
  const [openDate, setOpenDate] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!record) return;
    setSkips((record.skipDates ?? []).map(toDate));
    setSlots((record.rescheduledSlots ?? []).map(s => ({ ...s, date: toDate(s.date) })));
    setPermanent(record.permanentTime ?? record.preferredCleaningTime ?? 9);
    setOpenDate(null);
    setDays([]);
    loadTowerConfig(record.societyId, record.tower).then(cfg => setDays(towerDays(cfg))).catch(() => {});
  }, [record]);

  const dates = useMemo(() => {
    const d = record?.preferredCleaningDays?.length ? record.preferredCleaningDays : days;
    return d.length ? upcomingDates(d, 8) : [];
  }, [record, days]);

  async function write(patch: Record<string, unknown>, local: Partial<ResidentRecord>) {
    if (!record) return false;
    setBusy(true);
    try {
      const saved = firestore().collection('customerSocietyRecords').doc(record.id)
        .set({ ...patch, updatedAt: firestore.FieldValue.serverTimestamp() }, { merge: true });
      const confirmed = await saveWrite(saved);
      onChanged(local);
      // The server rebuilds upcoming sessions from the record, so it has to have the change first.
      if (confirmed) await resync(record);
      else void saved.then(() => resync(record)).catch(() => {});
      return true;
    } catch (err) {
      showDialog('Could not save', err instanceof Error ? err.message : 'Please try again.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function toggleSkip(d: Date) {
    const next = skips.some(x => sameDay(x, d)) ? skips.filter(x => !sameDay(x, d)) : [...skips, d];
    if (await write({ skipDates: next }, { skipDates: next })) setSkips(next);
  }

  async function setSlot(d: Date, toTime: number | null) {
    const next = toTime === null
      ? slots.filter(s => !sameDay(s.date, d))
      : slots.some(s => sameDay(s.date, d))
        ? slots.map(s => (sameDay(s.date, d) ? { ...s, toTime } : s))
        : [...slots, { date: d, fromTime: permanent, toTime }];
    if (await write({ rescheduledSlots: next }, { rescheduledSlots: next })) { setSlots(next); setOpenDate(null); }
  }

  async function savePermanent(h: number) {
    if (await write({ permanentTime: h }, { permanentTime: h })) setPermanent(h);
  }

  return (
    <Sheet visible={record !== null} title={record ? `Schedule · ${record.customerName ?? ''}` : 'Schedule'} onClose={onClose}>
      {record ? (
        <>
          <Meta>{[record.societyName, record.tower, record.unitNumber && `Flat ${record.unitNumber}`].filter(Boolean).join(' · ')}</Meta>
          <TimeChips label="PERMANENT TIME (EVERY CLEANING)" value={permanent} onChange={savePermanent} />
          <Mono>NEXT CLEANING DAYS · SKIP OR MOVE ONE DATE</Mono>
          {dates.length === 0 ? <Meta>This tower has no cleaning days set under Tower pricing.</Meta> : dates.map(d => {
            const skipped = skips.some(x => sameDay(x, d));
            const slot = slots.find(s => sameDay(s.date, d));
            const open = openDate === d.getTime();
            return (
              <Card key={d.getTime()} style={{ opacity: skipped ? 0.6 : 1 }}>
                <Row>
                  <Meta color={c.fg}>{shortDate(d)}</Meta>
                  <Mono color={skipped ? c.danger : slot ? c.info : c.fg3}>
                    {skipped ? 'SKIPPED' : formatClock(slot ? slot.toTime : permanent)}{slot && !skipped ? ' · MOVED' : ''}
                  </Mono>
                </Row>
                <Actions>
                  <Btn small variant={skipped ? 'primary' : 'ghost'} label={skipped ? 'Undo skip' : 'Skip'} onPress={() => toggleSkip(d)} disabled={busy} />
                  {!skipped ? <Btn small variant="ghost" label={open ? 'Close' : 'Move time'} onPress={() => setOpenDate(open ? null : d.getTime())} disabled={busy} /> : null}
                  {slot && !skipped ? <Btn small variant="ghost" label="Reset" onPress={() => setSlot(d, null)} disabled={busy} /> : null}
                </Actions>
                {open ? (
                  <View style={{ marginTop: spacing[2] }}>
                    <TimeChips value={slot?.toTime ?? permanent} onChange={h => setSlot(d, h)} />
                  </View>
                ) : null}
              </Card>
            );
          })}
          <Meta>Changes apply to sessions already scheduled for these dates.</Meta>
        </>
      ) : null}
    </Sheet>
  );
}

// ─── Plan: days, deep clean, payment details ──────────────────────────────────

export function ResidentPlanSheet({ record, onClose, onChanged }: {
  record: ResidentRecord | null; onClose: () => void; onChanged: (patch: Partial<ResidentRecord>) => void;
}) {
  const c = useThemeColors();
  const [cfg, setCfg] = useState<TowerConfig | undefined>(undefined);
  const [days, setDays] = useState<number[]>([]);
  const [deepAvailable, setDeepAvailable] = useState(false);
  const [deepEnabled, setDeepEnabled] = useState(false);
  const [deepFee, setDeepFee] = useState('');
  const [deepFrequency, setDeepFrequency] = useState<DeepFrequency>('weekly');
  const [deepDay, setDeepDay] = useState(1);
  const [method, setMethod] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!record) return;
    setDays(record.preferredCleaningDays ?? []);
    setDeepAvailable(record.deepCleanAvailable ?? Boolean(record.deepCleanEnabled));
    setDeepEnabled(record.deepCleanEnabled ?? false);
    setDeepFee(record.deepCleanFee ? String(record.deepCleanFee) : '');
    setDeepFrequency(record.deepCleanFrequency ?? 'weekly');
    setDeepDay(record.deepCleanDay ?? 1);
    setMethod(record.paymentMethod ?? '');
    setNotes(record.paymentNotes ?? '');
    setCfg(undefined);
    loadTowerConfig(record.societyId, record.tower).then(setCfg).catch(() => {});
  }, [record]);

  const allowed = towerDays(cfg);

  async function save() {
    if (!record) return;
    setBusy(true);
    const patch = {
      preferredCleaningDays: days,
      deepCleanAvailable: deepAvailable,
      deepCleanEnabled: deepEnabled && deepAvailable,
      deepCleanFee: Number(deepFee) || 0,
      deepCleanFrequency: deepFrequency,
      deepCleanDay: deepDay,
      paymentMethod: method,
      paymentNotes: notes.trim(),
    };
    try {
      const saved = firestore().collection('customerSocietyRecords').doc(record.id)
        .set({ ...patch, updatedAt: firestore.FieldValue.serverTimestamp() }, { merge: true });
      const confirmed = await saveWrite(saved);
      onChanged(patch);
      // The server rebuilds upcoming sessions from the record, so it has to have the change first.
      if (confirmed) await resync(record);
      else void saved.then(() => resync(record)).catch(() => {});
      onClose();
    } catch (err) {
      showDialog('Could not save', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      visible={record !== null}
      title={record ? `Plan · ${record.customerName ?? ''}` : 'Plan'}
      onClose={onClose}
      footer={<><Btn variant="ghost" label="Cancel" onPress={onClose} /><Btn label="Save plan" onPress={save} busy={busy} flex={1.4} /></>}
    >
      {record ? (
        <>
          <DayPicker label="CLEANING DAYS (NONE = ALL TOWER DAYS)" value={days} onChange={setDays} />
          {allowed.length ? (
            <Meta>Tower cleans on {allowed.map(d => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', ')}. Days outside these never get a session.</Meta>
          ) : null}
          {days.some(d => allowed.length && !allowed.includes(d)) ? <Meta color={c.warning}>Some chosen days are not tower cleaning days.</Meta> : null}

          <ToggleRow label="Deep clean available" hint={cfg?.deepClean ? 'Tower offers a deep-clean add-on' : 'Tower has no deep-clean add-on configured'} value={deepAvailable} onChange={setDeepAvailable} />
          {deepAvailable ? (
            <>
              <ToggleRow label="Deep clean enabled" value={deepEnabled} onChange={setDeepEnabled} />
              <ChipSelect options={[{ value: 'weekly', label: 'Weekly' }, { value: 'daily', label: 'Daily' }, { value: 'one-time', label: 'One-time' }]} value={deepFrequency} onChange={v => setDeepFrequency(v as DeepFrequency)} />
              {deepFrequency === 'weekly' ? <ChipSelect label="DEEP CLEAN DAY" options={['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => ({ value: i, label: d }))} value={deepDay} onChange={setDeepDay} /> : null}
              <Field label="DEEP CLEAN FEE (₹)" value={deepFee} onChangeText={t => setDeepFee(t.replace(/\D/g, ''))} keyboardType="number-pad" />
            </>
          ) : null}

          <ChipSelect label="PAYMENT METHOD" options={PAYMENT_METHODS.map(m => ({ value: m, label: m }))} value={method} onChange={m => setMethod(method === m ? '' : m)} />
          <Field label="PAYMENT NOTES" value={notes} onChangeText={setNotes} />
          <Meta>Name, phone, flat, vehicles and tier are under Edit details.</Meta>
        </>
      ) : null}
    </Sheet>
  );
}

// ─── Remove ───────────────────────────────────────────────────────────────────

/**
 * Delete residents' records, same steps as the web enrolments page's remove
 * (one or many): delete each record, take active ones off their society's
 * roster counters, and strip them from already-generated future sessions.
 *
 * Works without signal: the Firestore deletes and counter updates are not
 * awaited (offline their promises only settle once the server has them, so
 * awaiting would hang), and the session resync goes through the outbox, which
 * replays it on reconnect. Returns how many resync calls were queued offline.
 */
export async function removeResidents(records: ResidentRecord[]): Promise<{ queued: number }> {
  const db = firestore();
  const perSociety = new Map<string, { residents: number; vehicles: number }>();
  for (const r of records) {
    db.collection('customerSocietyRecords').doc(r.id).delete()
      .catch(err => console.warn('[removeResidents] delete failed:', r.id, err?.message));
    // Only active records count towards the roster — paused ones were subtracted on pause.
    if (r.status === 'active' && r.societyId) {
      const s = perSociety.get(r.societyId) ?? { residents: 0, vehicles: 0 };
      s.residents += 1;
      s.vehicles += r.cars?.length ?? 1;
      perSociety.set(r.societyId, s);
    }
  }
  perSociety.forEach((s, societyId) => {
    db.collection('societies').doc(societyId).update({
      activeResidents: firestore.FieldValue.increment(-s.residents),
      vehicleCount: firestore.FieldValue.increment(-s.vehicles),
    }).catch(() => {});
  });

  // Strip their rows from each tower's already-generated future sessions.
  // `previous` set to the same tower drives the route's removal path.
  let queued = 0;
  for (const r of records) {
    if (!r.customerId || !r.societyId || !r.tower) continue;
    try {
      const res = await postOrQueue('/api/admin/resync-sessions', {
        recordId: r.id, societyId: r.societyId, tower: r.tower, customerId: r.customerId,
        previous: { societyId: r.societyId, tower: r.tower },
      });
      if (res.queued) queued++;
    } catch {
      // Server refused — the record is gone either way; the cleanup cron
      // drops cars whose record no longer exists.
    }
  }
  return { queued };
}

export function confirmRemoveResident(r: ResidentRecord, onRemoved: (queued: boolean) => void) {
  showDialog('Remove resident', `Remove ${r.customerName ?? 'this resident'} (${[r.tower, r.unitNumber].filter(Boolean).join(' · ')}) from the programme? Their record is deleted. Past cleaning logs and payments stay. This cannot be undone.`, [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Remove', style: 'destructive', onPress: async () => {
        const { queued } = await removeResidents([r]);
        onRemoved(queued > 0);
      },
    },
  ]);
}
