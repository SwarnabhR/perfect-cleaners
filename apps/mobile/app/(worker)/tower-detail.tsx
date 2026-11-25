import { memo, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  FlatList, View, Text, TouchableOpacity,
  StyleSheet, ActivityIndicator, Alert,
  type ListRenderItemInfo,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { CheckCircle2, Circle, Loader } from 'lucide-react-native';
import auth from '@react-native-firebase/auth';
import firestore from '@react-native-firebase/firestore';
import type { Worker, CleaningSessionCar } from '@pc/firebase';
import { getCarUrgency } from '@pc/firebase/src/worker';
import type { CarUrgency } from '@pc/firebase';
import { typography, spacing, radii } from '@pc/tokens';
import { useThemeColors } from '../../theme';
import { ScreenHeader } from '../../components/RowGroup';

// ─── Types ────────────────────────────────────────────────────────────────────

interface SessionCar extends CleaningSessionCar {
  sessionId: string;
  carIndex: number;
  sessionType: 'wash' | 'deep-clean';
  service: 'wash' | 'deep-clean';
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function todayStart(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function isLocalDateMatch(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate();
}

function unitSort(a: SessionCar, b: SessionCar) {
  return (a.unitNumber ?? '').localeCompare(b.unitNumber ?? '', 'en', { numeric: true });
}

const URGENCY_ORDER: Record<CarUrgency, number> = { overdue: 0, 'due-soon': 1, later: 2, done: 3 };

function formatSlot(hour: number): string {
  const h    = Math.floor(hour);
  const m    = Math.round((hour % 1) * 60);
  const h12  = h % 12 || 12;
  const ampm = h < 12 ? 'AM' : 'PM';
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}

// ─── Main Screen ──────────────────────────────────────────────────────────────

export default function TowerDetail() {
  const { societyId = '', tower = '' } = useLocalSearchParams<{ societyId?: string; tower?: string }>();
  const c = useThemeColors();

  const [worker,  setWorker]  = useState<(Worker & { id: string }) | null>(null);
  const [cars,    setCars]    = useState<SessionCar[]>([]);
  const [loading, setLoading] = useState(true);
  const [marking, setMarking] = useState<string | null>(null);

  const uid = auth().currentUser?.uid;

  // Live worker profile
  useEffect(() => {
    if (!uid) return;
    return firestore().collection('workers').doc(uid).onSnapshot(snap => {
      if (snap.exists()) setWorker({ ...(snap.data() as Worker), id: snap.id });
    });
  }, [uid]);

  // Live cleaning sessions for today, scoped to this tower
  useEffect(() => {
    if (!uid) return;

    const today = todayStart();

    return firestore()
      .collection('cleaningSessions')
      .where('workerIds', 'array-contains', uid)
      .onSnapshot(snap => {
        const towerCars: SessionCar[] = [];

        snap.docs.forEach(d => {
          const data = d.data() as any;
          const scheduledDate = data.scheduledDate?.toDate?.() ?? data.scheduledDate;
          if (!scheduledDate) return;
          const sessionDate = scheduledDate instanceof Date ? scheduledDate : new Date(scheduledDate);
          if (!isLocalDateMatch(sessionDate, today)) return;
          if (data.societyId !== societyId || data.tower !== tower) return;

          (data.cars ?? []).forEach((car: any, idx: number) => {
            // Skipped (customer opted out today) cars stay off the worker's
            // checklist entirely — nothing here is actionable for them.
            const services = car.services ?? (data.sessionType === 'deep-clean'
              ? { deepClean: { status: car.status ?? 'pending' } }
              : { wash: { status: car.status ?? 'pending' } });
            (['wash', 'deep-clean'] as const).forEach(service => {
              const serviceTask = service === 'wash' ? services.wash : services.deepClean;
              if (!serviceTask || serviceTask.status === 'skipped') return;
              towerCars.push({
              customerId:    car.customerId ?? '',
              customerName:  car.customerName ?? '',
              unitNumber:    car.unitNumber ?? '',
              parkingNumber: car.parkingNumber ?? '',
              parkingLevel:  car.parkingLevel ?? '',
              carPlate:      car.carPlate ?? '',
              carMake:       car.carMake ?? '',
              carModel:      car.carModel ?? '',
              preferredTime: car.preferredTime ?? 9,
              status:        serviceTask.status ?? 'pending',
              cleanedBy:     serviceTask.cleanedBy ?? car.cleanedBy,
              cleanedAt:     serviceTask.cleanedAt ?? car.cleanedAt,
              sessionId:     d.id,
              carIndex:      idx,
              sessionType: service === 'deep-clean' ? 'deep-clean' : 'wash',
              service,
            });
            });
          });
        });

        towerCars.sort((a, b) => {
          const ua = getCarUrgency(a.preferredTime, a.status);
          const ub = getCarUrgency(b.preferredTime, b.status);
          if (URGENCY_ORDER[ua] !== URGENCY_ORDER[ub]) return URGENCY_ORDER[ua] - URGENCY_ORDER[ub];
          return unitSort(a, b);
        });

        // (A per-snapshot cleaningLogs query used to run here to attach a
        // `logId` nothing ever read — an extra network round-trip plus a second
        // full-list re-render on every car update. Removed.)
        setCars(towerCars);
        setLoading(false);
      }, err => {
        console.warn('[TowerDetail] sessions:', err.message);
        setLoading(false);
      });
  }, [uid, societyId, tower]);

  const markCleaning = useCallback(async (car: SessionCar) => {
    try {
      const token = await auth().currentUser?.getIdToken();
      const response = await fetch(`${process.env.EXPO_PUBLIC_WEB_API_URL ?? 'https://perfectcleaners.co.in'}/api/session/${car.sessionId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'start_car', customerId: car.customerId, carPlate: car.carPlate, service: car.service }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? 'Try again.');
    } catch (err) {
      Alert.alert('Unable to start', err instanceof Error ? err.message : 'Try again.');
    }
  }, []);

  // Refs keep markDone's identity stable. Depending on `marking`/`worker` state
  // made it a new function after every tap and every profile snapshot, which
  // invalidated every memoised row in the list.
  const markingRef = useRef<string | null>(null);
  const workerRef  = useRef(worker);
  workerRef.current = worker;

  const markDone = useCallback(async (car: SessionCar) => {
    if (markingRef.current || !uid || !workerRef.current) return;
    const key = carKey(car);
    markingRef.current = key;
    setMarking(key);

    try {
      const token = await auth().currentUser?.getIdToken();
      const response = await fetch(`${process.env.EXPO_PUBLIC_WEB_API_URL ?? 'https://perfectcleaners.co.in'}/api/session/${car.sessionId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'clean_car', customerId: car.customerId, carPlate: car.carPlate, service: car.service }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? 'Failed to complete service.');
    } catch (err: any) {
      Alert.alert('Error', err?.message ?? 'Failed to mark car as done.');
    } finally {
      markingRef.current = null;
      setMarking(null);
    }
  }, [uid]);

  const done  = useMemo(() => cars.filter(cr => cr.status === 'done').length, [cars]);
  const total = cars.length;

  const s = useMemo(() => makeStyles(c), [c]);

  const renderItem = useCallback(({ item }: ListRenderItemInfo<SessionCar>) => (
    <CarRow
      car={item}
      isMarking={marking === carKey(item)}
      onStartCleaning={markCleaning}
      onMarkDone={markDone}
      c={c}
      s={s}
    />
  ), [marking, markCleaning, markDone, c, s]);

  return (
    <View style={[s.root]}>
      <ScreenHeader
        title={tower}
        trailing={
          <Text style={s.headerCount}>{done}/{total}</Text>
        }
      />
      {loading ? (
        <ActivityIndicator style={{ marginTop: spacing[8] }} color={c.fg3} />
      ) : (
        <FlatList
          data={cars}
          keyExtractor={carKey}
          renderItem={renderItem}
          extraData={marking}
          contentContainerStyle={s.carList}
          ItemSeparatorComponent={RowGap}
          ListEmptyComponent={
            <View style={s.emptyList}>
              <Text style={s.emptyListText}>No cars scheduled for this tower today.</Text>
            </View>
          }
          showsVerticalScrollIndicator={false}
          // A tower can hold 300+ cars × 2 services; only mount what's near the viewport.
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={7}
          removeClippedSubviews
        />
      )}
    </View>
  );
}

function carKey(car: SessionCar): string {
  return `${car.sessionId}-${car.carIndex}-${car.service}`;
}

function RowGap() {
  return <View style={{ height: spacing[2] }} />;
}

// ─── Car Row ──────────────────────────────────────────────────────────────────

const CarRow = memo(function CarRow({
  car, isMarking, onStartCleaning, onMarkDone, c, s,
}: {
  car: SessionCar;
  isMarking: boolean;
  onStartCleaning: (car: SessionCar) => void;
  onMarkDone: (car: SessionCar) => void;
  c: ReturnType<typeof useThemeColors>;
  s: ReturnType<typeof makeStyles>;
}) {
  const isDone     = car.status === 'done';
  const isCleaning = car.status === 'in_progress';
  const urgency    = getCarUrgency(car.preferredTime, car.status);

  return (
    <View style={[s.carRow, isDone && s.carRowDone]}>
      <View style={s.carStatusIcon}>
        {isDone
          ? <CheckCircle2 size={20} color={c.success} strokeWidth={2} />
          : isCleaning
            ? <Loader size={20} color={c.warning} strokeWidth={1.5} />
            : <Circle size={20} color={c.fg3} strokeWidth={1.5} />
        }
      </View>

      <View style={s.carInfo}>
        <View style={s.carInfoTop}>
          <Text style={[s.carUnit, isDone && s.textMuted]}>FLAT {car.unitNumber}</Text>
          <Text style={[s.carName, isDone && s.textMuted]} numberOfLines={1}>
            {car.customerName}
          </Text>
          {car.service === 'deep-clean' && (
            <View style={s.deepCleanTag}>
              <Text style={s.deepCleanTagText}>DEEP CLEAN</Text>
            </View>
          )}
        </View>
        <Text style={[s.carPlate, isDone && s.textMuted]}>
          CAR {car.carPlate}
          {(car.carMake || car.carModel)
            ? ` · ${[car.carMake, car.carModel].filter(Boolean).join(' ')}`
            : ''}
          {(car.parkingLevel || car.parkingNumber) ? ` · PARKING ${[car.parkingLevel, car.parkingNumber].filter(Boolean).join(' · ')}` : ''}
        </Text>
        {!isDone && (
          urgency === 'overdue' ? (
            <View style={[s.urgencyChip, s.urgencyOverdue]}>
              <Text style={[s.urgencyChipText, { color: c.danger }]}>OVERDUE · {formatSlot(car.preferredTime)}</Text>
            </View>
          ) : urgency === 'due-soon' ? (
            <View style={[s.urgencyChip, s.urgencyDueSoon]}>
              <Text style={[s.urgencyChipText, { color: c.info }]}>DUE · {formatSlot(car.preferredTime)}</Text>
            </View>
          ) : (
            <Text style={s.urgencyLater}>{formatSlot(car.preferredTime)}</Text>
          )
        )}
      </View>

      {!isDone && (
        <TouchableOpacity
          style={[s.carAction, isCleaning ? s.carActionDone : s.carActionStart]}
          onPress={() => (isCleaning ? onMarkDone(car) : onStartCleaning(car))}
          disabled={isMarking}
          activeOpacity={0.8}
        >
          {isMarking
            ? <ActivityIndicator size="small" color="#fff" />
            : <Text style={s.carActionText}>{isCleaning ? 'DONE ✓' : 'CLEAN →'}</Text>
          }
        </TouchableOpacity>
      )}
    </View>
  );
});

// ─── Styles ───────────────────────────────────────────────────────────────────

function makeStyles(c: ReturnType<typeof useThemeColors>) {
  return StyleSheet.create({
    root:                  { flex: 1, backgroundColor: c.ink },
    headerCount:           { fontFamily: typography.mono, fontSize: 12, color: c.fg3, letterSpacing: 0.4 },
    carList:               { paddingHorizontal: spacing[5], paddingTop: spacing[3], paddingBottom: spacing[10] },
    emptyList:             { paddingVertical: spacing[6], paddingHorizontal: spacing[5] },
    emptyListText:         { fontFamily: typography.sans, fontSize: 13, color: c.fg3, textAlign: 'center', lineHeight: 20 },
    carRow:                { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: c.card, borderWidth: 1, borderColor: c.line, borderRadius: radii.md, padding: 12 },
    carRowDone:            { opacity: 0.5 },
    carStatusIcon:         { flexShrink: 0 },
    carInfo:               { flex: 1, gap: 3 },
    carInfoTop:            { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
    carUnit:               { fontFamily: typography.mono, fontSize: 11, color: c.sageHi, letterSpacing: 0.6 },
    carName:               { fontFamily: typography.sansMedium, fontSize: 13, color: c.fg, flex: 1 },
    deepCleanTag:          { flexShrink: 0, backgroundColor: c.info + '26', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
    deepCleanTagText:      { fontFamily: typography.mono, fontSize: 8.5, color: c.info, letterSpacing: 0.4 },
    carPlate:              { fontFamily: typography.mono, fontSize: 10.5, color: c.fg3, letterSpacing: 0.5 },
    textMuted:             { color: c.fg4 },
    urgencyChip:           { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, marginTop: 2 },
    urgencyOverdue:        { backgroundColor: c.danger + '26' },
    urgencyDueSoon:        { backgroundColor: c.info + '26' },
    urgencyChipText:       { fontFamily: typography.mono, fontSize: 8.5, letterSpacing: 0.4 },
    urgencyLater:          { fontFamily: typography.mono, fontSize: 9, color: c.fg3, letterSpacing: 0.4, marginTop: 2 },
    carAction:             { borderRadius: radii.pill, borderWidth: 1, paddingVertical: 7, paddingHorizontal: 12, minWidth: 72, alignItems: 'center' },
    carActionStart:        { backgroundColor: c.sage, borderColor: c.sage },
    carActionDone:         { backgroundColor: c.success, borderColor: c.success },
    carActionText:         { fontFamily: typography.mono, fontSize: 10.5, color: '#fff', letterSpacing: 0.6 },
  });
}
