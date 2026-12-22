import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { adminFirestore } from '@/lib/firebase/admin';
import { requireAdmin } from '@/lib/admin-server-auth';
import { writeAdminAudit } from '@/lib/admin-audit';
import { readOpId } from '@/lib/op-id';

export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin(req.headers.get('authorization'), ['billing']);
    const { kind, recordId, customerId, amount, customerName } = await req.json() as { kind?: 'society' | 'balance'; recordId?: string; customerId?: string; amount?: number; customerName?: string };
    if (!kind || !customerId || !Number.isFinite(amount) || amount! <= 0 || (kind === 'society' && !recordId)) return NextResponse.json({ error: 'Invalid payment details.' }, { status: 400 });
    const paymentAmount = amount as number;
    const db = adminFirestore();
    // The app resends a payment when it never heard back. Logging it under the
    // request's own id means the second copy is recognised, not collected twice.
    const opId = readOpId(req);
    const payment = opId ? db.collection('paymentLogs').doc(opId) : db.collection('paymentLogs').doc();
    await db.runTransaction(async tx => {
      const stats = db.doc('stats/income');
      await tx.get(stats); // read first so the transaction locks the stats doc
      if ((await tx.get(payment)).exists) throw new Error('ALREADY_SETTLED');
      if (kind === 'society') {
        const dueRef = db.collection('customerSocietyRecords').doc(recordId!);
        const due = await tx.get(dueRef);
        if (!due.exists || due.data()?.paymentStatus === 'paid') throw new Error('ALREADY_SETTLED');
        const pendingBillsQuery = db.collection('billingRecords')
          .where('customerRecordId', '==', recordId).where('status', '==', 'pending');
        const pendingBills = await tx.get(pendingBillsQuery);

        // A payment taken offline can land after the next bill was added, so
        // settle only what was collected and leave the rest due.
        const owed = due.data()?.paymentStatus === 'pending_payment'
          ? Number(due.data()?.pendingAmount ?? paymentAmount) : paymentAmount;
        const remaining = Math.max(0, owed - paymentAmount);
        tx.update(dueRef, {
          paymentStatus: remaining > 0 ? 'pending_payment' : 'paid',
          pendingAmount: remaining,
          updatedAt: FieldValue.serverTimestamp(),
        });
        // Oldest first; everything closes once nothing is owed.
        const billedAt = (b: FirebaseFirestore.QueryDocumentSnapshot) => b.data().billedAt?.toMillis?.() ?? 0;
        let left = paymentAmount;
        for (const bill of [...pendingBills.docs].sort((a, b) => billedAt(a) - billedAt(b))) {
          left -= Number(bill.data().amount ?? 0);
          if (remaining > 0 && left < 0) break;
          tx.update(bill.ref, { status: 'paid', paidAt: FieldValue.serverTimestamp(), recordedBy: admin.uid });
        }
      } else {
        const customerRef = db.collection('customers').doc(customerId);
        const customer = await tx.get(customerRef);
        if (!customer.exists || (customer.data()?.outstandingBalance ?? 0) <= 0) throw new Error('ALREADY_SETTLED');
        tx.update(customerRef, { outstandingBalance: 0, updatedAt: FieldValue.serverTimestamp() });
      }
      tx.set(payment, { customerId, customerName: customerName ?? '', amount: paymentAmount, type: 'manual_dues', paidAt: FieldValue.serverTimestamp(), recordedBy: admin.uid });
      tx.set(stats, { totalIncome: FieldValue.increment(paymentAmount), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    });
    await writeAdminAudit({ adminId: admin.uid, action: 'payment.recorded', entityType: kind === 'society' ? 'customerSocietyRecord' : 'customer', entityId: recordId ?? customerId, summary: `Recorded ₹${paymentAmount} manual payment`, after: { customerId, amount: paymentAmount, kind } });
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Payment could not be recorded.';
    const status = message === 'UNAUTHORIZED' ? 401 : message === 'FORBIDDEN' ? 403 : message === 'ALREADY_SETTLED' ? 409 : 500;
    const text = status === 403 ? 'Your admin role cannot record payments. Ask the owner or a billing admin.'
      : status === 500 ? 'Payment could not be recorded.' : message;
    return NextResponse.json({ error: text }, { status });
  }
}
