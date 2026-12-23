import { useEffect, useMemo, useState } from 'react';
import { FlatList, View, ActivityIndicator, TouchableOpacity } from 'react-native';
import firestore from '@react-native-firebase/firestore';
import { Plus } from 'lucide-react-native';
import { spacing } from '@pc/tokens';
import type { Society } from '@pc/firebase';
import AdminScreen from '../../components/AdminScreen';
import { showDialog } from '../../components/AppDialog';
import {
  Actions, Btn, CallBtn, Card, Chip, Chips, Field, KV, Meta, Mono, Note, Row, SearchBox, Sheet, Stat, StatGrid, Title, ToggleRow, inr, listStyle,
} from '../../components/admin/kit';
import { useThemeColors } from '../../theme';
import { toDate } from '../../lib/sessions';
import { saveWrite } from '../../lib/saveWrite';

type LiveSociety = Society & { id: string };
interface WorkerLite { id: string; name: string }

interface Draft {
  name: string; address: string; city: string; pincode: string; towers: string[];
  totalUnits: string; pricePerWash: string; cleaningSchedule: string; isActive: boolean;
  cpName: string; cpPhone: string; cpRole: string; cpEmail: string;
}

const EMPTY: Draft = {
  name: '', address: '', city: 'Delhi', pincode: '', towers: [], totalUnits: '', pricePerWash: '',
  cleaningSchedule: 'Mon, Wed, Fri · 7:00 AM', isActive: true,
  cpName: '', cpPhone: '', cpRole: 'Facility Manager', cpEmail: '',
};

const toDraft = (s: LiveSociety): Draft => ({
  name: s.name ?? '', address: s.address ?? '', city: s.city ?? '', pincode: s.pincode ?? '',
  towers: s.towers ?? [], totalUnits: String(s.totalUnits ?? ''), pricePerWash: String(s.pricePerWash ?? ''),
  cleaningSchedule: s.cleaningSchedule ?? '', isActive: s.isActive ?? true,
  cpName: s.contactPerson?.name ?? '', cpPhone: s.contactPerson?.phone ?? '',
  cpRole: s.contactPerson?.role ?? 'Facility Manager', cpEmail: s.contactPerson?.email ?? '',
});

// Same field mapping as the web societies-mgmt form.
const fromDraft = (d: Draft) => ({
  name: d.name.trim(), address: d.address.trim(), city: d.city.trim(), pincode: d.pincode.trim(),
  towers: d.towers.map(t => t.trim()).filter(Boolean),
  totalUnits: parseInt(d.totalUnits, 10) || 0,
  pricePerWash: parseFloat(d.pricePerWash) || 0,
  cleaningSchedule: d.cleaningSchedule.trim(),
  isActive: d.isActive,
  contactPerson: { name: d.cpName.trim(), phone: d.cpPhone.trim(), role: d.cpRole.trim(), email: d.cpEmail.trim() },
});

