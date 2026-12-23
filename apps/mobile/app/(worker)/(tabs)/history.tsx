import { useEffect, useMemo, useState } from 'react';
import {
  ScrollView, View, Text, TouchableOpacity, TextInput,
  StyleSheet, ActivityIndicator,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Building2, ChevronLeft, ChevronRight, CheckCircle2, CloudOff, Search } from 'lucide-react-native';
import auth from '@react-native-firebase/auth';
import firestore from '@react-native-firebase/firestore';
import { typography, spacing, radii } from '@pc/tokens';
import OfflineStrip from '../../../components/OfflineStrip';
import { toDate, useNowTick } from '../../../lib/sessions';
import { useConnectivity } from '../../../lib/connectivity';
import { sun, say } from '../../../theme/worker';

// Worker history: the web portal's Calendar (/worker/calendar) and My Cleans
// (/worker/cleaning-logs) pages, as one tab. Both read through Firestore
// listeners, which serve the on-device cache when there is no signal — so a
// worker out of network still sees everything the phone last synced. Cleans
// tapped offline are not cleaning logs yet (the server writes those on
// replay), so they are listed from the outbox as "saved on phone".

type Pane = 'calendar' | 'cleans';
type Range = 'today' | 'week' | 'all';

interface SessionRow {
  id: string;
  societyName: string;
  tower: string;
  scheduledDate: Date;
  status: string;
  totalCars: number;
  completedCars: number;
}

interface LogRow {
  id: string;
  cleanedAt: Date | null;
  unitNumber: string;
  customerName: string;
  vehicleRegistration: string;
  vehicleMake: string;
  vehicleModel: string;
  serviceType: string;
}

const STATUS: Record<string, readonly [string, string]> = {
  scheduled:  ['SCHEDULED', 'तय है'],
  inprogress: ['IN PROGRESS', 'चल रहा है'],
  done:       ['DONE', 'हो गया'],
  missed:     ['MISSED', 'छूट गया'],
  cancelled:  ['CANCELLED', 'रद्द'],
};

const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function sameDay(a: Date, b: Date): boolean {
  return dayKey(a) === dayKey(b);
}

function fmtTime(d: Date | null): string {
  return d ? d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—';
}

function fmtDay(d: Date | null): string {
  return d ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—';
}

function selectedLabel(d: Date, now: Date): string {
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameDay(d, now)) return 'TODAY · आज';
  if (sameDay(d, tomorrow)) return 'TOMORROW · कल';
  return d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase();
}

/** Monday-first grid of the month: leading blanks, then each day. */
function monthCells(month: Date): (Date | null)[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const lead = (first.getDay() + 6) % 7;
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells: (Date | null)[] = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= days; d++) cells.push(new Date(month.getFullYear(), month.getMonth(), d));
  while (cells.length % 7) cells.push(null);
  return cells;
}

