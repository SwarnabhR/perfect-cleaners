import 'server-only';

import { FieldValue } from 'firebase-admin/firestore';
import { NextRequest, NextResponse } from 'next/server';
import { adminFirestore } from './firebase/admin';
import { CRON_TASKS, CRON_TASK_MAX_AGE_MINUTES, type CronTaskName } from './cron-tasks';

export function isAuthorizedCron(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret) && req.headers.get('authorization') === `Bearer ${secret}`;
}

// SMS alerting is disabled for now (OPERATIONS_ALERT_PHONE isn't in use) —
// this only records the incident to Firestore for the admin Notifications
// history / system-health page, without attempting to text anyone.
async function sendOperationsAlert(task: CronTaskName, reason: string, signature: string) {
  const db = adminFirestore();
  const alertRef = db.collection('notifications').doc(`cron_alert_${task}_${signature}`);
  await alertRef.set({
    type: 'cron_alert', recipientName: 'Operations', recipientPhone: '',
    message: `Cron ${task}: ${reason}`,
    status: 'skipped', messageId: null,
    error: 'SMS alerting is currently disabled.',
    sentAt: FieldValue.serverTimestamp(), task, signature,
  });
}

async function recordRun(task: CronTaskName, status: 'success' | 'failed', detail?: string) {
  const db = adminFirestore();
  const ref = db.collection('cronHealth').doc(task);
  const now = new Date();
  await ref.set({
    task, lastRunAt: now, lastRunStatus: status, lastRunDetail: detail ?? null,
    ...(status === 'success' ? { lastSuccessAt: now, lastFailureAt: null, lastFailureDetail: null } : { lastFailureAt: now, lastFailureDetail: detail ?? 'Unknown failure' }),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  if (status === 'failed') {
    await sendOperationsAlert(task, 'failed', String(now.getTime()));
  }
}

/** Records every authorised run. A non-2xx response or a response reporting
 * `errors > 0` is treated as a failed operational run. */
export async function runMonitoredCron(
  req: NextRequest,
  task: CronTaskName,
  handler: () => Promise<NextResponse>,
): Promise<NextResponse> {
  if (!isAuthorizedCron(req)) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });

  try {
    const response = await handler();
    let detail: string | undefined;
    try {
      const body = await response.clone().json() as { error?: string; errors?: number | unknown[] };
      if (body.error) detail = body.error;
      else {
        // Some jobs count their errors, others list them.
        const failures = Array.isArray(body.errors) ? body.errors.length : body.errors ?? 0;
        if (failures > 0) detail = `${failures} item error(s)`;
      }
    } catch { /* non-JSON responses are still monitored by status */ }
    await recordRun(task, response.ok && !detail ? 'success' : 'failed', detail ?? `HTTP ${response.status}`);
    return response;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    await recordRun(task, 'failed', detail);
    return NextResponse.json({ error: 'Cron execution failed.' }, { status: 500 });
  }
}

/** Called by the watchdog schedule. Records one incident per missed-success
 * signature in Firestore for the admin console (SMS alerting is disabled). */
export async function checkCronHealth(): Promise<{ task: CronTaskName; healthy: boolean; reason?: string }[]> {
  const db = adminFirestore();
  const now = Date.now();
  const results: { task: CronTaskName; healthy: boolean; reason?: string }[] = [];

  for (const task of CRON_TASKS) {
    const maxAgeMinutes = CRON_TASK_MAX_AGE_MINUTES[task];
    const ref = db.collection('cronHealth').doc(task);
    const snap = await ref.get();
    const data = snap.data();
    const lastSuccess = data?.lastSuccessAt?.toDate?.() as Date | undefined;
    const age = lastSuccess ? now - lastSuccess.getTime() : Number.POSITIVE_INFINITY;
    const healthy = age <= maxAgeMinutes * 60_000;
    const reason = healthy ? undefined : lastSuccess ? `has not succeeded for over ${maxAgeMinutes} minutes` : 'has never reported a successful run';
    results.push({ task, healthy, reason });

    if (!healthy) {
      const signature = String(lastSuccess?.getTime() ?? 'never');
      if (data?.lastMissedAlertSignature !== signature) {
        await ref.set({ lastMissedAlertSignature: signature, lastMissedAlertAt: new Date(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        await sendOperationsAlert(task, reason!, `missed_${signature}`);
      }
    }
  }
  return results;
}
