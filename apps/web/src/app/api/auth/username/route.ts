import { NextRequest, NextResponse } from 'next/server';
import { adminAuth, adminFirestore } from '@/lib/firebase/admin';
import { isAdminOrCustomerAccount, requireAdmin } from '@/lib/admin-server-auth';
import { writeAdminAudit } from '@/lib/admin-audit';
import { claimUsername, UsernameError } from '@/lib/username';
import { toErrMsg } from '@/lib/api-error';

// Sets a staff username. Staff set their own; an admin passes `uid` to set a
// worker's. The password is not touched.
export async function POST(req: NextRequest) {
  try {
    const authorization = req.headers.get('authorization');
    if (!authorization) throw new Error('UNAUTHORIZED');
    const caller = await adminAuth().verifyIdToken(authorization.replace(/^Bearer\s+/i, ''))
      .catch(() => { throw new Error('UNAUTHORIZED'); });
    const { username, uid } = await req.json() as { username?: unknown; uid?: unknown };
    const target = typeof uid === 'string' && uid ? uid : caller.uid;

    if (target !== caller.uid) {
      const admin = await requireAdmin(authorization, ['operations']);
      if (!(await adminFirestore().collection('workers').doc(target).get()).exists) {
        return NextResponse.json({ error: 'Worker not found.' }, { status: 404 });
      }
      if (admin.role !== 'owner' && await isAdminOrCustomerAccount(target)) {
        return NextResponse.json({ error: 'This worker also has an admin or customer account, so only the owner can change their username.' }, { status: 403 });
      }
    }

    const name = await claimUsername(target, username);
    await writeAdminAudit({
      adminId: caller.uid, action: 'username.set', entityType: 'staff', entityId: target,
      summary: `Set username ${name}`, after: { username: name },
    });
    return NextResponse.json({ ok: true, username: name });
  } catch (err: unknown) {
    if (err instanceof UsernameError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof Error && (err.message === 'UNAUTHORIZED' || err.message === 'FORBIDDEN')) {
      return NextResponse.json({ error: err.message === 'UNAUTHORIZED' ? 'Unauthorized.' : 'Forbidden.' }, { status: err.message === 'UNAUTHORIZED' ? 401 : 403 });
    }
    console.error('[username]', err);
    return NextResponse.json({ error: toErrMsg(err) }, { status: 500 });
  }
}
