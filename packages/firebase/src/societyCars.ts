// Turns customerSocietyRecords docs into the cars[] entries a cleaningSessions
// doc stores for one scheduled date. Previously this logic was hand-duplicated
// between the generate-sessions cron and the admin's manual session-create
// tool, which let their skip/reschedule/permanentTime handling silently drift
// apart — kept here as the single source of truth so both (and the
// customer-unavailability resync) stay in sync.

interface FirestoreTimestampLike {
  toDate: () => Date;
}

function toDateSafe(v: unknown): Date {
  const val = v as FirestoreTimestampLike | Date | string | number | undefined;
  if (val && typeof (val as FirestoreTimestampLike).toDate === 'function') {
    return (val as FirestoreTimestampLike).toDate();
  }
  return new Date(val as string | number | Date);
}

// The offset is repeated from sessionTime.ts on purpose: scripts/seed-test-data.mjs
// loads this file directly in Node, which can't resolve an extensionless import.
const IST_MS = 5.5 * 60 * 60 * 1000;

/**
 * The India calendar date an instant falls on. Phones store a picked date as
 * midnight IST (18:30 UTC the day before) while the cron stores midnight UTC,
 * so comparing days in the server's own timezone put skips on the wrong day.
 */
export function istDateParts(d: Date): { year: number; month: number; day: number; weekday: number } {
  const ist = new Date(d.getTime() + IST_MS);
  return { year: ist.getUTCFullYear(), month: ist.getUTCMonth(), day: ist.getUTCDate(), weekday: ist.getUTCDay() };
}

export function isSameIstDay(a: Date, b: Date): boolean {
  const x = istDateParts(a);
  const y = istDateParts(b);
  return x.year === y.year && x.month === y.month && x.day === y.day;
}

import type { ParkingLevel, VehicleCategory } from './types';

export interface SocietyCarSourceCustomer {
  customerId: string;
  customerName?: string;
  customerPhone?: string;
  unitNumber?: string;
  parkingNumber?: string;
  parkingLevel?: ParkingLevel;
  cars?: Array<{ plate?: string; make?: string; model?: string; category?: VehicleCategory }>;
  preferredCleaningDays?: number[];
  preferredCleaningTime?: number;
  skipDates?: unknown[];
  rescheduledSlots?: Array<{ date: unknown; toTime: number }>;
  permanentTime?: number;
  deepCleanEnabled?: boolean;
  deepCleanDay?: number;
  deepCleanFrequency?: 'weekly' | 'daily' | 'one-time';
  deepCleanOneTimeScheduledDate?: unknown;
}

export interface SessionCarDraft {
  customerId: string;
  customerName: string;
  customerPhone: string;
  unitNumber: string;
  parkingNumber: string;
  parkingLevel: string;
  carPlate: string;
  carMake: string;
  carModel: string;
  vehicleCategory: VehicleCategory;
  preferredTime: number;
  status: 'pending' | 'skipped';
  services?: {
    wash?: { status: 'pending' | 'skipped' };
    deepClean?: { status: 'pending' | 'skipped' };
  };
}

/**
 * Turns one active customerSocietyRecords doc into its cleaningSessions car
 * entries for a given date — one per vehicle in cars[] (a resident with both
 * a car and a two-wheeler gets two separate checklist rows, since they're two
 * separate physical tasks) — or [] if the customer's preferred days exclude
 * that date entirely.
 */
export function buildSessionCarsForCustomer(
  customer: SocietyCarSourceCustomer,
  scheduledDate: Date,
  sessionType: 'wash' | 'deep-clean' = 'wash',
): SessionCarDraft[] {
  const preferredDays = customer.preferredCleaningDays;
  if (preferredDays?.length && !preferredDays.includes(istDateParts(scheduledDate).weekday)) return [];
  const vehicles = customer.cars?.length ? customer.cars : [{}];

  const isSkipped = (customer.skipDates ?? []).some(d => isSameIstDay(toDateSafe(d), scheduledDate));
  const rescheduled = (customer.rescheduledSlots ?? []).find(s => isSameIstDay(toDateSafe(s.date), scheduledDate));
  const preferredTime = rescheduled
    ? rescheduled.toTime
    : (customer.permanentTime || customer.preferredCleaningTime || 9);

  return vehicles.map(v => ({
    customerId:      customer.customerId,
    customerName:    customer.customerName || '',
    customerPhone:   customer.customerPhone || '',
    unitNumber:      customer.unitNumber || '',
    parkingNumber:   customer.parkingNumber || '',
    parkingLevel:    customer.parkingLevel || '',
    carPlate:        v.plate || '',
    carMake:         v.make  || '',
    carModel:        v.model || '',
    vehicleCategory: v.category ?? 'car',
    ...(isSkipped
      ? { preferredTime: customer.preferredCleaningTime || 9, status: 'skipped' as const }
      : { preferredTime, status: 'pending' as const }),
  }));
}

export function buildSessionCars(
  customers: SocietyCarSourceCustomer[],
  scheduledDate: Date,
  sessionType: 'wash' | 'deep-clean' = 'wash',
): SessionCarDraft[] {
  return customers
    .filter(c => sessionType !== 'deep-clean' || c.deepCleanEnabled === true)
    .flatMap(c => buildSessionCarsForCustomer(
      sessionType === 'deep-clean' ? { ...c, preferredCleaningDays: undefined } : c,
      scheduledDate,
      sessionType,
    ).map(car => ({
      ...car,
      services: sessionType === 'deep-clean'
        ? { deepClean: { status: car.status === 'skipped' ? 'skipped' as const : 'pending' as const } }
        : { wash: { status: car.status === 'skipped' ? 'skipped' as const : 'pending' as const } },
    })));
}

/**
 * Deterministic cleaningSessions doc ID — same scheme the generate-sessions
 * cron and the admin's manual session-create tool both rely on, so a resync
 * can look a session up by ID instead of querying for it.
 */
export function sessionIdFor(societyId: string, tower: string, scheduledDate: Date, suffix?: string): string {
  const towerSlug = String(tower).trim().replace(/\s+/g, '-');
  const dateStr   = scheduledDate.toISOString().split('T')[0];
  return `${societyId}_${towerSlug}_${dateStr}${suffix ? `_${suffix}` : ''}`;
}