export default function WorkerHistoryTab() {
  const insets = useSafeAreaInsets();
  const now = useNowTick();
  const uid = auth().currentUser?.uid;
  const { queue, isOnline } = useConnectivity();

  const [view, setView] = useState<Pane>('calendar');

  // ── Calendar ──
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [sessLoading, setSessLoading] = useState(true);
  const [sessFailed, setSessFailed] = useState(false);
  const [month, setMonth] = useState(() => new Date());
  const [selected, setSelected] = useState(() => new Date());

  useEffect(() => {
    if (!uid) { setSessLoading(false); return; }
    return firestore()
      .collection('cleaningSessions')
      .where('workerIds', 'array-contains', uid)
      .onSnapshot(snap => {
        const rows: SessionRow[] = [];
        snap.docs.forEach(d => {
          const data = d.data() as Record<string, any>;
          if (!data.scheduledDate) return;
          const date = toDate(data.scheduledDate);
          if (Number.isNaN(date.getTime())) return;
          rows.push({
            id: d.id,
            societyName: data.societyName ?? '',
            tower: data.tower ?? '',
            scheduledDate: date,
            status: data.status ?? 'scheduled',
            totalCars: data.totalCars ?? (data.cars ?? []).length,
            completedCars: data.completedCars ?? 0,
          });
        });
        setSessions(rows);
        // With no signal and nothing saved on the phone, Firestore reports an empty list.
        setSessFailed(snap.empty && snap.metadata.fromCache);
        setSessLoading(false);
      }, err => {
        console.warn('[WorkerHistory] sessions:', err.message);
        setSessFailed(true);
        setSessLoading(false);
      });
  }, [uid, isOnline]);

  const byDay = useMemo(() => {
    const map = new Map<string, SessionRow[]>();
    for (const s of sessions) {
      const k = dayKey(s.scheduledDate);
      map.set(k, [...(map.get(k) ?? []), s]);
    }
    return map;
  }, [sessions]);

  const daySessions = (byDay.get(dayKey(selected)) ?? [])
    .slice()
    .sort((a, b) => a.scheduledDate.getTime() - b.scheduledDate.getTime());

  // ── My cleans ──
  const [range, setRange] = useState<Range>('today');
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [logsLoading, setLogsLoading] = useState(true);
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (!uid) { setLogsLoading(false); return; }
    setLogsLoading(true);
    let q = firestore().collection('cleaningLogs').where('workerId', '==', uid);
    if (range !== 'all') {
      const from = new Date();
      if (range === 'today') from.setHours(0, 0, 0, 0);
      else from.setTime(Date.now() - 7 * 86_400_000);
      q = q.where('cleanedAt', '>=', from);
    }
    return q.orderBy('cleanedAt', 'desc').limit(range === 'all' ? 300 : 500)
      .onSnapshot(snap => {
        setLogs(snap.docs.map(d => {
          const data = d.data() as Record<string, any>;
          return {
            id: d.id,
            cleanedAt: data.cleanedAt ? toDate(data.cleanedAt) : null,
            unitNumber: data.unitNumber ?? '',
            customerName: data.customerName ?? '',
            vehicleRegistration: data.vehicleRegistration ?? '',
            vehicleMake: data.vehicleMake ?? '',
            vehicleModel: data.vehicleModel ?? '',
            serviceType: data.serviceType ?? '',
          };
        }));
        setLogsLoading(false);
      }, err => {
        console.warn('[WorkerHistory] logs:', err.message);
        setLogsLoading(false);
      });
  }, [uid, range]);

  // "Done" taps still waiting in the outbox (no signal when they were made).
  const pendingCleans = useMemo(() => queue
    .filter(item => /^\/api\/session\//.test(item.path) && (item.body as { action?: string })?.action === 'clean_car')
    .map(item => {
      const b = item.body as { carPlate?: string; service?: string; tappedAt?: number };
      return { id: item.id, carPlate: b.carPlate ?? '', service: b.service ?? '', at: new Date(b.tappedAt ?? item.createdAt) };
    }), [queue]);

  const needle = search.trim().toLowerCase();
  const visibleLogs = !needle ? logs : logs.filter(l =>
    [l.customerName, l.unitNumber, l.vehicleRegistration, l.vehicleMake, l.vehicleModel, l.serviceType]
      .some(v => v.toLowerCase().includes(needle)));
  const visiblePending = !needle ? pendingCleans : pendingCleans.filter(p =>
    [p.carPlate, p.service].some(v => v.toLowerCase().includes(needle)));

  const cells = useMemo(() => monthCells(month), [month]);

  return (
    <ScrollView
      style={s.root}
      contentContainerStyle={{ paddingBottom: spacing[10] }}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
    >
      <View style={[s.header, { paddingTop: insets.top + spacing[3] }]}>
        <Text style={s.title}>History</Text>
        <Text style={s.titleHi}>इतिहास</Text>
      </View>

      <OfflineStrip />

      {/* Calendar | My cleans */}
      <View style={s.segment} accessibilityRole="tablist">
        {([['calendar', 'CALENDAR', 'कैलेंडर'], ['cleans', 'MY CLEANS', 'मेरा काम']] as const).map(([key, en, hi]) => {
          const on = view === key;
          return (
            <TouchableOpacity
              key={key}
              style={[s.segBtn, on && s.segBtnOn]}
              onPress={() => setView(key)}
              activeOpacity={0.85}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
            >
              <Text style={[s.segEn, on && { color: '#fff' }]}>{en}</Text>
              <Text style={[s.segHi, on && { color: '#fff' }]}>{hi}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {view === 'calendar' ? (
        <>
          <View style={s.card}>
            <View style={s.monthRow}>
              <TouchableOpacity
                style={s.monthBtn}
                onPress={() => setMonth(m => new Date(m.getFullYear(), m.getMonth() - 1, 1))}
                accessibilityLabel="Previous month"
                hitSlop={8}
              >
                <ChevronLeft size={24} color={sun.text} strokeWidth={2} />
              </TouchableOpacity>
              <Text style={s.monthName}>
                {month.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}
              </Text>
              <TouchableOpacity
                style={s.monthBtn}
                onPress={() => setMonth(m => new Date(m.getFullYear(), m.getMonth() + 1, 1))}
                accessibilityLabel="Next month"
                hitSlop={8}
              >
                <ChevronRight size={24} color={sun.text} strokeWidth={2} />
              </TouchableOpacity>
            </View>
            <View style={s.grid}>
              {WEEKDAYS.map((w, i) => (
                <Text key={`w${i}`} style={s.weekday}>{w}</Text>
              ))}
              {cells.map((d, i) => {
                if (!d) return <View key={`b${i}`} style={s.cell} />;
                const count = byDay.get(dayKey(d))?.length ?? 0;
                const isSel = sameDay(d, selected);
                const isToday = sameDay(d, now);
                return (
                  <TouchableOpacity
                    key={dayKey(d)}
                    style={s.cell}
                    onPress={() => setSelected(d)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSel }}
                    accessibilityLabel={`${d.toDateString()}${count ? `, ${count} session${count === 1 ? '' : 's'}` : ''}`}
                  >
                    <View style={[s.dayCircle, isToday && s.dayToday, isSel && s.daySel]}>
                      <Text style={[s.dayNum, isSel && { color: '#fff' }]}>{d.getDate()}</Text>
                    </View>
                    <View style={[s.dot, { opacity: count ? 1 : 0 }]} />
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          <Text style={s.section}>
            {selectedLabel(selected, now)}
            {daySessions.length ? ` · ${daySessions.length} SESSION${daySessions.length === 1 ? '' : 'S'}` : ''}
          </Text>

          {sessLoading ? (
            <ActivityIndicator style={{ marginTop: spacing[6] }} color={sun.textSec} size="large" />
          ) : sessFailed && sessions.length === 0 ? (
            <Text style={[s.empty, { color: sun.danger }]}>Could not load your calendar. Check your internet.{'\n'}कैलेंडर लोड नहीं हुआ। इंटरनेट देखें।</Text>
          ) : daySessions.length === 0 ? (
            <Text style={s.empty}>No cleaning scheduled for this date.{'\n'}इस दिन कोई काम नहीं है।</Text>
          ) : daySessions.map(sess => {
            const done = sess.status === 'done';
            const label = STATUS[sess.status] ?? [sess.status.toUpperCase(), ''];
            return (
              <View key={sess.id} style={[s.row, done && { backgroundColor: sun.cardMuted }]}>
                <View style={[s.rowIcon, { backgroundColor: done ? sun.success : sess.status === 'missed' ? sun.danger : sun.sage }]}>
                  <Building2 size={20} color="#fff" strokeWidth={1.75} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={s.rowTitle} numberOfLines={1}>
                    {sess.tower || sess.societyName}
                  </Text>
                  {sess.tower ? <Text style={s.rowSub} numberOfLines={1}>{sess.societyName}</Text> : null}
                  <Text style={s.rowStatus}>{label[0]}{label[1] ? ` · ${label[1]}` : ''}</Text>
                </View>
                <Text style={s.rowCount}>{sess.completedCars}/{sess.totalCars}</Text>
              </View>
            );
          })}
        </>
      ) : (
        <>
          <View style={s.filters}>
            {([['today', say.today], ['week', ['7 DAYS', '7 दिन']], ['all', say.all]] as const).map(([key, [en, hi]]) => {
              const on = range === key;
              return (
                <TouchableOpacity
                  key={key}
                  style={[s.chip, on && s.chipOn]}
                  onPress={() => setRange(key)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                >
                  <Text style={[s.chipText, on && { color: '#fff' }]}>{en} · {hi}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <View style={s.searchBox}>
            <Search size={18} color={sun.textSec} strokeWidth={2} />
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder="Flat, name or car number"
              placeholderTextColor={sun.textSec}
              style={s.searchInput}
              autoCorrect={false}
              returnKeyType="search"
            />
          </View>

          <View style={s.stat}>
            <CheckCircle2 size={22} color={sun.success} strokeWidth={2} />
            <Text style={s.statBig}>{logsLoading ? '—' : logs.length + pendingCleans.length}</Text>
            <Text style={s.statLabel}>cars cleaned · साफ़ की गई गाड़ियाँ</Text>
          </View>

          {visiblePending.length > 0 && (
            <>
              <Text style={[s.section, { color: sun.warning }]}>{say.queued[0]} · {say.queued[1]}</Text>
              {visiblePending.map(p => (
                <View key={p.id} style={[s.row, { borderColor: sun.warning, backgroundColor: sun.warningTint }]}>
                  <View style={[s.rowIcon, { backgroundColor: sun.warning }]}>
                    <CloudOff size={20} color="#fff" strokeWidth={1.75} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={s.rowTitle} numberOfLines={1}>{p.carPlate || 'Car'}</Text>
                    <Text style={s.rowSub} numberOfLines={1}>{p.service ? p.service.toUpperCase() : 'CLEAN'}</Text>
                  </View>
                  <Text style={s.rowTime}>{fmtTime(p.at)}</Text>
                </View>
              ))}
            </>
          )}

          {logsLoading ? (
            <ActivityIndicator style={{ marginTop: spacing[6] }} color={sun.textSec} size="large" />
          ) : visibleLogs.length === 0 && visiblePending.length === 0 ? (
            <Text style={s.empty}>
              No cleans {range === 'today' ? 'today' : range === 'week' ? 'in the last 7 days' : 'yet'}.{'\n'}
              अभी कोई गाड़ी साफ़ नहीं हुई।
            </Text>
          ) : visibleLogs.map(log => (
            <View key={log.id} style={s.row}>
              <View style={s.unit}>
                <Text style={s.unitText} numberOfLines={1}>{log.unitNumber || '—'}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.rowTitle} numberOfLines={1}>{log.vehicleRegistration || '—'}</Text>
                <Text style={s.rowSub} numberOfLines={1}>
                  {[log.customerName, [log.vehicleMake, log.vehicleModel].filter(Boolean).join(' ')].filter(Boolean).join(' · ')}
                </Text>
                {log.serviceType ? <Text style={s.rowStatus}>{log.serviceType.toUpperCase()}</Text> : null}
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={s.rowTime}>{fmtTime(log.cleanedAt)}</Text>
                {range !== 'today' && <Text style={s.rowDate}>{fmtDay(log.cleanedAt)}</Text>}
              </View>
            </View>
          ))}
        </>
      )}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  root:       { flex: 1, backgroundColor: sun.bg },
  header:     { flexDirection: 'row', alignItems: 'baseline', gap: spacing[2], paddingHorizontal: spacing[5], paddingBottom: spacing[3] },
  title:      { fontFamily: typography.sansBold, fontSize: 26, color: sun.text, letterSpacing: -0.4 },
  titleHi:    { fontFamily: typography.sans, fontSize: 17, color: sun.textSec },

  segment:    { flexDirection: 'row', gap: spacing[2], marginHorizontal: spacing[5], marginBottom: spacing[4] },
  segBtn:     { flex: 1, minHeight: 56, borderRadius: radii.md, borderWidth: 1.5, borderColor: sun.border, backgroundColor: sun.card, alignItems: 'center', justifyContent: 'center' },
  segBtnOn:   { backgroundColor: sun.sage, borderColor: sun.sage },
  segEn:      { fontFamily: typography.sansBold, fontSize: 14, color: sun.text, letterSpacing: 0.6 },
  segHi:      { fontFamily: typography.sans, fontSize: 12, color: sun.textSec },

  card:       { marginHorizontal: spacing[5], backgroundColor: sun.card, borderRadius: radii.lg, borderWidth: 1, borderColor: sun.hairline, padding: spacing[3] },
  monthRow:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing[2] },
  monthBtn:   { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  monthName:  { fontFamily: typography.sansBold, fontSize: 17, color: sun.text },
  grid:       { flexDirection: 'row', flexWrap: 'wrap' },
  weekday:    { width: `${100 / 7}%`, textAlign: 'center', fontFamily: typography.monoMedium, fontSize: 12, color: sun.textSec, paddingVertical: 6 },
  cell:       { width: `${100 / 7}%`, alignItems: 'center', paddingVertical: 3, minHeight: 50 },
  dayCircle:  { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  dayToday:   { borderWidth: 1.5, borderColor: sun.sage },
  daySel:     { backgroundColor: sun.sage },
  dayNum:     { fontFamily: typography.sansSemiBold, fontSize: 15, color: sun.text },
  dot:        { width: 6, height: 6, borderRadius: 3, backgroundColor: sun.success, marginTop: 2 },

  section:    { fontFamily: typography.monoMedium, fontSize: 13, color: sun.text, letterSpacing: 1, paddingHorizontal: spacing[5], marginTop: spacing[5], marginBottom: spacing[3] },

  row:        { marginHorizontal: spacing[5], marginBottom: spacing[2], flexDirection: 'row', alignItems: 'center', gap: spacing[3], minHeight: 72, backgroundColor: sun.card, borderRadius: radii.lg, borderWidth: 1, borderColor: sun.hairline, paddingVertical: spacing[3], paddingHorizontal: spacing[4] },
  rowIcon:    { width: 44, height: 44, borderRadius: radii.md, alignItems: 'center', justifyContent: 'center' },
  rowTitle:   { fontFamily: typography.sansBold, fontSize: 17, color: sun.text },
  rowSub:     { fontFamily: typography.sans, fontSize: 14, color: sun.textSec },
  rowStatus:  { fontFamily: typography.monoMedium, fontSize: 11, color: sun.textSec, letterSpacing: 0.8, marginTop: 2 },
  rowCount:   { fontFamily: typography.sansBold, fontSize: 18, color: sun.text },
  rowTime:    { fontFamily: typography.monoMedium, fontSize: 14, color: sun.text },
  rowDate:    { fontFamily: typography.mono, fontSize: 12, color: sun.textSec, marginTop: 2 },
  unit:       { minWidth: 52, height: 44, paddingHorizontal: 6, borderRadius: radii.md, backgroundColor: sun.sageTint, alignItems: 'center', justifyContent: 'center' },
  unitText:   { fontFamily: typography.sansBold, fontSize: 15, color: sun.sage },

  filters:    { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2], paddingHorizontal: spacing[5], marginBottom: spacing[3] },
  chip:       { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing[4], borderRadius: radii.pill, borderWidth: 1.5, borderColor: sun.border, backgroundColor: sun.card },
  chipOn:     { backgroundColor: sun.sage, borderColor: sun.sage },
  chipText:   { fontFamily: typography.sansSemiBold, fontSize: 13, color: sun.text },

  searchBox:  { flexDirection: 'row', alignItems: 'center', gap: spacing[2], marginHorizontal: spacing[5], marginBottom: spacing[3], minHeight: 52, paddingHorizontal: spacing[4], borderRadius: radii.md, borderWidth: 1.5, borderColor: sun.border, backgroundColor: sun.card },
  searchInput:{ flex: 1, fontFamily: typography.sans, fontSize: 16, color: sun.text, paddingVertical: spacing[2] },

  stat:       { flexDirection: 'row', alignItems: 'center', gap: spacing[3], marginHorizontal: spacing[5], backgroundColor: sun.card, borderRadius: radii.lg, borderWidth: 1, borderColor: sun.hairline, padding: spacing[4] },
  statBig:    { fontFamily: typography.sansBold, fontSize: 28, color: sun.sage },
  statLabel:  { flex: 1, fontFamily: typography.sansMedium, fontSize: 14, color: sun.textSec },

  empty:      { fontFamily: typography.sansMedium, fontSize: 15, color: sun.textSec, textAlign: 'center', lineHeight: 22, paddingHorizontal: spacing[6], paddingVertical: spacing[5] },
});
