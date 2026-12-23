import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { sessionHasOpenWork } from '@pc/firebase/src/worker';
import { startOfIstDay } from '@pc/firebase/src/sessionTime';
import { adminFirestore } from '@/lib/firebase/admin';
import { requireAdmin } from '@/lib/admin-server-auth';
import { notifyWorker } from '@/lib/notify-worker';
import { toErrMsg } from '@/lib/api-error';

/**
 * Sets the crew of one cleaning session and tells the workers who were added.
 * `isNew` is for a session that was just created with this crew: everyone on
 * it is told, although nothing changes on the document.
 */
export async function POST(req: NextRequest) {
  try {
    await requireAdmin(req.headers.get('authorization'), ['operations']);
    const { sessionId, workerIds, isNew } = await req.json() as { sessionId?: unknown; workerIds?: unknown; isNew?: unknown };
    if (typeof sessionId !== 'string' || !sessionId || sessionId.includes('/')
      || !Array.isArray(workerIds) || workerIds.length === 0 || workerIds.length > 30
      || workerIds.some(id => typeof id !== 'string' || !id || id.includes('/'))) {
      return NextResponse.json({ error: 'Choose at least one worker.' }, { status: 400 });
    }
    const ids = [...new Set(workerIds as string[])];

    const db = adminFirestore();
    const ref = db.collection('cleaningSessions').doc(sessionId);
    const { session, added } = await db.runTransaction(async tx => {
      const [snap, ...workers] = await tx.getAll(ref, ...ids.map(id => db.collection('workers').doc(id)));
      if (!snap.exists) throw new Error('NOT_FOUND');
      if (workers.some(w => !w.exists)) throw new Error('WORKER_GONE');
      const data = snap.data()!;
      const before = (data.workerIds as string[] | undefined) ?? [];
      tx.update(ref, {
        workerIds: ids,
        workerNames: workers.map(w => (w.data()?.name as string | undefined) ?? 'Worker'),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { session: data, added: isNew === true ? ids : ids.filter(id => !before.includes(id)) };
    });

    // Correcting the crew of a finished day is bookkeeping, not work to announce.
    const date = session.scheduledDate?.toDate?.() as Date | undefined;
    let pushed = 0;
    if (date && sessionHasOpenWork(session)) {
      const isToday = startOfIstDay(date).getTime() === startOfIstDay(new Date()).getTime();
      const day = isToday ? 'today' : date.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
      const cars = (session.totalCars as number | undefined) ?? 0;
      const results = await Promise.all(added.map(id => notifyWorker(id, {
        type: 'job_assigned',
        title: 'New work · नया काम',
        body: `${session.societyName ?? ''} · ${session.tower ?? ''}, ${day}. ${cars} car${cars === 1 ? '' : 's'}.`,
        sessionId,
      })));
      pushed = results.filter(Boolean).length;
    }
    return NextResponse.json({ ok: true, added: added.length, pushed });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'UNAUTHORIZED') return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 });
    if (msg === 'FORBIDDEN') return NextResponse.json({ error: 'You do not have permission to assign workers.' }, { status: 403 });
    if (msg === 'NOT_FOUND') return NextResponse.json({ error: 'This session no longer exists.' }, { status: 404 });
    if (msg === 'WORKER_GONE') return NextResponse.json({ error: 'One of these workers has been removed. Choose again.' }, { status: 409 });
    console.error('[assign-workers]', err);
    return NextResponse.json({ error: toErrMsg(err) }, { status: 500 });
  }
}
