import type { CleaningSessionCar } from '@pc/firebase';
import { adminPost } from './webApi';
import { toDate, type LiveSession } from './sessions';

export type Service = 'wash' | 'deep-clean';
export type TaskState = 'done' | 'in_progress' | 'pending' | 'unavailable';

/** One row per scheduled service (wash / deep clean) on a session car — the same split the worker app uses. */
export interface AdminTask {
  key: string;
  sessionId: string;
  carIndex: number;
  service: Service;
  state: TaskState;
  /** Some task on this car is already done; the server then refuses "not available". */
  anyTaskDone: boolean;
  car: CleaningSessionCar;
  scheduledDate: Date;
  societyId: string;
  societyName: string;
  tower: string;
}

export function expandTasks(sess: LiveSession): AdminTask[] {
  const rows: AdminTask[] = [];
  const scheduledDate = toDate(sess.scheduledDate);
  (sess.cars ?? []).forEach((car, idx) => {
    // Cars without `services` predate per-service tracking: the row status is the single task.
    const services = car.services ?? (sess.sessionType === 'deep-clean'
      ? { deepClean: { status: car.status ?? 'pending' } }
      : { wash: { status: car.status ?? 'pending' } });
    const anyTaskDone = car.status === 'done' || [services.wash, services.deepClean].some(t => t?.status === 'done');
    (['wash', 'deep-clean'] as const).forEach(service => {
      const task = service === 'wash' ? services.wash : services.deepClean;
      if (!task || task.status === 'skipped') return; // customer opted out of this date
      const state: TaskState = task.status === 'done' ? 'done'
        : car.unavailable ? 'unavailable'
          : task.status === 'in_progress' ? 'in_progress' : 'pending';
      rows.push({
        key: `${sess.id}-${idx}-${service}`,
        sessionId: sess.id, carIndex: idx, service, state, anyTaskDone, car, scheduledDate,
        societyId: sess.societyId, societyName: sess.societyName, tower: sess.tower ?? '',
      });
    });
  });
  return rows;
}

/** Letters and digits only: "A-604", "a604" and "A 604" all match. */
export const norm = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Comma-separated terms widen the search ("b1, b2"), matching the web board. */
export function taskMatches(t: AdminTask, query: string): boolean {
  const terms = query.split(',').map(norm).filter(Boolean);
  if (terms.length === 0) return true;
  const hay = [t.car.carPlate, t.car.customerName, t.car.customerPhone, t.car.unitNumber, t.car.parkingNumber,
    t.car.parkingLevel, t.car.carMake, t.car.carModel, t.tower, t.societyName].map(norm);
  return terms.some(term => hay.some(h => h.includes(term)));
}

/** Calls the session API as an admin (the route accepts admins as well as assigned workers). */
export function carAction<T = Record<string, unknown>>(t: AdminTask, body: Record<string, unknown>) {
  return adminPost<T>(`/api/session/${encodeURIComponent(t.sessionId)}`, {
    customerId: t.car.customerId, carPlate: t.car.carPlate, service: t.service, ...body,
  });
}
