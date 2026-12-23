import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { carHasOpenWork, sessionHasOpenWork } from '@pc/firebase/src/worker';
import { startOfIstDay } from '@pc/firebase/src/sessionTime';
import { adminFirestore } from '@/lib/firebase/admin';
import { requireAdmin } from '@/lib/admin-server-auth';
import { sendAndStoreSMS } from '@/lib/notify-sms';
import { toErrMsg } from '@/lib/api-error';

// A full tower is a few hundred residents, texted a handful at a time.
export const maxDuration = 60;
const SMS_BATCH = 10;

const REASONS = ['holiday', 'worker_unavailable', 'other'];
const dayLabel = (d: Date) => d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

/**
 * Closes a session as missed and texts the residents whose cars were left
 * uncleaned — not the ones already cleaned, skipped by the resident, or not
 * in their parking slot.
 */
export async function POST(req: NextRequest) {
  try {
    await requireAdmin(req.headers.get('authorization'), ['operations']);
    const { sessionId, reason, notes } = await req.json() as { sessionId?: unknown; reason?: unknown; notes?: unknown };
    if (typeof sessionId !== 'string' || !sessionId || sessionId.includes('/')
      || typeof reason !== 'string' || !REASONS.includes(reason)
      || (notes !== undefined && (typeof notes !== 'string' || notes.length > 1000))) {
      return NextResponse.json({ error: 'Choose a reason.' }, { status: 400 });
    }

    const db = adminFirestore();
    const ref = db.collection('cleaningSessions').doc(sessionId);
    const session = await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error('NOT_FOUND');
      const data = snap.data()!;
      // Also stops a repeated tap from texting everyone twice.
      if (!sessionHasOpenWork(data)) throw new Error('CLOSED');
      tx.update(ref, {
        status: 'missed',
        missedReason: reason,
        missedNotes: typeof notes === 'string' ? notes.trim() : '',
        autoClosedBySystem: false,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return data;
    });

    // The session is closed from here on; a texting problem must not report that as failed.
    let sent = 0, failed = 0, noPhone = 0;
    try {
      const open = ((session.cars as Record<string, unknown>[] | undefined) ?? []).filter(carHasOpenWork);
      if (open.length > 0) {
        const inTower = (name: string) => db.collection(name)
          .where('societyId', '==', session.societyId).where('tower', '==', session.tower);
        const [records, upcoming] = await Promise.all([
          inTower('customerSocietyRecords').get(),
          // Equality filters only: sorting here would need a composite index.
          inTower('cleaningSessions').where('status', '==', 'scheduled').get(),
        ]);

        const date = session.scheduledDate?.toDate?.() as Date | undefined;
        const after = Math.max(date?.getTime() ?? 0, startOfIstDay(new Date()).getTime() - 1);
        const next = upcoming.docs
          .map(d => d.data().scheduledDate?.toDate?.() as Date | undefined)
          .filter((d): d is Date => Boolean(d && d.getTime() > after))
          .sort((a, b) => a.getTime() - b.getTime())[0];
        const isToday = !date || startOfIstDay(date).getTime() === startOfIstDay(new Date()).getTime();

        const people = new Map<string, { phone: string; name: string; customerId: string }>();
        const unreachable = new Set<string>();
        for (const car of open) {
          const customerId = String(car.customerId ?? '');
          const record = records.docs.find(d => d.data().customerId === customerId)?.data();
          const phone = String(record?.customerPhone || car.customerPhone || '').replace(/\D/g, '').slice(-10);
          if (!/^[6-9]\d{9}$/.test(phone)) { unreachable.add(customerId); continue; }
          // One text per number, however many vehicles the flat has.
          people.set(phone, { phone, name: String(record?.customerName || car.customerName || 'there'), customerId });
        }
        noPhone = unreachable.size;

        const list = [...people.values()];
        for (let i = 0; i < list.length; i += SMS_BATCH) {
          const results = await Promise.all(list.slice(i, i + SMS_BATCH).map(p => sendAndStoreSMS({
            type: 'cleaning_missed',
            recipientPhone: p.phone,
            recipientName: p.name,
            data: {
              customerId: p.customerId,
              societyName: String(session.societyName ?? ''),
              tower: String(session.tower ?? ''),
              reason,
              nextDateLabel: next ? dayLabel(next) : 'your next scheduled day',
              ...(isToday ? {} : { dateLabel: dayLabel(date!) }),
            },
          }).then(r => r.success, () => false)));
          results.forEach(ok => { if (ok) sent++; else failed++; });
        }
      }
    } catch (err) {
      console.error('[mark-missed] texting residents failed:', err);
      return NextResponse.json({ ok: true, sent, failed, noPhone, smsError: true });
    }
    return NextResponse.json({ ok: true, sent, failed, noPhone });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'UNAUTHORIZED') return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 });
    if (msg === 'FORBIDDEN') return NextResponse.json({ error: 'You do not have permission to change sessions.' }, { status: 403 });
    if (msg === 'NOT_FOUND') return NextResponse.json({ error: 'This session no longer exists.' }, { status: 404 });
    if (msg === 'CLOSED') return NextResponse.json({ error: 'This session is already finished or marked missed.' }, { status: 409 });
    console.error('[mark-missed]', err);
    return NextResponse.json({ error: toErrMsg(err) }, { status: 500 });
  }
}