export default function SocietiesScreen() {
  const c = useThemeColors();
  const [societies, setSocieties] = useState<LiveSociety[]>([]);
  const [workers, setWorkers] = useState<WorkerLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | 'Active' | 'Inactive'>('All');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState<{ mode: 'add' | 'edit'; draft: Draft } | null>(null);
  const [towerInput, setTowerInput] = useState('');
  const [roster, setRoster] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => firestore().collection('societies').orderBy('createdAt', 'desc').onSnapshot(
    snap => { setSocieties(snap.docs.map(d => ({ id: d.id, ...d.data() }) as LiveSociety)); setLoading(false); setError(''); },
    err => { setError(err.message); setLoading(false); },
  ), []);

  useEffect(() => firestore().collection('workers').onSnapshot(
    snap => setWorkers(snap.docs.map(d => ({ id: d.id, name: String(d.data().name ?? 'Worker') })).sort((a, b) => a.name.localeCompare(b.name))),
    () => {},
  ), []);

  const selected = societies.find(s => s.id === selectedId) ?? null;
  useEffect(() => { setRoster(selected?.towerWorkerAssignments ?? {}); }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const q = search.trim().toLowerCase();
  const shown = useMemo(() => societies.filter(s =>
    (!q || [s.name, s.city, s.address].some(v => (v ?? '').toLowerCase().includes(q)))
    && (statusFilter === 'All' || (statusFilter === 'Active') === (s.isActive ?? true))), [societies, q, statusFilter]);

  const residents = societies.reduce((n, s) => n + (s.activeResidents ?? 0), 0);
  const vehicles = societies.reduce((n, s) => n + (s.vehicleCount ?? 0), 0);

  const setDraft = (patch: Partial<Draft>) => setForm(f => (f ? { ...f, draft: { ...f.draft, ...patch } } : f));

  function addTower() {
    if (!form) return;
    const t = towerInput.trim();
    if (!t) return;
    if (form.draft.towers.some(x => x.toLowerCase() === t.toLowerCase())) { showDialog('Already added', `${t} is already in the list.`); return; }
    setDraft({ towers: [...form.draft.towers, t] });
    setTowerInput('');
  }

  async function saveForm() {
    if (!form) return;
    if (!form.draft.name.trim()) { showDialog('Name required', 'Enter the society name.'); return; }
    if (!form.draft.address.trim()) { showDialog('Address required', 'Enter the society address.'); return; }
    setBusy(true);
    const data = fromDraft(form.draft);
    try {
      if (form.mode === 'add') {
        await saveWrite(firestore().collection('societies').add({
          ...data,
          activeResidents: 0, vehicleCount: 0, assignedWorkerIds: [],
          contractStart: firestore.FieldValue.serverTimestamp(),
          createdAt: firestore.FieldValue.serverTimestamp(),
        }));
      } else if (selected) {
        await saveWrite(firestore().collection('societies').doc(selected.id).update({ ...data, updatedAt: firestore.FieldValue.serverTimestamp() }));
      }
      setForm(null);
      setTowerInput('');
    } catch (err) {
      showDialog('Could not save society', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(s: LiveSociety) {
    try {
      await saveWrite(firestore().collection('societies').doc(s.id).update({ isActive: !(s.isActive ?? true) }));
    } catch (err) {
      showDialog('Could not update', err instanceof Error ? err.message : 'Please try again.');
    }
  }

  function remove(s: LiveSociety) {
    showDialog('Delete society', `Delete ${s.name}? Residents, sessions and pricing for it are not deleted, but it will no longer appear anywhere. This cannot be undone.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive', onPress: async () => {
          try {
            await saveWrite(firestore().collection('societies').doc(s.id).delete());
            setSelectedId(null);
          } catch (err) {
            showDialog('Could not delete', err instanceof Error ? err.message : 'Please try again.');
          }
        },
      },
    ]);
  }

  async function saveRoster(s: LiveSociety) {
    setBusy(true);
    try {
      // Read by the generate-sessions cron, so new sessions are born assigned.
      const confirmed = await saveWrite(firestore().collection('societies').doc(s.id).update({ towerWorkerAssignments: roster }));
      if (confirmed) showDialog('Saved', 'Tower rosters updated. New sessions for these towers will be assigned automatically.');
    } catch (err) {
      showDialog('Could not save rosters', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const rosterDirty = selected ? JSON.stringify(roster) !== JSON.stringify(selected.towerWorkerAssignments ?? {}) : false;

  return (
    <AdminScreen
      back
      eyebrow="[SETUP]"
      title="Societies"
      right={
        <TouchableOpacity
          onPress={() => { setForm({ mode: 'add', draft: EMPTY }); setTowerInput(''); }}
          style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
          accessibilityLabel="Add society"
        >
          <Plus size={22} color={c.fg} strokeWidth={1.5} />
        </TouchableOpacity>
      }
    >
      {loading ? <ActivityIndicator style={{ marginTop: spacing[8] }} color={c.fg3} /> : (
        <FlatList
          data={shown}
          keyExtractor={s => s.id}
          contentContainerStyle={listStyle}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <View style={{ gap: spacing[3] }}>
              <StatGrid>
                <Stat label="SOCIETIES" value={String(societies.length)} hint={`${societies.filter(s => s.isActive ?? true).length} active`} />
                <Stat label="RESIDENTS" value={String(residents)} hint={`${vehicles} vehicles`} />
              </StatGrid>
              <SearchBox value={search} onChangeText={setSearch} placeholder="Search name, city, address" />
              <Chips>
                {(['All', 'Active', 'Inactive'] as const).map(f => <Chip key={f} label={f} active={statusFilter === f} onPress={() => setStatusFilter(f)} />)}
              </Chips>
              {error ? <Note danger>{error}</Note> : null}
            </View>
          }
          ListEmptyComponent={<Note>No societies yet. Tap + to add one.</Note>}
          renderItem={({ item: s }) => {
            const unrostered = (s.towers ?? []).filter(t => !(s.towerWorkerAssignments?.[t]?.length)).length;
            return (
              <Card onPress={() => setSelectedId(s.id)}>
                <Row>
                  <Title>{s.name}</Title>
                  <Mono color={(s.isActive ?? true) ? c.success : c.fg4}>{(s.isActive ?? true) ? 'ACTIVE' : 'INACTIVE'}</Mono>
                </Row>
                <Meta>{[s.address, s.city].filter(Boolean).join(', ')}</Meta>
                <Mono>
                  {(s.towers ?? []).length} TOWER{(s.towers ?? []).length === 1 ? '' : 'S'} · {s.activeResidents ?? 0} RESIDENTS · {s.vehicleCount ?? 0} VEHICLES
                </Mono>
                {unrostered > 0 ? <Mono color={c.warning}>{unrostered} TOWER{unrostered === 1 ? '' : 'S'} WITH NO WORKER ROSTER</Mono> : null}
              </Card>
            );
          }}
        />
      )}

      <Sheet
        visible={Boolean(selected) && form === null}
        title={selected?.name ?? 'Society'}
        onClose={() => setSelectedId(null)}
        footer={selected ? (
          <>
            <Btn variant="danger" label="Delete" onPress={() => remove(selected)} />
            <Btn label="Edit details" onPress={() => { setForm({ mode: 'edit', draft: toDraft(selected) }); setTowerInput(''); }} flex={1.4} />
          </>
        ) : null}
      >
        {selected ? (
          <>
            <Meta>{[selected.address, selected.city, selected.pincode].filter(Boolean).join(', ')}</Meta>
            <ToggleRow
              label="Active"
              hint="Workers can log cleans; residents receive notifications"
              value={selected.isActive ?? true}
              onChange={() => toggleActive(selected)}
            />
            <KV label="Schedule" value={selected.cleaningSchedule || '—'} />
            <KV label="Price per wash" value={selected.pricePerWash ? inr(selected.pricePerWash) : '—'} />
            <KV label="Units" value={String(selected.totalUnits ?? '—')} />
            <KV label="Residents" value={`${selected.activeResidents ?? 0} · ${selected.vehicleCount ?? 0} vehicles`} />
            <KV label="Contract since" value={selected.contractStart ? toDate(selected.contractStart).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'} />
            {selected.contactPerson?.name ? (
              <Card>
                <Mono>CONTACT PERSON</Mono>
                <Row>
                  <Meta color={c.fg}>{selected.contactPerson.name}{selected.contactPerson.role ? ` · ${selected.contactPerson.role}` : ''}</Meta>
                  <CallBtn phone={selected.contactPerson.phone} name={selected.contactPerson.name} />
                </Row>
                {selected.contactPerson.email ? <Meta>{selected.contactPerson.email}</Meta> : null}
              </Card>
            ) : null}

            <Mono>TOWER ROSTERS</Mono>
            <Meta>A tower can have several workers and a worker can cover several towers. New sessions for a tower are created with these workers assigned.</Meta>
            {(selected.towers ?? []).length === 0 ? <Meta>Add towers under Edit details first.</Meta> : (selected.towers ?? []).map(tower => {
              const ids = roster[tower] ?? [];
              return (
                <Card key={tower}>
                  <Row>
                    <Title>{tower}</Title>
                    <Mono color={ids.length ? c.fg3 : c.warning}>{ids.length ? `${ids.length} ASSIGNED` : 'UNASSIGNED'}</Mono>
                  </Row>
                  {workers.length === 0 ? <Meta>No workers yet.</Meta> : (
                    <Chips>
                      {workers.map(w => (
                        <Chip
                          key={w.id}
                          label={w.name}
                          active={ids.includes(w.id)}
                          onPress={() => setRoster(r => ({ ...r, [tower]: ids.includes(w.id) ? ids.filter(x => x !== w.id) : [...ids, w.id] }))}
                        />
                      ))}
                    </Chips>
                  )}
                </Card>
              );
            })}
            {(selected.towers ?? []).length ? (
              <Actions><Btn label="Save tower rosters" onPress={() => saveRoster(selected)} disabled={!rosterDirty} busy={busy} /></Actions>
            ) : null}
          </>
        ) : null}
      </Sheet>

      <Sheet
        visible={form !== null}
        title={form?.mode === 'edit' ? 'Edit society' : 'Add society'}
        onClose={() => setForm(null)}
        footer={
          <>
            <Btn variant="ghost" label="Cancel" onPress={() => setForm(null)} />
            <Btn label={form?.mode === 'edit' ? 'Save changes' : 'Add society'} onPress={saveForm} busy={busy} flex={1.4} />
          </>
        }
      >
        {form ? (
          <>
            <Mono>SOCIETY DETAILS</Mono>
            <Field label="SOCIETY NAME" value={form.draft.name} onChangeText={t => setDraft({ name: t })} placeholder="Uniworld City" />
            <Field label="ADDRESS" value={form.draft.address} onChangeText={t => setDraft({ address: t })} placeholder="Sector 30, Noida" />
            <Row>
              <Field label="CITY" value={form.draft.city} onChangeText={t => setDraft({ city: t })} />
              <Field label="PINCODE" value={form.draft.pincode} onChangeText={t => setDraft({ pincode: t.replace(/\D/g, '').slice(0, 6) })} keyboardType="number-pad" />
            </Row>

            <Mono>TOWERS</Mono>
            {form.draft.towers.length ? (
              <Chips>
                {form.draft.towers.map(t => (
                  <Chip key={t} label={`${t}  ×`} active onPress={() => setDraft({ towers: form.draft.towers.filter(x => x !== t) })} />
                ))}
              </Chips>
            ) : <Meta>No towers yet.</Meta>}
            <Row style={{ alignItems: 'flex-end' }}>
              <Field value={towerInput} onChangeText={setTowerInput} placeholder="Tower A" onSubmitEditing={addTower} returnKeyType="done" />
              <Btn small variant="ghost" label="Add" onPress={addTower} disabled={!towerInput.trim()} />
            </Row>
            {form.mode === 'edit' ? <Meta>Removing a tower here does not remove its residents or sessions.</Meta> : null}

            <Mono>BILLING AND SCHEDULE</Mono>
            <Row>
              <Field label="TOTAL UNITS" value={form.draft.totalUnits} onChangeText={t => setDraft({ totalUnits: t.replace(/\D/g, '') })} keyboardType="number-pad" />
              <Field label="PRICE / WASH (₹)" value={form.draft.pricePerWash} onChangeText={t => setDraft({ pricePerWash: t.replace(/[^\d.]/g, '') })} keyboardType="decimal-pad" />
            </Row>
            <Field label="CLEANING SCHEDULE" value={form.draft.cleaningSchedule} onChangeText={t => setDraft({ cleaningSchedule: t })} placeholder="Mon, Wed, Fri · 7:00 AM" />
            <Meta>Per-tower days and time are set under Tower pricing; this line is for display.</Meta>

            <Mono>CONTACT PERSON</Mono>
            <Field label="NAME" value={form.draft.cpName} onChangeText={t => setDraft({ cpName: t })} />
            <Field label="ROLE" value={form.draft.cpRole} onChangeText={t => setDraft({ cpRole: t })} />
            <Field label="PHONE" value={form.draft.cpPhone} onChangeText={t => setDraft({ cpPhone: t })} keyboardType="phone-pad" />
            <Field label="EMAIL (OPTIONAL)" value={form.draft.cpEmail} onChangeText={t => setDraft({ cpEmail: t })} keyboardType="email-address" autoCapitalize="none" />

            <ToggleRow label="Active" hint="Workers can log cleans; residents receive notifications" value={form.draft.isActive} onChange={v => setDraft({ isActive: v })} />
          </>
        ) : null}
      </Sheet>
    </AdminScreen>
  );
}
