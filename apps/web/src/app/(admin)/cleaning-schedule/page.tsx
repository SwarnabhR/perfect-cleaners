'use client';
import { useEffect, useMemo, useState } from 'react';
import { collection, query, where, orderBy, limit, getDocs, getDoc, onSnapshot, doc, setDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '@pc/firebase';
import type { CleaningSession, CleaningSessionStatus, Worker, Society } from '@pc/firebase';
import { buildSessionCars, computeSessionStartAt, resolveTowerStartMinutes, type SocietyCarSourceCustomer } from '@pc/firebase';
import Card from '@/components/ui/Card';
import Eyebrow from '@/components/ui/Eyebrow';
import Icon from '@/components/ui/Icon';
import StatusPill from '@/components/ui/StatusPill';
import CalendarMonth from '@/components/ui/CalendarMonth';
import { adminPost } from '@/lib/admin-post';
import { sessionStatusLabel } from '@/lib/session-status';

const MISSED_REASONS: { value: 'holiday' | 'worker_unavailable' | 'other'; label: string }[] = [
  { value: 'holiday',            label: 'Society holiday' },
  { value: 'worker_unavailable', label: 'Worker unavailable' },
  { value: 'other',              label: 'Other' },
];

type LiveSession = CleaningSession & { id: string };

interface CreateSessionForm {
  societyId: string;
  societyName: string;
  tower: string;
  scheduledDate: string;
  workerIds: string[];
  sessionType: 'wash' | 'deep-clean';
}

const BLANK_FORM: CreateSessionForm = {
  societyId: '',
  societyName: '',
  tower: '',
  scheduledDate: new Date().toISOString().split('T')[0],
  workerIds: [],
  sessionType: 'wash',
};

const monoLabel: React.CSSProperties = {
  fontFamily: 'var(--pc-mono)',
  fontSize: 9.5,
  color: 'var(--pc-fg-3)',
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  margin: '0 0 6px',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '10px 14px',
  boxSizing: 'border-box',
  background: 'var(--pc-card)',
  border: '1px solid var(--pc-line)',
  borderRadius: 8,
  color: 'var(--pc-fg)',
  fontFamily: 'var(--pc-sans)',
  fontSize: 14,
  outline: 'none',
};

function missedSummary(s: LiveSession, r: { sent: number; failed: number; noPhone: number; smsError?: boolean }): string {
  const parts = [`${s.societyName} · ${s.tower} is marked missed.`];
  if (r.smsError) parts.push('Some residents could not be texted. Check Notifications for who was reached.');
  else if (r.sent + r.failed + r.noPhone === 0) parts.push('No cars were left uncleaned, so nobody was texted.');
  else {
    parts.push(`${r.sent} resident${r.sent === 1 ? '' : 's'} texted.`);
    if (r.failed) parts.push(`${r.failed} text${r.failed === 1 ? '' : 's'} failed.`);
    if (r.noPhone) parts.push(`${r.noPhone} without a valid phone number.`);
  }
  return parts.join(' ');
}

function toDate(value: unknown): Date {
  if (value && typeof (value as { toDate?: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate();
  }
  return new Date(value as string | number | Date);
}

function formatDate(date: unknown): string {
  return toDate(date).toLocaleDateString('en-IN', { weekday: 'short', month: 'short', day: 'numeric' });
}

function formatTime(date: unknown): string {
  return toDate(date).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
}

function formatSlot(hour: number): string {
  const h = Math.floor(hour);
  const m = Math.round((hour % 1) * 60);
  const h12 = h % 12 || 12;
  const ampm = h < 12 ? 'AM' : 'PM';
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}

// The tower's cleaning slot isn't a field on the session itself — approximate
// it as the most common preferredTime across the session's own cars (usually
// every car in a tower shares one slot; the mode covers the rare mix from a
// resident's permanent-time override).
function sessionSlotLabel(session: LiveSession): string | null {
  const counts = new Map<number, number>();
  for (const car of session.cars ?? []) {
    if (car.status === 'skipped' || typeof car.preferredTime !== 'number') continue;
    counts.set(car.preferredTime, (counts.get(car.preferredTime) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  const [mode] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return formatSlot(mode);
}

// Whether/how a session actually started — the cron promotes sessions
// automatically at the tower's configured time; startedBySystem is only ever
// set by that cron, so its absence on an inprogress/done session means a
// human clicked "Emergency start" instead.
function startLog(session: LiveSession, slotLabel: string | null): { label: string; color: string } {
  if (session.status === 'scheduled') {
    return { label: slotLabel ? `Starts automatically · ~${slotLabel}` : 'Starts automatically', color: 'var(--pc-fg-3)' };
  }
  if (session.status === 'missed') {
    const reason = MISSED_REASONS.find(r => r.value === session.missedReason)?.label
      ?? (session.missedReason === 'cars_left' ? 'Some cars not cleaned' : 'Not started');
    return { label: `Missed · ${reason}`, color: 'var(--pc-danger)' };
  }
  if (!session.startedAt) {
    return { label: 'Started · time unknown', color: 'var(--pc-fg-3)' };
  }
  return session.startedBySystem
    ? { label: `Auto-started · ${formatTime(session.startedAt)}`, color: 'var(--pc-sage)' }
    : { label: `Manually started · ${formatTime(session.startedAt)}`, color: 'var(--pc-warning)' };
}

type LiveWorker  = Worker  & { id: string };
type LiveSociety = Society & { id: string };

// Shared between List view and Calendar view (day drill-down) so the row
// markup and its wired-up actions (Start/Reassign/Mark Missed/Delete) only
// exist in one place.
function SessionRow({
  session, isLast, onStart, onReassign, onMarkMissed, onDelete,
}: {
  session: LiveSession;
  isLast: boolean;
  onStart: (id: string) => void;
  onReassign: (session: LiveSession) => void;
  onMarkMissed: (session: LiveSession) => void;
  onDelete: (id: string) => void;
}) {
  const slotLabel = sessionSlotLabel(session);
  const log = startLog(session, slotLabel);

  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 16,
        padding: 16,
        borderBottom: isLast ? 'none' : '1px solid var(--pc-line)',
      }}
    >
      {/* Date & Status */}
      <div style={{ flex: '1 1 200px', minWidth: 200 }}>
        <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, fontWeight: 600, color: 'var(--pc-fg)', margin: '0 0 4px' }}>
          {formatDate(session.scheduledDate)}
        </p>
        <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-2)', margin: '0 0 8px' }}>
          {session.societyName} · {session.tower}
          {session.sessionType === 'deep-clean' && (
            <span style={{
              marginLeft: 8, fontFamily: 'var(--pc-mono)', fontSize: 9, letterSpacing: '0.05em',
              color: 'var(--pc-info)', background: 'color-mix(in srgb, var(--pc-info) 15%, transparent)',
              padding: '2px 8px', borderRadius: 999, textTransform: 'uppercase',
            }}>
              Deep clean
            </span>
          )}
        </p>
        <StatusPill status={sessionStatusLabel(session.status)} />
      </div>

      {/* Progress */}
      <div style={{ textAlign: 'center', minWidth: 100 }}>
        <p style={{ fontFamily: 'var(--pc-serif)', fontSize: 18, color: 'var(--pc-fg)', margin: '0 0 4px', fontWeight: 600 }}>
          {session.completedCars}/{session.totalCars}
        </p>
        <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 11, color: 'var(--pc-fg-3)', margin: 0 }}>
          CARS DONE
        </p>
      </div>

      {/* Who's assigned, and at what time */}
      <div style={{ flex: '1 1 180px', minWidth: 160 }}>
        <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 9.5, color: 'var(--pc-fg-4)', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 4px' }}>
          Assigned
        </p>
        <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: session.workerNames?.length ? 'var(--pc-fg)' : 'var(--pc-danger)', margin: 0, fontWeight: session.workerNames?.length ? 400 : 600 }}>
          {session.workerNames?.length ? session.workerNames.join(', ') : 'Unassigned'}
          {slotLabel && <span style={{ color: 'var(--pc-fg-3)' }}> · {slotLabel}</span>}
        </p>
      </div>

      {/* Start log — automatic vs. manual, and when */}
      <div style={{ flex: '1 1 180px', minWidth: 180 }}>
        <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 9.5, color: 'var(--pc-fg-4)', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 4px' }}>
          Start log
        </p>
        <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: log.color, margin: 0, fontWeight: 600 }}>
          {log.label}
        </p>
      </div>

      {/* Actions */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {session.status === 'scheduled' && (
          <button
            type="button"
            onClick={() => onStart(session.id)}
            title="Sessions start automatically at the configured time — use only to start early in an emergency"
            style={{
              padding: '8px 14px',
              borderRadius: 6,
              background: 'transparent',
              border: '1px solid var(--pc-warning)',
              fontFamily: 'var(--pc-sans)',
              fontSize: 12,
              fontWeight: 600,
              color: 'var(--pc-warning)',
              cursor: 'pointer',
            }}
          >
            Emergency start
          </button>
        )}
        {(session.status === 'scheduled' || session.status === 'inprogress') && (
          <>
            <button
              type="button"
              onClick={() => onReassign(session)}
              style={{
                padding: '8px 14px',
                borderRadius: 6,
                background: 'transparent',
                border: '1px solid var(--pc-line)',
                fontFamily: 'var(--pc-sans)',
                fontSize: 12,
                color: 'var(--pc-fg-2)',
                cursor: 'pointer',
              }}
            >
              Reassign
            </button>
            <button
              type="button"
              onClick={() => onMarkMissed(session)}
              style={{
                padding: '8px 14px',
                borderRadius: 6,
                background: 'transparent',
                border: '1px solid var(--pc-warning)',
                fontFamily: 'var(--pc-sans)',
                fontSize: 12,
                color: 'var(--pc-warning)',
                cursor: 'pointer',
              }}
            >
              Mark Missed
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => onDelete(session.id)}
          style={{
            padding: '8px 14px',
            borderRadius: 6,
            background: 'transparent',
            border: '1px solid var(--pc-danger)',
            fontFamily: 'var(--pc-sans)',
            fontSize: 12,
            color: 'var(--pc-danger)',
            cursor: 'pointer',
          }}
        >
          Delete
        </button>
      </div>
    </div>
  );
}

