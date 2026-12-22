import { toErrMsg } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { adminFirestore } from '@/lib/firebase/admin';
import { runMonitoredCron } from '@/lib/cron-monitor';
import { startOfIstDay } from '@pc/firebase/src/sessionTime';

export const maxDuration = 60;

type Task = { status?: string };

/** The statuses of every task on a car; cars from before per-service tracking have just one. */
function taskStatuses(car: Record<string, unknown>): string[] {
  const services = car.services as Record<string, Task> | undefined;
  return (services ? Object.values(services).map(t => t.status) : [car.status]).map(s => String(s ?? 'pending'));
}

// Runs nightly at 00:30 IST (19:00 UTC) via cron-jobs.org.
// Settles every session from an earlier day that is still open: 'done' when
// nothing was left to clean, otherwise 'missed'.
//
// Uncleaned cars stay pending and stay in totalCars. They used to be flipped to
// 'skipped' and dropped from the total, so 40 of 50 read as "40 / 40 done", the
// cars vanished from the worker's list, and a clean tapped offline that synced
// the next morning was refused.
export async function GET(req: NextRequest) {
  return runMonitoredCron(req, 'cleanup-sessions', async () => {
  const auth = req.headers.get('authorization');
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }

  try {
    const db = adminFirestore();
    const today = startOfIstDay(new Date());

    // No compound index needed: the date is filtered in memory, and settled
    // sessions drop out of this query, so it stays small.
    const snap = await db
      .collection('cleaningSessions')
      .where('status', 'in', ['scheduled', 'inprogress'])
      .get();

    const stale = snap.docs.filter(d => {
      const scheduled = d.data().scheduledDate?.toDate?.() as Date | undefined;
      return scheduled && scheduled < today;
    });

    let closed = 0;
    let missed = 0;
    let errors = 0;

    for (const d of stale) {
      try {
        // A transaction per session, so a clean landing right now isn't overwritten.
        await db.runTransaction(async t => {
          const fresh = (await t.get(d.ref)).data();
          if (!fresh || (fresh.status !== 'scheduled' && fresh.status !== 'inprogress')) return;

          const cars = (fresh.cars as Record<string, unknown>[] | undefined) ?? [];
          let done = 0;
          let left = 0;
          let skipped = 0;
          for (const car of cars) {
            for (const status of taskStatuses(car)) {
              if (status === 'done') done++;
              else if (status === 'skipped') skipped++;
              else if (!car.unavailable) left++; // "car not here" was never cleanable
            }
          }

          t.update(d.ref, {
            totalCars:     done + left,
            completedCars: done,
            skippedCars:   skipped,
            ...(left > 0
              ? {
                status:       'missed',
                missedAt:     FieldValue.serverTimestamp(),
                missedReason: fresh.status === 'scheduled' ? 'session_expired' : 'cars_left',
              }
              : { status: 'done', completedAt: FieldValue.serverTimestamp() }),
            // updatedAt is left alone: the worker app reads it as "someone
            // touched this today" and would relist the day's absent cars.
            autoClosedBySystem: true,
          });
          closed++;
          if (left > 0) missed++;
        });
      } catch (err: unknown) {
        console.error(`[cleanup-sessions] ${d.id}:`, err instanceof Error ? err.message : err);
        errors++;
      }
    }

    console.log(`[cleanup-sessions] settled ${closed} sessions, ${missed} with cars left, ${errors} errors`);
    return NextResponse.json({ ok: errors === 0, closed, missed, errors }, { status: errors > 0 ? 500 : 200 });
  } catch (err: unknown) {
    console.error('[cleanup-sessions]', err);
    return NextResponse.json({ error: toErrMsg(err) }, { status: 500 });
  }
  });
}
