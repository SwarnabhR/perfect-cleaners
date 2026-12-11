import { toErrMsg } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { adminAuth, adminFirestore } from '@/lib/firebase/admin';
import { requireAdmin } from '@/lib/admin-server-auth';
import { writeAdminAudit } from '@/lib/admin-audit';

// The mobile app has one way in for everyone: phone number + OTP. An admin's
// role is admins/{uid}, so their phone must sign in to the SAME Firebase user
// as their dashboard login — this attaches the phone to that user (keeping
// uid, role and audit history) rather than letting OTP create a second,
// role-less account.
//
// If the number already has its own Firebase user (typically because the admin
// tried the app before linking), that user is removed only when it is an empty
// leftover: no admin or worker role, no completed customer profile, no society
// enrolment and no bookings. Anything else is refused, never merged.
export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin(req.headers.get('authorization'), ['operations', 'billing', 'support', 'analyst']);
    const { phone } = await req.json() as { phone?: string };
    const digits = String(phone ?? '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
    if (!/^[6-9]\d{9}$/.test(digits)) {
      return NextResponse.json({ error: 'Enter a 10-digit Indian mobile number starting with 6, 7, 8 or 9.' }, { status: 400 });
    }
    const e164 = `+91${digits}`;
    const auth = adminAuth();
    const db = adminFirestore();

    const me = await auth.getUser(admin.uid);
    if (me.phoneNumber === e164) return NextResponse.json({ ok: true, phone: e164, unchanged: true });

    let other: Awaited<ReturnType<typeof auth.getUser>> | null = null;
    try {
      other = await auth.getUserByPhoneNumber(e164);
    } catch (e) {
      if ((e as { code?: string })?.code !== 'auth/user-not-found') throw e;
    }

    if (other && other.uid !== admin.uid) {
      const [adminDoc, workerDoc, customerDoc, records, bookings] = await Promise.all([
        db.collection('admins').doc(other.uid).get(),
        db.collection('workers').doc(other.uid).get(),
        db.collection('customers').doc(other.uid).get(),
        db.collection('customerSocietyRecords').where('customerId', '==', other.uid).limit(1).get(),
        db.collection('bookings').where('customerId', '==', other.uid).limit(1).get(),
      ]);
      const inUse = adminDoc.exists || workerDoc.exists || customerDoc.data()?.onboardingComplete === true
        || !records.empty || !bookings.empty;
      if (inUse) {
        return NextResponse.json({
          error: 'This number already belongs to another account (a worker, admin or customer). Use a different number, or remove that account first.',
        }, { status: 409 });
      }
      // Empty leftover from an OTP sign-in before linking: safe to drop.
      if (customerDoc.exists) await customerDoc.ref.delete();
      await auth.deleteUser(other.uid);
    }

    await auth.updateUser(admin.uid, { phoneNumber: e164 });
    await db.collection('admins').doc(admin.uid).set({ phone: e164 }, { merge: true });
    await writeAdminAudit({
      adminId: admin.uid, action: 'admin.phone_linked', entityType: 'admin', entityId: admin.uid,
      summary: `Linked ${e164} for app sign-in`,
      before: { phone: me.phoneNumber ?? null, removedLeftoverUid: other && other.uid !== admin.uid ? other.uid : null },
      after: { phone: e164 },
    });
    return NextResponse.json({ ok: true, phone: e164 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not link phone.';
    const status = message === 'UNAUTHORIZED' ? 401 : message === 'FORBIDDEN' ? 403 : 500;
    return NextResponse.json({ error: status === 500 ? toErrMsg(error, 'Could not link phone.') : message }, { status });
  }
}
