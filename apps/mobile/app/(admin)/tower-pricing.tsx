import { useEffect, useMemo, useState } from 'react';
import { FlatList, View, ActivityIndicator, TouchableOpacity } from 'react-native';
import firestore from '@react-native-firebase/firestore';
import { Plus } from 'lucide-react-native';
import { spacing } from '@pc/tokens';
import type { DayOfWeek, SocietyBillingConfig } from '@pc/firebase';
import { COMMON_PARKING_LEVELS } from '@pc/firebase/src/types';
import { computeSessionStartAt } from '@pc/firebase/src/sessionTime';
import AdminScreen from '../../components/AdminScreen';
import { showDialog } from '../../components/AppDialog';
import { TimeField, formatMinutes } from '../../components/TimePicker';
import {
  Btn, Card, Chip, ChipSelect, Chips, DAY_SHORT, DayPicker, Field, KV, Meta, Mono, Note, Row, SearchBox, Sheet, Title, ToggleRow, inr, listStyle,
} from '../../components/admin/kit';
import { useThemeColors } from '../../theme';
import { toDate } from '../../lib/sessions';
import { saveWrite } from '../../lib/saveWrite';

type LiveConfig = SocietyBillingConfig & { id: string };
interface SocietyLite { id: string; name: string; towers: string[] }
type BillingFrequency = 'monthly' | 'one-time' | 'per-day';
type DeepFrequency = 'weekly' | 'daily' | 'one-time';

interface Form {
  societyId: string; societyName: string; tower: string;
  normal: string; premium: string; ultra: string; twoWheeler: string;
  billingFrequency: BillingFrequency;
  deepEnabled: boolean; deepFrequency: DeepFrequency; deepFee: string;
  days: DayOfWeek[]; minutes: number; levels: string[];
}

const BLANK: Form = {
  societyId: '', societyName: '', tower: '', normal: '', premium: '', ultra: '', twoWheeler: '',
  billingFrequency: 'monthly', deepEnabled: false, deepFrequency: 'weekly', deepFee: '',
  days: [1, 3, 5], minutes: 540, levels: [],
};

const NAME_TO_DAY: Record<string, DayOfWeek> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const daysFromSchedule = (s: string) => (s.split('·')[0] ?? '').split(',').map(d => NAME_TO_DAY[d.trim()]).filter((d): d is DayOfWeek => d !== undefined);
const timeFromSchedule = (s: string) => { const p = s.split('·'); return p.length > 1 ? p[1].trim() : '9:00 AM'; };
const scheduleString = (days: DayOfWeek[], time: string) => {
  const label = [...days].sort((a, b) => a - b).map(d => DAY_SHORT[d]).join(', ');
  return time ? `${label} · ${time}` : label;
};

/** "9:00 AM" → 540, the structured time the crons read. Same parser as the web page. */
function parseTimeToMinutes(time: string): number | null {
  const m = time.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)$/i);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  if (hour < 1 || hour > 12 || minute > 59) return null;
  const mer = m[3].toUpperCase();
  if (mer === 'AM' && hour === 12) hour = 0;
  if (mer === 'PM' && hour !== 12) hour += 12;
  return hour * 60 + minute;
}

const num = (s: string) => Number(s) || 0;

