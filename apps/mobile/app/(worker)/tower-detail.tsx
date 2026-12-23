import { memo, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  FlatList, View, Text, TextInput, TouchableOpacity,
  StyleSheet, ActivityIndicator, Animated,
  type ListRenderItemInfo,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Check, CircleParking, Search, User, X, XCircle } from 'lucide-react-native';
import auth from '@react-native-firebase/auth';
import firestore from '@react-native-firebase/firestore';
import type { CleaningSessionCar } from '@pc/firebase';
import { getCarUrgency, sessionHasOpenWork } from '@pc/firebase/src/worker';
import type { CarUrgency } from '@pc/firebase';
import { typography, spacing, radii } from '@pc/tokens';
import { showDialog } from '../../components/AppDialog';
import OfflineStrip from '../../components/OfflineStrip';
import WorkerLoadError from '../../components/WorkerLoadError';
import { postOrQueue, undoQueuedClean, type OutboxItem } from '../../lib/outbox';
import { useConnectivity } from '../../lib/connectivity';
import { dateLabel, dayBucket, toDate, useNowTick } from '../../lib/sessions';
import { sun, say, both, type SayKey } from '../../theme/worker';

// ─── Types ────────────────────────────────────────────────────────────────────

type Section = 'today' | 'missed';
type Service = 'wash' | 'deep-clean';
type TaskStatus = CleaningSessionCar['status'];
type Filter = 'left' | 'done' | 'all';

interface RawSession {
  id: string;
  scheduledDate: Date;
  updatedAt: Date | null;
  status: string;
  autoClosedBySystem: boolean;
  sessionType?: Service;
  cars: CleaningSessionCar[];
}

interface SessionCar {
  sessionId: string;
  carIndex: number;
  section: Section;
  scheduledDate: Date;
  service: Service;
  status: TaskStatus;
  unavailable: boolean;
  /** Some task on this car is already done — the server then refuses "not available". */
  anyTaskDone: boolean;
  cleanedAt: Date | null;
  customerId: string;
  customerName: string;
  unitNumber: string;
  parkingNumber: string;
  parkingLevel: string;
  carPlate: string;
  carMake: string;
  carModel: string;
  preferredTime: number;
  /** Changed by a tap that is still waiting in the offline outbox. */
  queued: boolean;
}

type ListItem =
  | { kind: 'header'; key: string; label: SayKey; count: number; danger: boolean }
  | { kind: 'car'; key: string; car: SessionCar };

// Online: the server's clean log id (undo_car reverses it). Offline: the
// outbox item id (undo just drops the queued tap before it is sent).
interface UndoState { car: SessionCar; logId?: string; queuedId?: string }

/** sessionId|customerId|carPlate — a flat's car and two-wheeler share customerId, so the plate is part of the key. */
const rowKey = (sessionId: string, customerId: string, carPlate: string) => `${sessionId}|${customerId}|${carPlate}`;

interface QueuedChange { status?: TaskStatus; unavailable?: boolean }

/**
 * Replays queued (not yet sent) car taps over the live data, oldest first, so a
 * worker without signal sees exactly what they tapped — and still sees it after
 * the app is closed and reopened, since the outbox is persisted.
 */
function queuedOverlay(queue: OutboxItem[]): Map<string, QueuedChange> {
  const out = new Map<string, QueuedChange>();
  for (const item of queue) {
    const m = item.path.match(/^\/api\/session\/([^/]+)$/);
    if (!m) continue;
    const b = item.body as { action?: string; customerId?: string; carPlate?: string; service?: string; unavailable?: boolean };
    if (!b.customerId) continue;
    const base = rowKey(decodeURIComponent(m[1]), b.customerId, b.carPlate ?? '');
    const svcKey = `${base}|${b.service === 'deep-clean' ? 'deep-clean' : 'wash'}`;
    if (b.action === 'set_car_unavailable') out.set(base, { ...out.get(base), unavailable: Boolean(b.unavailable) });
    else if (b.action === 'clean_car') out.set(svcKey, { ...out.get(svcKey), status: 'done' });
    else if (b.action === 'start_car') out.set(svcKey, { ...out.get(svcKey), status: 'in_progress' });
    else if (b.action === 'undo_car') out.set(svcKey, { ...out.get(svcKey), status: 'pending' });
  }
  return out;
}

