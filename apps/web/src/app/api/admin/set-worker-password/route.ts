import { NextRequest, NextResponse } from 'next/server';
import { adminAuth, adminFirestore } from '@/lib/firebase/admin';
import { isAdminOrCustomerAccount, requireAdmin } from '@/lib/admin-server-auth';
import { writeAdminAudit } from '@/lib/admin-audit';
import { MIN_PASSWORD_LENGTH, staffEmailFor } from '@/lib/staff-email';
import { toErrMsg } from '@/lib/api-error';

// Sets (or resets) the password a worker signs in with. Workers are created
// from a phone number and have no email, so the first time this runs the
// account gets a placeholder staff email; after that the worker signs in with
// phone number + password via /api/auth/password-login.
export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin(req.headers.get('authorization'), ['operations']);
    const { uid, password } = await req.json() as { uid?: unknown; password?: unknown };
    if (typeof uid !== 'string' || !uid) {
      return NextResponse.json({ error: 'uid is required.' }, { status: 400 });
    }
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      return NextResponse.json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` }, { status: 400 });
    }

    // Only workers: this must never become a way to reset an admin's or a
    // customer's password.
    const worker = await adminFirestore().collection('workers').doc(uid).get();
    if (!worker.exists) {
      return NextResponse.json({ error: 'Worker not found.' }, { status: 404 });
    }
    // One person can be a worker and also an admin or a resident.
    if (admin.role !== 'owner' && admin.uid !== uid && await isAdminOrCustomerAccount(uid)) {
      return NextResponse.json({ error: 'This worker also has an admin or customer account, so only the owner can set their password.' }, { status: 403 });
    }

    const user = await adminAuth().getUser(uid);
    const email = user.email ?? staffEmailFor(uid);
    await adminAuth().updateUser(uid, { email, password });
    // Sessions signed in with the old password stop refreshing.
    await adminAuth().revokeRefreshTokens(uid);

    await writeAdminAudit({
      adminId: admin.uid, action: 'worker.password_set', entityType: 'worker', entityId: uid,
      summary: `Set sign-in password for ${String(worker.data()?.name ?? uid)}`,
      after: { emailAssigned: !user.email },
    });
    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    if (err instanceof Error && (err.message === 'UNAUTHORIZED' || err.message === 'FORBIDDEN')) {
      return NextResponse.json({ error: err.message === 'UNAUTHORIZED' ? 'Unauthorized.' : 'Forbidden.' }, { status: err.message === 'UNAUTHORIZED' ? 401 : 403 });
    }
    console.error('[set-worker-password]', err);
    return NextResponse.json({ error: toErrMsg(err) }, { status: 500 });
  }
}