export default function TowerPricingScreen() {
  const c = useThemeColors();
  const [configs, setConfigs] = useState<LiveConfig[]>([]);
  const [societies, setSocieties] = useState<SocietyLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<LiveConfig | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [levelInput, setLevelInput] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => firestore().collection('societyBillingConfig').onSnapshot(
    snap => {
      setConfigs(snap.docs.map(d => ({ id: d.id, ...d.data() }) as LiveConfig)
        .sort((a, b) => `${a.societyName}${a.tower}`.localeCompare(`${b.societyName}${b.tower}`)));
      setLoading(false); setError('');
    },
    err => { setError(err.message); setLoading(false); },
  ), []);

  useEffect(() => firestore().collection('societies').onSnapshot(
    snap => setSocieties(snap.docs.map(d => ({ id: d.id, name: String(d.data().name ?? ''), towers: (d.data().towers as string[] | undefined) ?? [] }))
      .sort((a, b) => a.name.localeCompare(b.name))),
    () => {},
  ), []);

  const q = search.trim().toLowerCase();
  const shown = configs.filter(cfg => !q || cfg.societyName.toLowerCase().includes(q) || cfg.tower.toLowerCase().includes(q));

  // Towers that exist on a society but have no pricing yet — the common add case.
  const unpriced = useMemo(() => {
    const have = new Set(configs.map(cfg => `${cfg.societyId}::${cfg.tower}`));
    return societies.flatMap(s => s.towers.filter(t => !have.has(`${s.id}::${t}`)).map(t => ({ society: s, tower: t })));
  }, [configs, societies]);

  const set = (patch: Partial<Form>) => setForm(f => (f ? { ...f, ...patch } : f));

  function openAdd(prefill?: { society: SocietyLite; tower: string }) {
    setEditing(null);
    setForm({ ...BLANK, ...(prefill ? { societyId: prefill.society.id, societyName: prefill.society.name, tower: prefill.tower } : {}) });
    setLevelInput('');
  }

  function openEdit(cfg: LiveConfig) {
    setEditing(cfg);
    setForm({
      societyId: cfg.societyId, societyName: cfg.societyName, tower: cfg.tower,
      // Pre-tier configs prefill every tier with the flat fee, as on the web.
      normal: String(cfg.tierPricing?.normal ?? cfg.monthlyFee ?? ''),
      premium: String(cfg.tierPricing?.premium ?? cfg.monthlyFee ?? ''),
      ultra: String(cfg.tierPricing?.ultra ?? cfg.monthlyFee ?? ''),
      twoWheeler: cfg.twoWheelerFee ? String(cfg.twoWheelerFee) : '',
      billingFrequency: cfg.billingFrequency ?? 'monthly',
      deepEnabled: Boolean(cfg.deepClean),
      deepFrequency: (cfg.deepClean?.frequency as DeepFrequency | undefined) ?? 'weekly',
      deepFee: cfg.deepClean?.fee ? String(cfg.deepClean.fee) : '',
      days: cfg.cleaningDays?.length ? cfg.cleaningDays : daysFromSchedule(cfg.cleaningSchedule ?? ''),
      minutes: typeof cfg.cleaningTimeMinutes === 'number'
        ? cfg.cleaningTimeMinutes
        : parseTimeToMinutes(timeFromSchedule(cfg.cleaningSchedule ?? '')) ?? 540,
      levels: cfg.availableParkingLevels ?? [],
    });
    setLevelInput('');
  }

  // Sessions get their startAt when created, so already-generated future
  // sessions would keep the old time after an edit. Re-stamp the scheduled ones.
  async function restamp(societyId: string, tower: string, minutes: number | null) {
    if (minutes === null) return;
    try {
      const snap = await firestore().collection('cleaningSessions')
        .where('societyId', '==', societyId).where('tower', '==', tower).where('status', '==', 'scheduled').get();
      if (snap.empty) return;
      const batch = firestore().batch();
      let n = 0;
      snap.docs.forEach(d => {
        if (!d.data().scheduledDate) return;
        batch.update(d.ref, { startAt: computeSessionStartAt(toDate(d.data().scheduledDate), minutes), updatedAt: firestore.FieldValue.serverTimestamp() });
        n++;
      });
      // Not awaited: offline it is stored on the phone and sent later, like the price itself.
      if (n) void batch.commit().catch(() => {});
    } catch {
      // Non-fatal: the config saved, and the next generate-sessions run uses the new time.
    }
  }

  async function save() {
    if (!form) return;
    if (!form.societyId || !form.tower) { showDialog('Pick a tower', 'Choose the society and tower this pricing is for.'); return; }
    if (num(form.normal) <= 0) { showDialog('Normal price required', 'Enter the Normal tier price.'); return; }
    if (form.days.length === 0) { showDialog('Pick cleaning days', 'Choose at least one cleaning day.'); return; }
    const minutes = form.minutes;
    setBusy(true);
    try {
      const docId = editing?.id ?? `${form.societyId}_${form.tower}`;
      await saveWrite(firestore().collection('societyBillingConfig').doc(docId).set({
        societyId: form.societyId, societyName: form.societyName.trim(), tower: form.tower.trim(),
        // monthlyFee mirrors Normal so pre-tier readers keep working.
        monthlyFee: num(form.normal),
        tierPricing: { normal: num(form.normal), premium: num(form.premium) || num(form.normal), ultra: num(form.ultra) || num(form.normal) },
        ...(num(form.twoWheeler) > 0 ? { twoWheelerFee: num(form.twoWheeler) } : {}),
        billingFrequency: form.billingFrequency,
        ...(form.deepEnabled ? { deepClean: { frequency: form.deepFrequency, fee: num(form.deepFee) } } : {}),
        cleaningDays: form.days,
        cleaningSchedule: scheduleString(form.days, formatMinutes(minutes)),
        ...(form.levels.length ? { availableParkingLevels: form.levels } : {}),
        cleaningTimeMinutes: minutes,
        currency: 'INR',
        billingDay: 1,
        updatedAt: firestore.FieldValue.serverTimestamp(),
      }));
      await restamp(form.societyId, form.tower.trim(), minutes);
      setForm(null);
      setEditing(null);
    } catch (err) {
      showDialog('Could not save pricing', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  function remove(cfg: LiveConfig) {
    showDialog('Delete pricing', `Delete pricing for ${cfg.societyName} · ${cfg.tower}? New sessions and signups for this tower will stop until it is set again.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive', onPress: async () => {
          try { await saveWrite(firestore().collection('societyBillingConfig').doc(cfg.id).delete()); setForm(null); setEditing(null); } catch (err) {
            showDialog('Could not delete', err instanceof Error ? err.message : 'Please try again.');
          }
        },
      },
    ]);
  }

  function addLevel(level: string) {
    if (!form) return;
    const t = level.trim();
    if (!t || form.levels.includes(t)) return;
    set({ levels: [...form.levels, t] });
    setLevelInput('');
  }

  const pickedSociety = societies.find(s => s.id === form?.societyId);

  return (
    <AdminScreen
      back
      eyebrow="[SETUP]"
      title="Tower pricing"
      right={
        <TouchableOpacity onPress={() => openAdd()} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }} accessibilityLabel="Add pricing">
          <Plus size={22} color={c.fg} strokeWidth={1.5} />
        </TouchableOpacity>
      }
    >
      {loading ? <ActivityIndicator style={{ marginTop: spacing[8] }} color={c.fg3} /> : (
        <FlatList
          data={shown}
          keyExtractor={cfg => cfg.id}
          contentContainerStyle={listStyle}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <View style={{ gap: spacing[3] }}>
              <Meta>Tier prices, billing frequency, deep-clean add-on, cleaning days and time for each tower.</Meta>
              {unpriced.length ? (
                <Card accent={c.warning}>
                  <Mono color={c.warning}>{unpriced.length} TOWER{unpriced.length === 1 ? '' : 'S'} WITHOUT PRICING · TAP TO SET</Mono>
                  <Chips>
                    {unpriced.slice(0, 12).map(u => (
                      <Chip key={`${u.society.id}${u.tower}`} label={`${u.society.name} · ${u.tower}`} active={false} onPress={() => openAdd(u)} />
                    ))}
                  </Chips>
                </Card>
              ) : null}
              <SearchBox value={search} onChangeText={setSearch} placeholder="Search society or tower" />
              {error ? <Note danger>{error}</Note> : null}
            </View>
          }
          ListEmptyComponent={<Note>No tower pricing yet.</Note>}
          renderItem={({ item: cfg }) => (
            <Card onPress={() => openEdit(cfg)}>
              <Row>
                <Title>{cfg.societyName} · {cfg.tower}</Title>
                <Mono>{(cfg.billingFrequency ?? 'monthly').toUpperCase()}</Mono>
              </Row>
              <Meta color={c.fg}>
                {cfg.tierPricing
                  ? `${inr(cfg.tierPricing.normal)} · ${inr(cfg.tierPricing.premium)} · ${inr(cfg.tierPricing.ultra)}`
                  : inr(cfg.monthlyFee ?? 0)}
                {cfg.twoWheelerFee ? ` · 2W ${inr(cfg.twoWheelerFee)}` : ''}
              </Meta>
              <Meta>{cfg.cleaningSchedule}</Meta>
              <Mono>
                {cfg.deepClean ? `DEEP CLEAN ${cfg.deepClean.frequency?.toUpperCase()} ${inr(cfg.deepClean.fee ?? 0)}` : 'NO DEEP CLEAN'}
                {cfg.availableParkingLevels?.length ? ` · ${cfg.availableParkingLevels.join(', ').toUpperCase()}` : ''}
              </Mono>
            </Card>
          )}
        />
      )}

      <Sheet
        visible={form !== null}
        title={editing ? `${editing.societyName} · ${editing.tower}` : 'Add tower pricing'}
        onClose={() => { setForm(null); setEditing(null); }}
        footer={
          <>
            {editing ? <Btn variant="danger" label="Delete" onPress={() => remove(editing)} /> : <Btn variant="ghost" label="Cancel" onPress={() => setForm(null)} />}
            <Btn label="Save pricing" onPress={save} busy={busy} flex={1.4} />
          </>
        }
      >
        {form ? (
          <>
            {editing ? (
              <KV label="Tower" value={`${form.societyName} · ${form.tower}`} />
            ) : (
              <>
                <ChipSelect
                  label="SOCIETY"
                  options={societies.map(s => ({ value: s.id, label: s.name }))}
                  value={form.societyId}
                  onChange={id => set({ societyId: id, societyName: societies.find(s => s.id === id)?.name ?? '', tower: '' })}
                />
                {pickedSociety ? (
                  pickedSociety.towers.length ? (
                    <ChipSelect
                      label="TOWER"
                      options={pickedSociety.towers.map(t => ({ value: t, label: t }))}
                      value={form.tower}
                      onChange={t => set({ tower: t })}
                    />
                  ) : <Meta color={c.warning}>This society has no towers. Add them under Societies first.</Meta>
                ) : null}
                {form.societyId && form.tower && configs.some(cfg => cfg.societyId === form.societyId && cfg.tower === form.tower)
                  ? <Meta color={c.warning}>This tower already has pricing. Saving replaces it.</Meta> : null}
              </>
            )}

            <Mono>TIER PRICING (₹ PER {form.billingFrequency === 'per-day' ? 'CLEAN' : form.billingFrequency === 'one-time' ? 'SIGNUP' : 'MONTH'})</Mono>
            <Row>
              <Field label="NORMAL" value={form.normal} onChangeText={t => set({ normal: t.replace(/\D/g, '') })} keyboardType="number-pad" />
              <Field label="PREMIUM" value={form.premium} onChangeText={t => set({ premium: t.replace(/\D/g, '') })} keyboardType="number-pad" />
              <Field label="ULTRA" value={form.ultra} onChangeText={t => set({ ultra: t.replace(/\D/g, '') })} keyboardType="number-pad" />
            </Row>
            <Field label="TWO-WHEELER FEE (₹, BLANK = NOT OFFERED)" value={form.twoWheeler} onChangeText={t => set({ twoWheeler: t.replace(/\D/g, '') })} keyboardType="number-pad" />
            <ChipSelect
              label="BILLING FREQUENCY"
              options={[{ value: 'monthly', label: 'Monthly' }, { value: 'one-time', label: 'One-time' }, { value: 'per-day', label: 'Per-day' }]}
              value={form.billingFrequency}
              onChange={v => set({ billingFrequency: v as BillingFrequency })}
            />

            <DayPicker label="CLEANING DAYS" value={form.days} onChange={d => set({ days: d as DayOfWeek[] })} />
            <TimeField label="CLEANING TIME" title="Cleaning time" minutes={form.minutes} onChange={m => set({ minutes: m })} />
            <Meta>Sessions start automatically at this time. Changing it re-times sessions already scheduled.</Meta>

            <ToggleRow label="Deep clean add-on" hint="Own schedule and fee on top of the regular wash" value={form.deepEnabled} onChange={v => set({ deepEnabled: v })} />
            {form.deepEnabled ? (
              <>
                <ChipSelect
                  options={[{ value: 'weekly', label: 'Weekly' }, { value: 'daily', label: 'Daily' }, { value: 'one-time', label: 'One-time' }]}
                  value={form.deepFrequency}
                  onChange={v => set({ deepFrequency: v as DeepFrequency })}
                />
                <Field label="DEEP CLEAN FEE (₹)" value={form.deepFee} onChangeText={t => set({ deepFee: t.replace(/\D/g, '') })} keyboardType="number-pad" />
              </>
            ) : null}

            <Mono>PARKING LEVELS (IN DISPLAY ORDER)</Mono>
            {form.levels.length ? (
              <Chips>
                {form.levels.map(l => <Chip key={l} label={`${l}  ×`} active onPress={() => set({ levels: form.levels.filter(x => x !== l) })} />)}
              </Chips>
            ) : <Meta>None. Enrollment forms will take a free-text parking spot.</Meta>}
            <Chips>
              {COMMON_PARKING_LEVELS.filter(l => !form.levels.includes(l)).map(l => <Chip key={l} label={`+ ${l}`} active={false} onPress={() => addLevel(l)} />)}
            </Chips>
            <Row style={{ alignItems: 'flex-end' }}>
              <Field value={levelInput} onChangeText={setLevelInput} placeholder="Custom level, e.g. Podium" onSubmitEditing={() => addLevel(levelInput)} />
              <Btn small variant="ghost" label="Add" onPress={() => addLevel(levelInput)} disabled={!levelInput.trim()} />
            </Row>
          </>
        ) : null}
      </Sheet>
    </AdminScreen>
  );
}