function applyOverlay(car: SessionCar, overlay: Map<string, QueuedChange>): SessionCar {
  if (overlay.size === 0) return car;
  const base = rowKey(car.sessionId, car.customerId, car.carPlate);
  const row = overlay.get(base);
  const task = overlay.get(`${base}|${car.service}`);
  if (!row && !task) return car;
  return {
    ...car,
    ...(task?.status ? { status: task.status, cleanedAt: task.status === 'done' ? car.cleanedAt ?? new Date() : null } : {}),
    ...(row && row.unavailable !== undefined ? { unavailable: row.unavailable } : {}),
    queued: true,
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

// A car tap waits this long for an answer, then is saved on the phone and sent
// in the background, so a weak basement signal never locks the list for long.
const TAP_TIMEOUT_MS = 8_000;

/** What a tap was, in words, for the "not saved" message if the server refuses it. */
function tapLabel(car: SessionCar, body: Record<string, unknown>): string {
  const what = body.action === 'clean_car' ? 'done'
    : body.action === 'start_car' ? 'started'
      : body.action === 'undo_car' ? 'undo'
        : body.unavailable ? 'not here' : 'car is here';
  return [`Flat ${car.unitNumber || '—'}`, car.carPlate, dateLabel(car.scheduledDate), what].filter(Boolean).join(' · ');
}

const URGENCY_ORDER: Record<CarUrgency, number> = { overdue: 0, 'due-soon': 1, later: 2, done: 3 };
const UNDO_MS = 12_000; // long enough to notice a mis-tap with wet hands / gloves

function unitSort(a: SessionCar, b: SessionCar) {
  return (a.unitNumber ?? '').localeCompare(b.unitNumber ?? '', 'en', { numeric: true });
}

function formatSlot(hour: number): string {
  const h    = Math.floor(hour);
  const m    = Math.round((hour % 1) * 60);
  const h12  = h % 12 || 12;
  const ampm = h < 12 ? 'AM' : 'PM';
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}

function carKey(car: SessionCar): string {
  return `${car.sessionId}-${car.carIndex}-${car.service}`;
}

/** Letters and digits only, lower-cased: "A-604", "a604" and "A 604" all match. */
function norm(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Marking the last open car of a missed day "not available" makes the server
 * close that session as done — which would drop the row, and with it the only
 * "car is here" undo. Keep such a session listed for the rest of the day it
 * was closed, so a mis-tap can still be reversed on the same shift.
 */
function closedTodayWithUnavailable(sess: RawSession, now: Date): boolean {
  return sess.status === 'done'
    && sess.updatedAt !== null
    && dayBucket(sess.updatedAt, now) === 'today'
    && sess.cars.some(car => car.unavailable && car.status !== 'done');
}

/** One row per scheduled service (wash / deep clean) on each car. */
function expandCars(sess: RawSession, section: Section): SessionCar[] {
  const rows: SessionCar[] = [];
  (sess.cars ?? []).forEach((car, idx) => {
    // Cars without a `services` map predate per-service tracking: the row
    // status is the single task, typed by the session.
    const services = car.services ?? (sess.sessionType === 'deep-clean'
      ? { deepClean: { status: car.status ?? 'pending', cleanedAt: car.cleanedAt } }
      : { wash: { status: car.status ?? 'pending', cleanedAt: car.cleanedAt } });
    const anyTaskDone = car.status === 'done' || [services.wash, services.deepClean].some(t => t?.status === 'done');
    (['wash', 'deep-clean'] as const).forEach(service => {
      const task = service === 'wash' ? services.wash : services.deepClean;
      // Customer opted out (skipDates) — nothing for the worker to do.
      if (!task || task.status === 'skipped') return;
      // A missed day lists only what is still left to do.
      if (section === 'missed' && task.status === 'done') return;
      rows.push({
        sessionId:     sess.id,
        carIndex:      idx,
        section,
        scheduledDate: sess.scheduledDate,
        service,
        status:        task.status ?? 'pending',
        unavailable:   Boolean(car.unavailable),
        anyTaskDone,
        cleanedAt:     task.cleanedAt ? toDate(task.cleanedAt) : null,
        customerId:    car.customerId ?? '',
        customerName:  car.customerName ?? '',
        unitNumber:    car.unitNumber ?? '',
        parkingNumber: car.parkingNumber ?? '',
        parkingLevel:  car.parkingLevel ?? '',
        carPlate:      car.carPlate ?? '',
        carMake:       car.carMake ?? '',
        carModel:      car.carModel ?? '',
        preferredTime: typeof car.preferredTime === 'number' ? car.preferredTime : 9,
        queued:        false,
      });
    });
  });
  return rows;
}

// ─── Main Screen ──────────────────────────────────────────────────────────────

export default function TowerDetail() {
  const { societyId = '', tower = '' } = useLocalSearchParams<{ societyId?: string; tower?: string }>();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const [sessions, setSessions] = useState<RawSession[]>([]);
  const [loading,  setLoading]  = useState(true);
  const [busyKey,  setBusyKey]  = useState<string | null>(null);
  const [filter,   setFilter]   = useState<Filter>('left');
  const [query,    setQuery]    = useState('');
  const [undo,     setUndo]     = useState<UndoState | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const uid = auth().currentUser?.uid;
  const { queue, refreshPending, isOnline } = useConnectivity();
  const overlay = useMemo(() => queuedOverlay(queue), [queue]);

  // Live sessions for this tower. Day bucketing happens in render (below), so
  // "today" follows the clock rather than the moment this screen mounted.
  useEffect(() => {
    if (!uid) { setLoading(false); return; }

    return firestore()
      .collection('cleaningSessions')
      .where('workerIds', 'array-contains', uid)
      .onSnapshot(snap => {
        const mine: RawSession[] = [];
        snap.docs.forEach(d => {
          const data = d.data() as any;
          if (data.societyId !== societyId || data.tower !== tower || !data.scheduledDate) return;
          const scheduledDate = toDate(data.scheduledDate);
          if (Number.isNaN(scheduledDate.getTime())) return;
          mine.push({
            id: d.id,
            scheduledDate,
            updatedAt: data.updatedAt ? toDate(data.updatedAt) : null,
            status: data.status ?? 'scheduled',
            autoClosedBySystem: data.autoClosedBySystem === true,
            sessionType: data.sessionType,
            cars: data.cars ?? [],
          });
        });
        setSessions(mine);
        // With no signal and nothing saved on the phone, Firestore reports an empty list.
        setLoadFailed(snap.empty && snap.metadata.fromCache);
        setLoading(false);
      }, err => {
        console.warn('[TowerDetail] sessions:', err.message);
        setLoadFailed(true);
        setLoading(false);
      });
  }, [uid, societyId, tower, isOnline, attempt]);

  const now = useNowTick();

  // All rows for this tower, split by day. Everything below is derived from these.
  const { today, missed } = useMemo(() => {
    const t: SessionCar[] = [];
    const m: SessionCar[] = [];
    for (const sess of sessions) {
      const bucket = dayBucket(sess.scheduledDate, now);
      if (bucket === 'today') t.push(...expandCars(sess, 'today').map(car => applyOverlay(car, overlay)));
      else if (bucket === 'overdue' && (sessionHasOpenWork(sess) ||closedTodayWithUnavailable(sess, now))) {
        m.push(...expandCars(sess, 'missed').map(car => applyOverlay(car, overlay)));
      }
      // Future days are not shown: the server refuses to complete them.
    }
    return { today: t, missed: m };
  }, [sessions, now, overlay]);

  const actionableToday = useMemo(() => today.filter(car => !car.unavailable || car.status === 'done'), [today]);
  const done  = actionableToday.filter(car => car.status === 'done').length;
  const total = actionableToday.length;

  const counts = useMemo(() => {
    const all = [...today, ...missed];
    return {
      left: all.filter(car => car.status !== 'done').length,
      done: all.filter(car => car.status === 'done').length,
      all:  all.length,
    };
  }, [today, missed]);

  const items = useMemo(() => {
    const q = norm(query);
    const keep = (car: SessionCar) =>
      (filter === 'all' || (filter === 'done' ? car.status === 'done' : car.status !== 'done'))
      && (!q || [car.unitNumber, car.carPlate, car.customerName, car.parkingNumber].some(v => norm(v).includes(q)));

    // In progress first, then by how late the slot is; parked ("not here")
    // rows sink below open work, finished rows to the bottom.
    const rank = (car: SessionCar) =>
      car.status === 'in_progress' ? -1
        : car.unavailable && car.status !== 'done' ? 2.5
          : URGENCY_ORDER[getCarUrgency(car.preferredTime, car.status, now)];
    const t = today.filter(keep).sort((a, b) => rank(a) - rank(b) || unitSort(a, b));
    const m = missed.filter(keep).sort((a, b) =>
      a.scheduledDate.getTime() - b.scheduledDate.getTime()
      || Number(a.unavailable) - Number(b.unavailable)
      || unitSort(a, b));

    const list: ListItem[] = [];
    if (t.length) {
      list.push({ kind: 'header', key: 'h-today', label: 'today', count: t.length, danger: false });
      t.forEach(car => list.push({ kind: 'car', key: carKey(car), car }));
    }
    if (m.length) {
      list.push({ kind: 'header', key: 'h-missed', label: 'missed', count: m.length, danger: true });
      m.forEach(car => list.push({ kind: 'car', key: carKey(car), car }));
    }
    return list;
  }, [today, missed, filter, query, now]);

  // One action at a time. The ref guards re-entry before the state update
  // lands (a fast double-tap), and keeps the callbacks' identity stable so
  // memoised rows don't all re-render on every tap.
  const busyRef = useRef<string | null>(null);

  // Without signal the tap is saved to the outbox and replayed on reconnect;
  // the overlay above shows it straight away, online or not.
  const runAction = useCallback(async (
    car: SessionCar, body: Record<string, unknown>, failTitle: string,
  ): Promise<{ data?: Record<string, unknown>; queuedId?: string } | null> => {
    if (busyRef.current) return null;
    const key = carKey(car);
    busyRef.current = key;
    setBusyKey(key);
    try {
      const res = await postOrQueue<Record<string, unknown>>(`/api/session/${car.sessionId}`, {
        customerId: car.customerId, carPlate: car.carPlate, service: car.service, ...body,
      }, { label: tapLabel(car, body), timeoutMs: TAP_TIMEOUT_MS });
      if (res.queued) refreshPending();
      // Online success shows up through the live session listener — no local patch needed.
      return res;
    } catch (err) {
      showDialog(failTitle, err instanceof Error ? err.message : 'Please try again.');
      return null;
    } finally {
      busyRef.current = null;
      setBusyKey(null);
    }
  }, [refreshPending]);

  const onStart = useCallback((car: SessionCar) => { void runAction(car, { action: 'start_car' }, 'Unable to start'); }, [runAction]);

  const onDone = useCallback(async (car: SessionCar) => {
    // tappedAt: a replayed offline tap is logged at the time it was made.
    const res = await runAction(car, { action: 'clean_car', tappedAt: Date.now() }, 'Unable to mark done');
    if (res?.queuedId) setUndo({ car, queuedId: res.queuedId });
    else if (res && typeof res.data?.logId === 'string') setUndo({ car, logId: res.data.logId });
  }, [runAction]);

  // Stable identity: UndoBar's expiry timer depends on it, and an inline arrow
  // would restart the countdown on every live-data re-render.
  const clearUndo = useCallback(() => setUndo(null), []);

  const onUndo = useCallback(async () => {
    if (!undo) return;
    const { car, queuedId } = undo;
    let { logId } = undo;
    setUndo(null);
    if (queuedId) {
      const res = await undoQueuedClean(queuedId);
      if (res.dropped) return;
      if (!res.logId) {
        showDialog('Already sent · भेज दिया गया', `Flat ${car.unitNumber} was already sent as done. Ask your supervisor to undo it.`);
        return;
      }
      logId = res.logId; // it went out a moment ago; undo it on the server
    }
    // undo_car finds the row from the log itself; only customerId + logId are read.
    if (logId) await runAction(car, { action: 'undo_car', logId }, 'Unable to undo');
  }, [undo, runAction]);

  const onSetUnavailable = useCallback((car: SessionCar, unavailable: boolean) => {
    if (!unavailable) {
      void runAction(car, { action: 'set_car_unavailable', unavailable: false }, 'Unable to update');
      return;
    }
    showDialog(
      'Car not here? · गाड़ी नहीं है?',
      `Mark ${car.carPlate || 'this car'} (flat ${car.unitNumber}) as not available${car.section === 'missed' ? ` for ${dateLabel(car.scheduledDate)}` : ' today'}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Not available', style: 'destructive', onPress: () => void runAction(car, { action: 'set_car_unavailable', unavailable: true }, 'Unable to update') },
      ],
    );
  }, [runAction]);

  const renderItem = useCallback(({ item }: ListRenderItemInfo<ListItem>) => {
    if (item.kind === 'header') {
      return (
        <View style={s.sectionHeader}>
          <Text style={[s.sectionEn, item.danger && { color: sun.danger }]}>{say[item.label][0]} · {item.count}</Text>
          <Text style={[s.sectionHi, item.danger && { color: sun.danger }]}>{say[item.label][1]}</Text>
        </View>
      );
    }
    return (
      <CarCard
        car={item.car}
        now={now}
        isBusy={busyKey === item.key}
        anyBusy={busyKey !== null}
        onStart={onStart}
        onDone={onDone}
        onSetUnavailable={onSetUnavailable}
      />
    );
  }, [busyKey, now, onStart, onDone, onSetUnavailable]);

  const pct = total > 0 ? done / total : 0;

  const emptyText = query.trim()
    ? `No car matches “${query.trim()}”.`
    : filter === 'done'
      ? 'Nothing finished yet today.'
      : filter === 'left' && counts.all > 0
        ? 'All cars done. Great work. · सब गाड़ियाँ हो गईं'
        : 'No cars scheduled for this tower today.';

  return (
    <View style={s.root}>
      {/* Header — padded below the status bar (edge-to-edge on Android). */}
      <View style={[s.header, { paddingTop: insets.top + spacing[2] }]}>
        <View style={s.headerRow}>
          <TouchableOpacity
            style={s.back}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="Back"
            hitSlop={8}
          >
            <ArrowLeft size={22} color={sun.text} strokeWidth={2} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={s.title} numberOfLines={1}>{tower}</Text>
            <Text style={s.subtitle}>
              <Text style={s.subtitleStrong}>{done} of {total}</Text> done today · {total - done} {say.carsLeft[0]} · {say.carsLeft[1]}
            </Text>
          </View>
        </View>
        <View style={s.progressTrack} accessibilityLabel={`${done} of ${total} cars done`}>
          <View style={[s.progressFill, { width: `${Math.round(pct * 100)}%` }]} />
        </View>

        {/* Search: flats and plates are what a worker reads off the car. */}
        <View style={s.searchBox}>
          <Search size={18} color={sun.textSec} strokeWidth={2} />
          <TextInput
            style={s.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder="Flat or plate · फ्लैट या नंबर"
            placeholderTextColor={sun.textSec}
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel="Search by flat or plate"
          />
          {query ? (
            <TouchableOpacity onPress={() => setQuery('')} hitSlop={10} accessibilityLabel="Clear search">
              <X size={18} color={sun.textSec} strokeWidth={2} />
            </TouchableOpacity>
          ) : null}
        </View>

        <View style={s.segment} accessibilityRole="tablist">
          {(['left', 'done', 'all'] as Filter[]).map(f => {
            const active = filter === f;
            const label = f === 'left' ? say.left : f === 'done' ? say.doneTab : say.all;
            return (
              <TouchableOpacity
                key={f}
                onPress={() => setFilter(f)}
                style={[s.segBtn, active && s.segBtnOn]}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                activeOpacity={0.8}
              >
                <Text style={[s.segEn, active && s.segTextOn]}>{label[0]} {counts[f]}</Text>
                <Text style={[s.segHi, active && s.segTextOn]}>{label[1]}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      <OfflineStrip />

      {loadFailed && sessions.length === 0 ? (
        <WorkerLoadError onRetry={() => { setLoadFailed(false); setLoading(true); setAttempt(n => n + 1); }} />
      ) : loading ? (
        <ActivityIndicator style={{ marginTop: spacing[8] }} color={sun.textSec} size="large" />
      ) : (
        <FlatList
          data={items}
          keyExtractor={item => item.key}
          renderItem={renderItem}
          extraData={busyKey}
          contentContainerStyle={[s.list, { paddingBottom: spacing[10] + insets.bottom + (undo ? 72 : 0) }]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          ListEmptyComponent={
            <View style={s.empty}>
              {filter === 'left' && !query.trim() && counts.all > 0
                ? <Check size={32} color={sun.success} strokeWidth={2.5} />
                : null}
              <Text style={s.emptyText}>{emptyText}</Text>
            </View>
          }
          showsVerticalScrollIndicator={false}
          // A tower can hold 300+ cars × 2 services; only mount what's near the viewport.
          initialNumToRender={8}
          maxToRenderPerBatch={8}
          windowSize={7}
          removeClippedSubviews
        />
      )}

      {undo ? <UndoBar key={undo.logId ?? undo.queuedId}undo={undo} bottom={insets.bottom} onUndo={onUndo} onExpire={clearUndo} /> : null}
    </View>
  );
}

// ─── Undo bar ─────────────────────────────────────────────────────────────────

function UndoBar({ undo, bottom, onUndo, onExpire }: { undo: UndoState; bottom: number; onUndo: () => void; onExpire: () => void }) {
  const y = useRef(new Animated.Value(80)).current;
  useEffect(() => {
    Animated.spring(y, { toValue: 0, useNativeDriver: true, tension: 120, friction: 14 }).start();
    const t = setTimeout(onExpire, UNDO_MS);
    return () => clearTimeout(t);
  }, [y, onExpire]);
  return (
    <Animated.View style={[s.undoBar, { bottom: bottom + spacing[3], transform: [{ translateY: y }] }]} accessibilityLiveRegion="polite">
      <Check size={20} color="#fff" strokeWidth={2.5} />
      <Text style={s.undoText} numberOfLines={1}>Flat {undo.car.unitNumber} done · हो गया</Text>
      <TouchableOpacity onPress={onUndo} style={s.undoBtn} accessibilityRole="button" accessibilityLabel="Undo mark done">
        <Text style={s.undoBtnText}>{both('undo')}</Text>
      </TouchableOpacity>
    </Animated.View>
  );
}

// ─── Car card ─────────────────────────────────────────────────────────────────

function BiButton({ en, hi, onPress, disabled, busy, variant, flex = 1, label }: {
  en: string; hi: string; onPress: () => void; disabled: boolean; busy: boolean;
  variant: 'start' | 'done' | 'ghost' | 'ghostDanger'; flex?: number; label: string;
}) {
  const filled = variant === 'start' || variant === 'done';
  const color = filled ? '#fff' : variant === 'ghostDanger' ? sun.danger : sun.text;
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      style={[
        s.btn,
        { flex },
        variant === 'start' && { backgroundColor: sun.sage, borderColor: sun.sage },
        variant === 'done' && { backgroundColor: sun.success, borderColor: sun.success },
        variant === 'ghost' && { borderColor: sun.border },
        variant === 'ghostDanger' && { borderColor: sun.danger },
        disabled && !busy && { opacity: 0.45 },
      ]}
    >
      {busy ? <ActivityIndicator color={color} /> : (
        <>
          <Text style={[s.btnEn, { color }]}>{en}</Text>
          <Text style={[s.btnHi, { color }]}>{hi}</Text>
        </>
      )}
    </TouchableOpacity>
  );
}

// Hindi is always set in the sans face: the mono label font has no Devanagari,
// and its letter-spacing pulls the fallback glyphs apart.
function Chip({ text, hi, fg, bg }: { text: string; hi?: string; fg: string; bg: string }) {
  return (
    <View style={[s.chip, { backgroundColor: bg }]}>
      <Text style={[s.chipText, { color: fg }]}>
        {text}
        {hi ? <Text style={[s.chipHi, { color: fg }]}>  {hi}</Text> : null}
      </Text>
    </View>
  );
}

function clock(d: Date): string {
  return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }).toUpperCase();
}

const CarCard = memo(function CarCard({
  car, now, isBusy, anyBusy, onStart, onDone, onSetUnavailable,
}: {
  car: SessionCar;
  now: Date;
  isBusy: boolean;
  anyBusy: boolean;
  onStart: (car: SessionCar) => void;
  onDone: (car: SessionCar) => void;
  onSetUnavailable: (car: SessionCar, unavailable: boolean) => void;
}) {
  const isDone        = car.status === 'done';
  const isCleaning    = car.status === 'in_progress';
  const isUnavailable = car.unavailable && !isDone;
  const urgency       = getCarUrgency(car.preferredTime, car.status, now);
  const vehicle       = [car.carMake, car.carModel].filter(Boolean).join(' ');
  const parking       = [car.parkingLevel, car.parkingNumber].filter(Boolean).join(' · ');

  // Finished and parked rows collapse to one line each: still findable, but
  // they stop competing with the cars that need work.
  if (isDone || isUnavailable) {
    return (
      <View style={[s.card, s.cardMuted]}>
        <View style={s.compactRow}>
          {isDone
            ? <View style={[s.compactIcon, { backgroundColor: sun.success }]}><Check size={16} color="#fff" strokeWidth={3} /></View>
            : <View style={[s.compactIcon, { backgroundColor: sun.textSec }]}><XCircle size={16} color="#fff" strokeWidth={2} /></View>}
          <View style={{ flex: 1 }}>
            <Text style={s.compactFlat} numberOfLines={1}>
              {car.unitNumber}<Text style={s.compactPlate}>   {car.carPlate}</Text>
              {car.service === 'deep-clean' ? <Text style={s.compactPlate}>  · {say.deepClean[0]}</Text> : null}
            </Text>
            <Text style={[s.compactStatus, { color: isDone ? sun.success : sun.textSec }]}>
              {isDone ? say.cleaned[0] : say.notAvailable[0]}
              <Text style={s.compactHi}>  {isDone ? say.cleaned[1] : say.notAvailable[1]}</Text>
              {isDone && car.cleanedAt ? `  · ${clock(car.cleanedAt)}` : ''}
            </Text>
            {car.queued ? (
              <Text style={[s.compactStatus, { color: sun.warning }]}>
                {say.queued[0]}<Text style={s.compactHi}>  {say.queued[1]}</Text>
              </Text>
            ) : null}
          </View>
          {isUnavailable ? (
            <BiButton
              en={say.carIsHere[0]} hi={say.carIsHere[1]} label="Car is here after all"
              onPress={() => onSetUnavailable(car, false)} disabled={anyBusy} busy={isBusy} variant="ghost" flex={0}
            />
          ) : null}
        </View>
      </View>
    );
  }

  const statusChip = isCleaning
    ? <Chip text={say.inProgress[0]} hi={say.inProgress[1]} fg={sun.warning} bg={sun.warningTint} />
    : car.section === 'missed'
      ? <Chip text={`MISSED · ${dateLabel(car.scheduledDate).toUpperCase()}`} fg={sun.danger} bg={sun.dangerTint} />
      : urgency === 'overdue'
        ? <Chip text={`${say.late[0]} · ${formatSlot(car.preferredTime)}`} fg={sun.danger} bg={sun.dangerTint} />
        : urgency === 'due-soon'
          ? <Chip text={`${say.due[0]} · ${formatSlot(car.preferredTime)}`} fg={sun.info} bg={sun.infoTint} />
          : <Chip text={formatSlot(car.preferredTime)} fg={sun.textSec} bg={sun.cardMuted} />;

  return (
    <View style={[s.card, isCleaning && s.cardActive]}>
      <View style={s.topRow}>
        <Text style={s.flat} numberOfLines={1}>{car.unitNumber || '—'}</Text>
        {car.service === 'deep-clean' ? <Chip text={say.deepClean[0]} hi={say.deepClean[1]} fg={sun.info} bg={sun.infoTint} /> : null}
        <View style={{ flex: 1 }} />
        {statusChip}
      </View>

      <Text style={s.plateLine} numberOfLines={1}>
        <Text style={s.plate}>{car.carPlate}</Text>
        {vehicle ? <Text style={s.vehicle}>  {vehicle}</Text> : null}
      </Text>

      {parking ? (
        <View style={s.metaRow}>
          <CircleParking size={18} color={sun.textSec} strokeWidth={2} />
          <Text style={s.metaStrong} numberOfLines={1}>{parking}</Text>
        </View>
      ) : null}
      {car.customerName ? (
        <View style={s.metaRow}>
          <User size={16} color={sun.textSec} strokeWidth={2} />
          <Text style={s.meta} numberOfLines={1}>{car.customerName}</Text>
        </View>
      ) : null}

      <View style={s.actions}>
        {isCleaning ? (
          <BiButton
            en={say.done[0]} hi={say.done[1]} label={`Mark flat ${car.unitNumber} done`}
            onPress={() => onDone(car)} disabled={anyBusy} busy={isBusy} variant="done"
          />
        ) : (
          <>
            {!car.anyTaskDone ? (
              <BiButton
                en={say.notHere[0]} hi={say.notHere[1]} label={`Flat ${car.unitNumber}: car not here`}
                onPress={() => onSetUnavailable(car, true)} disabled={anyBusy} busy={false} variant="ghostDanger"
              />
            ) : null}
            <BiButton
              en={say.start[0]} hi={say.start[1]} label={`Start cleaning flat ${car.unitNumber}`}
              onPress={() => onStart(car)} disabled={anyBusy} busy={isBusy} variant="start" flex={1.6}
            />
          </>
        )}
      </View>
    </View>
  );
});

// ─── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root:           { flex: 1, backgroundColor: sun.bg },

  header:         { paddingHorizontal: spacing[5], paddingBottom: spacing[3], gap: spacing[3], backgroundColor: sun.bg, borderBottomWidth: 1, borderBottomColor: sun.hairline },
  headerRow:      { flexDirection: 'row', alignItems: 'center', gap: spacing[3] },
  back:           { width: 44, height: 44, borderRadius: radii.pill, borderWidth: 1, borderColor: sun.border, backgroundColor: sun.card, alignItems: 'center', justifyContent: 'center' },
  title:          { fontFamily: typography.sansBold, fontSize: 24, color: sun.text, letterSpacing: -0.4 },
  subtitle:       { fontFamily: typography.sans, fontSize: 14, color: sun.textSec, marginTop: 1 },
  subtitleStrong: { fontFamily: typography.sansSemiBold, color: sun.text },
  progressTrack:  { height: 8, borderRadius: 4, backgroundColor: sun.cardMuted, overflow: 'hidden' },
  progressFill:   { height: 8, borderRadius: 4, backgroundColor: sun.success },

  searchBox:      { flexDirection: 'row', alignItems: 'center', gap: spacing[2], minHeight: 50, paddingHorizontal: spacing[4], borderRadius: radii.md, borderWidth: 1.5, borderColor: sun.border, backgroundColor: sun.card },
  searchInput:    { flex: 1, fontFamily: typography.sansMedium, fontSize: 17, color: sun.text, paddingVertical: 10 },

  segment:        { flexDirection: 'row', gap: spacing[2] },
  segBtn:         { flex: 1, minHeight: 50, borderRadius: radii.md, borderWidth: 1.5, borderColor: sun.border, backgroundColor: sun.card, alignItems: 'center', justifyContent: 'center', paddingVertical: 4 },
  segBtnOn:       { backgroundColor: sun.text, borderColor: sun.text },
  segEn:          { fontFamily: typography.sansBold, fontSize: 14, color: sun.text, letterSpacing: 0.4 },
  segHi:          { fontFamily: typography.sans, fontSize: 12, color: sun.textSec },
  segTextOn:      { color: '#fff' },

  list:           { paddingHorizontal: spacing[4], paddingTop: spacing[2], gap: spacing[3] },
  sectionHeader:  { flexDirection: 'row', alignItems: 'baseline', gap: spacing[2], paddingHorizontal: spacing[1], marginTop: spacing[3] },
  sectionEn:      { fontFamily: typography.monoMedium, fontSize: 13, color: sun.text, letterSpacing: 1 },
  sectionHi:      { fontFamily: typography.sans, fontSize: 13, color: sun.textSec },

  card:           { backgroundColor: sun.card, borderRadius: radii.lg, borderWidth: 1, borderColor: sun.hairline, padding: spacing[4], gap: spacing[2] },
  cardActive:     { borderColor: sun.warning, borderWidth: 2 },
  cardMuted:      { backgroundColor: sun.cardMuted, paddingVertical: spacing[3] },

  topRow:         { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  flat:           { fontFamily: typography.sansBold, fontSize: 28, color: sun.sage, letterSpacing: -0.5 },
  plateLine:      { marginTop: -2 },
  plate:          { fontFamily: typography.monoMedium, fontSize: 18, color: sun.text, letterSpacing: 1 },
  vehicle:        { fontFamily: typography.sans, fontSize: 15, color: sun.textSec },
  metaRow:        { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  metaStrong:     { fontFamily: typography.sansSemiBold, fontSize: 16, color: sun.text, flex: 1 },
  meta:           { fontFamily: typography.sans, fontSize: 15, color: sun.textSec, flex: 1 },

  chip:           { borderRadius: radii.pill, paddingHorizontal: 10, paddingVertical: 5 },
  chipText:       { fontFamily: typography.monoMedium, fontSize: 12, letterSpacing: 0.5 },
  chipHi:         { fontFamily: typography.sansMedium, fontSize: 12, letterSpacing: 0 },
  compactHi:      { fontFamily: typography.sansMedium, fontSize: 12, letterSpacing: 0 },

  actions:        { flexDirection: 'row', gap: spacing[2], marginTop: spacing[2] },
  btn:            { minHeight: 56, borderRadius: radii.md, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing[3] },
  btnEn:          { fontFamily: typography.sansBold, fontSize: 16, letterSpacing: 0.6 },
  btnHi:          { fontFamily: typography.sans, fontSize: 13, marginTop: 1 },

  compactRow:     { flexDirection: 'row', alignItems: 'center', gap: spacing[3] },
  compactIcon:    { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  compactFlat:    { fontFamily: typography.sansBold, fontSize: 18, color: sun.text },
  compactPlate:   { fontFamily: typography.mono, fontSize: 14, color: sun.textSec, letterSpacing: 0.6 },
  compactStatus:  { fontFamily: typography.monoMedium, fontSize: 12, letterSpacing: 0.5, marginTop: 2 },

  empty:          { alignItems: 'center', gap: spacing[3], paddingVertical: spacing[10], paddingHorizontal: spacing[6] },
  emptyText:      { fontFamily: typography.sansMedium, fontSize: 16, color: sun.textSec, textAlign: 'center', lineHeight: 23 },

  undoBar:        { position: 'absolute', left: spacing[4], right: spacing[4], flexDirection: 'row', alignItems: 'center', gap: spacing[3], backgroundColor: sun.text, borderRadius: radii.md, paddingLeft: spacing[4], paddingRight: spacing[2], minHeight: 60, elevation: 6, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 10, shadowOffset: { width: 0, height: 4 } },
  undoText:       { flex: 1, fontFamily: typography.sansSemiBold, fontSize: 15, color: '#fff' },
  undoBtn:        { minHeight: 44, paddingHorizontal: spacing[4], borderRadius: radii.sm, backgroundColor: sun.sageTint, alignItems: 'center', justifyContent: 'center' },
  undoBtnText:    { fontFamily: typography.sansBold, fontSize: 14, color: sun.sage, letterSpacing: 0.4 },
});