export default function CleaningSchedulePage() {
  const [sessions,     setSessions]     = useState<LiveSession[]>([]);
  const [workers,      setWorkers]      = useState<LiveWorker[]>([]);
  const [societies,    setSocieties]    = useState<LiveSociety[]>([]);
  const [loading,      setLoading]      = useState(true);
  const [filterStatus, setFilterStatus] = useState<CleaningSessionStatus | 'all'>('all');
  const [viewMode,     setViewMode]     = useState<'list' | 'calendar'>('list');
  const [visibleMonth, setVisibleMonth] = useState(() => new Date());
  const [selectedDate, setSelectedDate] = useState(() => new Date());
  const [creating,     setCreating]     = useState(false);
  const [form,         setForm]         = useState<CreateSessionForm>(BLANK_FORM);
  const [saving,       setSaving]       = useState(false);
  const [createError,  setCreateError]  = useState('');
  const [reassigning,  setReassigning]  = useState<LiveSession | null>(null);
  const [reassignIds,  setReassignIds]  = useState<string[]>([]);
  const [markingMissed, setMarkingMissed] = useState<LiveSession | null>(null);
  const [missedReason, setMissedReason] = useState<'holiday' | 'worker_unavailable' | 'other'>('worker_unavailable');
  const [missedNotes,  setMissedNotes]  = useState('');
  const [missedBusy,   setMissedBusy]   = useState(false);
  const [dialogError,  setDialogError]  = useState(''); // reassign / mark missed
  const [notice,       setNotice]       = useState('');

  useEffect(() => {
    return onSnapshot(
      query(collection(db, 'cleaningSessions'), orderBy('scheduledDate', 'desc')),
      snap => {
        setSessions(snap.docs.map(d => ({ id: d.id, ...d.data() } as LiveSession)));
        setLoading(false);
      },
      err => {
        console.warn('[CleaningSchedule]', err.message);
        setLoading(false);
      }
    );
  }, []);

  useEffect(() => {
    return onSnapshot(
      collection(db, 'workers'),
      snap => setWorkers(snap.docs.map(d => ({ id: d.id, ...d.data() } as LiveWorker))),
      err => console.warn('[CleaningSchedule] workers:', err.message),
    );
  }, []);

  useEffect(() => {
    return onSnapshot(
      collection(db, 'societies'),
      snap => setSocieties(snap.docs.map(d => ({ id: d.id, ...d.data() } as LiveSociety))),
      err => console.warn('[CleaningSchedule] societies:', err.message),
    );
  }, []);

  // Shares its car-list logic (skip/reschedule/permanentTime handling) with
  // the generate-sessions cron via @pc/firebase's buildSessionCars, so a
  // session created by hand from this page carries the same real cars[] /
  // totalCars the Live Cleaning board and worker dashboard depend on —
  // previously this always wrote an empty array, so neither ever showed anything.
  async function buildCarsForSession(societyId: string, tower: string, scheduledDate: Date, sessionType: 'wash' | 'deep-clean') {
    const customersSnap = await getDocs(query(
      collection(db, 'customerSocietyRecords'),
      where('societyId', '==', societyId),
      where('tower', '==', tower),
      where('status', '==', 'active'),
    ));

    return buildSessionCars(customersSnap.docs.map(d => d.data() as SocietyCarSourceCustomer), scheduledDate, sessionType);
  }

  async function handleCreateSession() {
    if (!form.societyId.trim() || !form.tower.trim() || form.workerIds.length === 0 || saving) return;
    setSaving(true);
    setCreateError('');

    try {
      const scheduledDate = new Date(form.scheduledDate);
      // The session doc ID is deterministic (society_tower_date) — the same
      // scheme the generate-sessions cron uses, so a raw space in the tower
      // name is slugged to keep the ID URL-safe.
      const towerSlug = form.tower.trim().replace(/\s+/g, '-');
      const sessionId = form.sessionType === 'deep-clean'
        ? `${form.societyId}_${towerSlug}_${form.scheduledDate}_deep`
        : `${form.societyId}_${towerSlug}_${form.scheduledDate}`;
      const altId = form.sessionType === 'deep-clean'
        ? `${form.societyId}_${towerSlug}_${form.scheduledDate}`
        : `${form.societyId}_${towerSlug}_${form.scheduledDate}_deep`;

      // A session for this tower+date may already exist — either pre-staged
      // by the cron, or from an earlier click of this same button. Without
      // this check, setDoc() below would silently overwrite it wholesale:
      // cars, completedCars, and worker assignments all reset, wiping out
      // any progress already recorded. The cron's own creation path guards
      // against exactly this with an equivalent existence check.
      const [existing, altExisting] = await Promise.all([
        getDoc(doc(db, 'cleaningSessions', sessionId)),
        getDoc(doc(db, 'cleaningSessions', altId)),
      ]);
      if (existing.exists() || altExisting.exists()) {
        setCreateError('A session for this tower and date already exists. Edit or reassign it instead of creating a new one.');
        setSaving(false);
        return;
      }

      const selectedWorkers = workers.filter(w => form.workerIds.includes(w.id));
      const workerNames = selectedWorkers.map(w => w.name);
      const cars = await buildCarsForSession(form.societyId.trim(), form.tower.trim(), scheduledDate, form.sessionType);
      if (form.sessionType === 'deep-clean' && cars.length === 0) {
        setCreateError('No customers opted in for deep cleaning on this date.');
        setSaving(false);
        return;
      }
      // start-sessions only promotes sessions whose startAt has passed, so a
      // hand-made session without one would never start on its own.
      const configSnap = await getDocs(query(
        collection(db, 'societyBillingConfig'),
        where('societyId', '==', form.societyId.trim()),
        where('tower', '==', form.tower.trim()),
        limit(1),
      ));
      const startAt = computeSessionStartAt(scheduledDate, resolveTowerStartMinutes(configSnap.docs[0]?.data()));
      const skippedCars = cars.reduce((sum, car) => sum + Object.values(car.services ?? {}).filter(task => task.status === 'skipped').length, 0);
      const totalTasks = cars.reduce((sum, car) => sum + Object.values(car.services ?? {}).filter(task => task.status !== 'skipped').length, 0);

      await setDoc(doc(db, 'cleaningSessions', sessionId), {
        societyId: form.societyId.trim(),
        societyName: form.societyName.trim(),
        tower: form.tower.trim(),
        scheduledDate,
        startAt,
        sessionType: form.sessionType,
        status: 'scheduled',
        cars,
        // Denominator for the "done/total" progress ring is the actual work —
        // skipped cars are shown to the worker but can never be marked done.
        totalCars: totalTasks,
        completedCars: 0,
        skippedCars,
        workerIds: form.workerIds,
        workerNames,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      setCreating(false);
      setForm(BLANK_FORM);
      // The session exists either way; only the workers' alert can be lost here.
      adminPost('/api/admin/assign-workers', { sessionId, workerIds: form.workerIds, isNew: true })
        .catch(err => setNotice(`Session created, but the workers were not alerted: ${err instanceof Error ? err.message : 'unknown error'}`));
    } catch (err: unknown) {
      console.error('[CleaningSchedule] create failed:', err instanceof Error ? err.message : err);
      setCreateError('Failed to create session. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteSession(id: string) {
    try {
      await deleteDoc(doc(db, 'cleaningSessions', id));
    } catch (err: unknown) {
      console.error('[CleaningSchedule] delete failed:', err instanceof Error ? err.message : err);
    }
  }

  async function handleStartSession(id: string) {
    // Manual start is an emergency override only — the start-sessions cron
    // promotes every session at its tower's configured time without help.
    if (!window.confirm('Sessions start automatically at the configured time. Start this one early anyway?')) return;
    try {
      await setDoc(
        doc(db, 'cleaningSessions', id),
        {
          status: 'inprogress' as CleaningSessionStatus,
          startedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    } catch (err: unknown) {
      console.error('[CleaningSchedule] start failed:', err instanceof Error ? err.message : err);
    }
  }

  function openReassign(session: LiveSession) {
    setDialogError('');
    setReassigning(session);
    setReassignIds(session.workerIds ?? []);
  }

  async function handleReassignWorkers() {
    if (!reassigning || reassignIds.length === 0 || saving) return;
    setSaving(true);
    try {
      await adminPost('/api/admin/assign-workers', { sessionId: reassigning.id, workerIds: reassignIds });
      setReassigning(null);
    } catch (err: unknown) {
      setDialogError(err instanceof Error ? err.message : 'Could not reassign. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  function openMarkMissed(session: LiveSession) {
    setDialogError('');
    setMarkingMissed(session);
    setMissedReason('worker_unavailable');
    setMissedNotes('');
  }

  async function handleMarkMissed() {
    if (!markingMissed || missedBusy) return;
    setMissedBusy(true);
    setDialogError('');
    try {
      const res = await adminPost<{ sent: number; failed: number; noPhone: number; smsError?: boolean }>('/api/admin/mark-missed', {
        sessionId: markingMissed.id, reason: missedReason, notes: missedNotes.trim(),
      });
      setNotice(missedSummary(markingMissed, res));
      setMarkingMissed(null);
    } catch (err: unknown) {
      setDialogError(err instanceof Error ? err.message : 'Could not mark missed. Please try again.');
    } finally {
      setMissedBusy(false);
    }
  }

  // filtered/sessionsByDate share one memo — filtered on its own with deps
  // [sessions, filterStatus] would still recompute sessionsByDate every
  // render, since a freshly-filtered array is a new reference each time and
  // useMemo compares by reference, not content.
  const { filtered, sessionsByDate } = useMemo(() => {
    const filtered = sessions.filter(s => filterStatus === 'all' || s.status === filterStatus);
    const map = new Map<string, LiveSession[]>();
    for (const s of filtered) {
      const key = toDate(s.scheduledDate).toDateString();
      const list = map.get(key) ?? [];
      list.push(s);
      map.set(key, list);
    }
    return { filtered, sessionsByDate: map };
  }, [sessions, filterStatus]);
  const selectedDateSessions = sessionsByDate.get(selectedDate.toDateString()) ?? [];

  const STATUS_DOT: Record<CleaningSessionStatus, string> = {
    scheduled:  'var(--pc-info)',
    inprogress: 'var(--pc-warning)',
    done:       'var(--pc-sage)',
    missed:     'var(--pc-danger)',
  };

  const stats = {
    scheduled: sessions.filter(s => s.status === 'scheduled').length,
    inProgress: sessions.filter(s => s.status === 'inprogress').length,
    done: sessions.filter(s => s.status === 'done').length,
  };

  return (
    <div className="admin-page-root">
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <Eyebrow style={{ display: 'block', marginBottom: 4 }}>OPERATIONS</Eyebrow>
          <h1 className="admin-page-title">Session Monitor</h1>
          <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', margin: '4px 0 0' }}>
            Sessions start automatically at each tower’s configured time. Use this page for exceptions, reassignment, and corrections.
          </p>
        </div>
        <button
          type="button"
          onClick={() => { setCreating(true); setCreateError(''); }}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 20px',
            borderRadius: 999,
            background: 'var(--pc-warm)',
            border: 'none',
            fontFamily: 'var(--pc-sans)',
            fontSize: 13,
            fontWeight: 600,
            color: 'var(--pc-ink)',
            cursor: 'pointer',
          }}
        >
          <Icon name="plus" size={14} color="var(--pc-ink)" />
          Create Exception Session
        </button>
      </div>

      {notice && (
        <div role="status" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 14px', borderRadius: 8, background: 'var(--pc-card)', border: '1px solid var(--pc-line)' }}>
          <span style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)' }}>{notice}</span>
          <button type="button" onClick={() => setNotice('')} aria-label="Dismiss" style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4 }}>
            <Icon name="x" size={14} color="var(--pc-fg-3)" />
          </button>
        </div>
      )}

      {/* KPIs */}
      <div className="kpi-grid-3">
        <Card style={{ padding: 16, display: 'flex', alignItems: 'center', gap: 14 }}>
          <div
            style={{
              width: 40,
              height: 40,
              borderRadius: 10,
              background: 'var(--pc-card-hi)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Icon name="calendar" size={18} color="var(--pc-info)" />
          </div>
          <div>
            <p style={{ fontFamily: 'var(--pc-serif)', fontSize: 22, color: 'var(--pc-fg)', margin: '0 0 2px' }}>
              {loading ? '—' : stats.scheduled}
            </p>
            <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 11, color: 'var(--pc-fg-3)', margin: 0 }}>
              SCHEDULED / UPCOMING
            </p>
          </div>
        </Card>

        <Card style={{ padding: 16, display: 'flex', alignItems: 'center', gap: 14 }}>
          <div
            style={{
              width: 40,
              height: 40,
              borderRadius: 10,
              background: 'var(--pc-card-hi)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Icon name="activity" size={18} color="var(--pc-warning)" />
          </div>
          <div>
            <p style={{ fontFamily: 'var(--pc-serif)', fontSize: 22, color: 'var(--pc-fg)', margin: '0 0 2px' }}>
              {loading ? '—' : stats.inProgress}
            </p>
            <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 11, color: 'var(--pc-fg-3)', margin: 0 }}>
              CLEANING IN PROGRESS
            </p>
          </div>
        </Card>

        <Card style={{ padding: 16, display: 'flex', alignItems: 'center', gap: 14 }}>
          <div
            style={{
              width: 40,
              height: 40,
              borderRadius: 10,
              background: 'var(--pc-card-hi)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Icon name="check-circle" size={18} color="var(--pc-sage)" />
          </div>
          <div>
            <p style={{ fontFamily: 'var(--pc-serif)', fontSize: 22, color: 'var(--pc-fg)', margin: '0 0 2px' }}>
              {loading ? '—' : stats.done}
            </p>
            <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 11, color: 'var(--pc-fg-3)', margin: 0 }}>
              ALL CARS CLEANED
            </p>
          </div>
        </Card>
      </div>

      {/* Filter + view toggle */}
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ display: 'flex', gap: 6 }}>
          {(['all', 'scheduled', 'inprogress', 'done'] as const).map(status => (
            <button
              key={status}
              type="button"
              onClick={() => setFilterStatus(status)}
              style={{
                padding: '7px 14px',
                borderRadius: 999,
                border: '1px solid',
                borderColor: filterStatus === status ? 'var(--pc-sage)' : 'var(--pc-line)',
                background: filterStatus === status ? 'var(--pc-sage)' : 'transparent',
                color: filterStatus === status ? 'var(--pc-sage-ink)' : 'var(--pc-fg-2)',
                fontFamily: 'var(--pc-sans)',
                fontSize: 13,
                cursor: 'pointer',
                transition: 'background var(--pc-dur-fast) var(--pc-ease), border-color var(--pc-dur-fast) var(--pc-ease), color var(--pc-dur-fast) var(--pc-ease)',
              }}
            >
              {status === 'all' ? 'All' : sessionStatusLabel(status)}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          {(['list', 'calendar'] as const).map(mode => (
            <button
              key={mode}
              type="button"
              onClick={() => setViewMode(mode)}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 6,
                padding: '7px 14px',
                borderRadius: 999,
                border: '1px solid',
                borderColor: viewMode === mode ? 'var(--pc-sage)' : 'var(--pc-line)',
                background: viewMode === mode ? 'var(--pc-sage)' : 'transparent',
                color: viewMode === mode ? 'var(--pc-sage-ink)' : 'var(--pc-fg-2)',
                fontFamily: 'var(--pc-sans)',
                fontSize: 13,
                cursor: 'pointer',
                textTransform: 'capitalize',
              }}
            >
              <Icon name={mode === 'list' ? 'layout-dashboard' : 'calendar'} size={13} color="currentColor" />
              {mode}
            </button>
          ))}
        </div>
      </div>

      {viewMode === 'calendar' && (
        <>
          <CalendarMonth
            month={visibleMonth}
            onMonthChange={setVisibleMonth}
            selectedDate={selectedDate}
            onSelectDate={setSelectedDate}
            renderBadge={date => {
              const daySessions = sessionsByDate.get(date.toDateString());
              if (!daySessions || daySessions.length === 0) return null;
              const statuses = [...new Set(daySessions.map(s => s.status))];
              return (
                <span style={{ display: 'flex', gap: 2 }}>
                  {statuses.slice(0, 3).map(status => (
                    <span key={status} aria-hidden="true" style={{ width: 5, height: 5, borderRadius: '50%', background: STATUS_DOT[status], display: 'inline-block' }} />
                  ))}
                </span>
              );
            }}
          />
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--pc-line)' }}>
              <Eyebrow>
                {selectedDate.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase()}
                {selectedDateSessions.length > 0 ? ` · ${selectedDateSessions.length} SESSION${selectedDateSessions.length === 1 ? '' : 'S'}` : ''}
              </Eyebrow>
            </div>
            {selectedDateSessions.length === 0 ? (
              <div style={{ padding: 48, textAlign: 'center' }}>
                <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', margin: 0 }}>
                  No sessions on this date.
                </p>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                {selectedDateSessions.map((session, idx) => (
                  <SessionRow
                    key={session.id}
                    session={session}
                    isLast={idx === selectedDateSessions.length - 1}
                    onStart={handleStartSession}
                    onReassign={openReassign}
                    onMarkMissed={openMarkMissed}
                    onDelete={handleDeleteSession}
                  />
                ))}
              </div>
            )}
          </Card>
        </>
      )}

      {/* List */}
      {viewMode === 'list' && (
      <Card style={{ padding: 0, overflow: 'hidden' }}>
        {loading ? (
          <div style={{ padding: 48, textAlign: 'center', fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)' }}>
            Loading…
          </div>
        ) : filtered.length === 0 ? (
          <div style={{ padding: 48, textAlign: 'center' }}>
            <p style={{ fontFamily: 'var(--pc-serif)', fontSize: 18, color: 'var(--pc-fg)', margin: '0 0 8px' }}>
              No sessions scheduled
            </p>
            <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', margin: '0 0 20px' }}>
              Create a new cleaning session to get started.
            </p>
            <button
              type="button"
              onClick={() => { setCreating(true); setCreateError(''); }}
              style={{
                padding: '10px 24px',
                borderRadius: 999,
                background: 'var(--pc-warm)',
                border: 'none',
                fontFamily: 'var(--pc-sans)',
                fontSize: 13,
                fontWeight: 600,
                color: 'var(--pc-ink)',
                cursor: 'pointer',
              }}
            >
              Create Session
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {filtered.map((session, idx) => (
              <SessionRow
                key={session.id}
                session={session}
                isLast={idx === filtered.length - 1}
                onStart={handleStartSession}
                onReassign={openReassign}
                onMarkMissed={openMarkMissed}
                onDelete={handleDeleteSession}
              />
            ))}
          </div>
        )}
      </Card>
      )}

      {/* Create Modal */}
      {creating && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 200,
            background: 'var(--pc-ink-scrim)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={() => { setCreating(false); setCreateError(''); }}
        >
          <div
            style={{
              background: 'var(--pc-card)',
              borderRadius: 16,
              border: '1px solid var(--pc-line)',
              padding: 'clamp(16px,5vw,28px)',
              width: '100%',
              maxWidth: 480,
              maxHeight: '90vh',
              overflowY: 'auto',
            }}
            onClick={e => e.stopPropagation()}
          >
            <h2
              style={{
                fontFamily: 'var(--pc-serif)',
                fontSize: 22,
                fontWeight: 400,
                color: 'var(--pc-fg)',
                margin: '0 0 20px',
              }}
            >
              Create Cleaning Session
            </h2>

            <form style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Society dropdown — auto-fills ID and name */}
              <div>
                <p style={monoLabel}>Society</p>
                {societies.length === 0 ? (
                  <input
                    type="text"
                    value={form.societyName}
                    onChange={e => setForm({ ...form, societyName: e.target.value, societyId: e.target.value })}
                    placeholder="Society name (no societies in DB yet)"
                    style={inputStyle}
                  />
                ) : (
                  <select
                    value={form.societyId}
                    onChange={e => {
                      const selected = societies.find(s => s.id === e.target.value);
                      setForm(f => ({
                        ...f,
                        societyId: selected?.id ?? '',
                        societyName: selected?.name ?? '',
                        tower: '',
                      }));
                    }}
                    style={inputStyle}
                  >
                    <option value="">Select a society…</option>
                    {societies.map(s => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                )}
              </div>

              {/* Tower dropdown — populated from selected society */}
              <div>
                <p style={monoLabel}>Tower</p>
                {(() => {
                  const selectedSociety = societies.find(s => s.id === form.societyId);
                  const towers = selectedSociety?.towers ?? [];
                  if (towers.length === 0) {
                    return (
                      <input
                        type="text"
                        value={form.tower}
                        onChange={e => setForm({ ...form, tower: e.target.value })}
                        placeholder="e.g., Tower A, Tower B"
                        style={inputStyle}
                      />
                    );
                  }
                  return (
                    <select
                      value={form.tower}
                      onChange={e => setForm({ ...form, tower: e.target.value })}
                      style={inputStyle}
                    >
                      <option value="">Select a tower…</option>
                      {towers.map(t => (
                        <option key={t} value={t}>{t}</option>
                      ))}
                    </select>
                  );
                })()}
              </div>

              <div>
                <p style={monoLabel}>Scheduled Date</p>
                <input
                  type="date"
                  value={form.scheduledDate}
                  onChange={e => setForm({ ...form, scheduledDate: e.target.value })}
                  style={inputStyle}
                />
              </div>

              <div>
                <p style={monoLabel}>Session Type</p>
                <select
                  value={form.sessionType}
                  onChange={e => setForm(f => ({ ...f, sessionType: e.target.value as CreateSessionForm['sessionType'] }))}
                  style={inputStyle}
                >
                  <option value="wash">Regular wash</option>
                  <option value="deep-clean">Weekly deep cleaning</option>
                </select>
              </div>

              <div>
                <p style={monoLabel}>Assign Workers</p>
                <div style={{ background: 'var(--pc-card-hi)', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {workers.length === 0 ? (
                    <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 12, color: 'var(--pc-fg-3)', margin: 0 }}>
                      No workers found. Add workers first.
                    </p>
                  ) : workers.map(w => {
                    const checked = form.workerIds.includes(w.id);
                    return (
                      <label
                        key={w.id}
                        style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', padding: '6px 8px', borderRadius: 6, background: checked ? 'color-mix(in srgb, var(--pc-sage) 10%, transparent)' : 'transparent', border: `1px solid ${checked ? 'var(--pc-sage-hi)' : 'transparent'}`, transition: 'background 0.15s' }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => setForm(f => ({
                            ...f,
                            workerIds: checked
                              ? f.workerIds.filter(id => id !== w.id)
                              : [...f.workerIds, w.id],
                          }))}
                          style={{ accentColor: 'var(--pc-sage)', width: 15, height: 15, flexShrink: 0 }}
                        />
                        <span style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)', flex: 1 }}>{w.name}</span>
                        <span style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, color: 'var(--pc-fg-4)' }}>
                          {w.isOnline ? '● Online' : '○ Offline'}
                        </span>
                      </label>
                    );
                  })}
                  <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, color: 'var(--pc-fg-4)', margin: '4px 0 0' }}>
                    {form.workerIds.length} worker{form.workerIds.length !== 1 ? 's' : ''} selected
                  </p>
                </div>
              </div>

              {createError && (
                <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 12.5, color: 'var(--pc-danger)', margin: 0 }}>
                  {createError}
                </p>
              )}

              <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
                <button
                  type="button"
                  onClick={handleCreateSession}
                  disabled={saving || !form.societyId || !form.tower || form.workerIds.length === 0}
                  style={{
                    flex: 1,
                    padding: '11px 0',
                    borderRadius: 999,
                    background: 'var(--pc-warm)',
                    border: 'none',
                    fontFamily: 'var(--pc-sans)',
                    fontSize: 13,
                    fontWeight: 600,
                    color: 'var(--pc-ink)',
                    cursor: saving ? 'not-allowed' : 'pointer',
                    opacity: saving ? 0.6 : 1,
                  }}
                >
                  {saving ? 'Creating…' : 'Create Session'}
                </button>
                <button
                  type="button"
                  onClick={() => { setCreating(false); setCreateError(''); }}
                  style={{
                    padding: '11px 20px',
                    borderRadius: 999,
                    background: 'transparent',
                    border: '1px solid currentColor',
                    fontFamily: 'var(--pc-sans)',
                    fontSize: 13,
                    color: 'var(--pc-fg-3)',
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reassign Workers Modal */}
      {reassigning && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'var(--pc-ink-scrim)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => setReassigning(null)}
        >
          <div
            style={{ background: 'var(--pc-card)', borderRadius: 16, border: '1px solid var(--pc-line)', padding: 'clamp(16px,5vw,28px)', width: '100%', maxWidth: 420, maxHeight: '90vh', overflowY: 'auto' }}
            onClick={e => e.stopPropagation()}
          >
            <h2 style={{ fontFamily: 'var(--pc-serif)', fontSize: 22, fontWeight: 400, color: 'var(--pc-fg)', margin: '0 0 8px' }}>
              Reassign Workers
            </h2>
            <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', margin: '0 0 20px' }}>
              {reassigning.societyName} · {reassigning.tower} · {formatDate(reassigning.scheduledDate)}
            </p>

            <div style={{ background: 'var(--pc-card-hi)', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 20 }}>
              {workers.length === 0 ? (
                <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 12, color: 'var(--pc-fg-3)', margin: 0 }}>No workers found.</p>
              ) : workers.map(w => {
                const checked = reassignIds.includes(w.id);
                return (
                  <label
                    key={w.id}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', padding: '6px 8px', borderRadius: 6, background: checked ? 'color-mix(in srgb, var(--pc-sage) 10%, transparent)' : 'transparent', border: `1px solid ${checked ? 'var(--pc-sage-hi)' : 'transparent'}` }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => setReassignIds(ids => checked ? ids.filter(id => id !== w.id) : [...ids, w.id])}
                      style={{ accentColor: 'var(--pc-sage)', width: 15, height: 15, flexShrink: 0 }}
                    />
                    <span style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)', flex: 1 }}>{w.name}</span>
                    <span style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, color: 'var(--pc-fg-4)' }}>
                      {w.isOnline ? '● Online' : '○ Offline'}
                    </span>
                  </label>
                );
              })}
            </div>

            {dialogError && (
              <p role="alert" style={{ fontFamily: 'var(--pc-sans)', fontSize: 12.5, color: 'var(--pc-danger)', margin: '0 0 12px' }}>
                {dialogError}
              </p>
            )}

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                onClick={handleReassignWorkers}
                disabled={saving || reassignIds.length === 0}
                style={{
                  flex: 1, padding: '11px 0', borderRadius: 999,
                  background: 'var(--pc-warm)', border: 'none',
                  fontFamily: 'var(--pc-sans)', fontSize: 13, fontWeight: 600,
                  color: 'var(--pc-ink)', cursor: saving ? 'not-allowed' : 'pointer',
                  opacity: saving ? 0.6 : 1,
                }}
              >
                {saving ? 'Saving…' : 'Save'}
              </button>
              <button
                type="button"
                onClick={() => setReassigning(null)}
                style={{ padding: '11px 20px', borderRadius: 999, background: 'transparent', border: '1px solid currentColor', fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', cursor: 'pointer' }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mark Missed Modal */}
      {markingMissed && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'var(--pc-ink-scrim)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => setMarkingMissed(null)}
        >
          <div
            style={{ background: 'var(--pc-card)', borderRadius: 16, border: '1px solid var(--pc-line)', padding: 'clamp(16px,5vw,28px)', width: '100%', maxWidth: 420, maxHeight: '90vh', overflowY: 'auto' }}
            onClick={e => e.stopPropagation()}
          >
            <h2 style={{ fontFamily: 'var(--pc-serif)', fontSize: 22, fontWeight: 400, color: 'var(--pc-fg)', margin: '0 0 8px' }}>
              Mark Cleaning Missed
            </h2>
            <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', margin: '0 0 20px' }}>
              {markingMissed.societyName} · {markingMissed.tower} · {formatDate(markingMissed.scheduledDate)}. Residents whose cars were not cleaned get an SMS with the reason below.
            </p>

            <p style={monoLabel}>Reason</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
              {MISSED_REASONS.map(r => (
                <label
                  key={r.value}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', padding: '8px 10px', borderRadius: 6, background: missedReason === r.value ? 'color-mix(in srgb, var(--pc-warning) 10%, transparent)' : 'var(--pc-card-hi)', border: `1px solid ${missedReason === r.value ? 'var(--pc-warning)' : 'transparent'}` }}
                >
                  <input type="radio" name="missedReason" checked={missedReason === r.value} onChange={() => setMissedReason(r.value)} style={{ accentColor: 'var(--pc-warning)' }} />
                  <span style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)' }}>{r.label}</span>
                </label>
              ))}
            </div>

            <p style={monoLabel}>Notes (optional)</p>
            <textarea
              value={missedNotes}
              onChange={e => setMissedNotes(e.target.value)}
              placeholder="e.g., Diwali holiday, worker called in sick"
              style={{ ...inputStyle, minHeight: 70, resize: 'vertical', marginBottom: 20 } as React.CSSProperties}
            />

            {dialogError && (
              <p role="alert" style={{ fontFamily: 'var(--pc-sans)', fontSize: 12.5, color: 'var(--pc-danger)', margin: '0 0 12px' }}>
                {dialogError}
              </p>
            )}

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                onClick={handleMarkMissed}
                disabled={missedBusy}
                style={{
                  flex: 1, padding: '11px 0', borderRadius: 999,
                  background: 'var(--pc-danger)', border: 'none',
                  fontFamily: 'var(--pc-sans)', fontSize: 13, fontWeight: 600,
                  color: '#fff', cursor: missedBusy ? 'not-allowed' : 'pointer',
                  opacity: missedBusy ? 0.6 : 1,
                }}
              >
                {missedBusy ? 'Marking…' : 'Mark Missed & Notify'}
              </button>
              <button
                type="button"
                onClick={() => setMarkingMissed(null)}
                style={{ padding: '11px 20px', borderRadius: 999, background: 'transparent', border: '1px solid currentColor', fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', cursor: 'pointer' }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
