import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { adminAuth, adminFirestore } from '@/lib/firebase/admin';
import { isAdminOrCustomerAccount, requireAdmin } from '@/lib/admin-server-auth';
import { writeAdminAudit } from '@/lib/admin-audit';
import { indianMobileDigits } from '@/lib/staff-email';
import { toErrMsg } from '@/lib/api-error';

// Worker changes that must reach the sign-in account and the rosters, not just
// the workers/{uid} document:
//   update  { uid, name, phone }  the phone is what they sign in with
//   remove  { uid }               ends their access and takes them off rosters
//   sign-in-status                which workers have no password or Gmail yet

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
const isNotFound = (e: unknown) => (e as { code?: string })?.code === 'auth/user-not-found';

type Admin = Awaited<ReturnType<typeof requireAdmin>>;

async function findUser(lookup: Promise<import('firebase-admin/auth').UserRecord>) {
  try { return await lookup; } catch (e) { if (isNotFound(e)) return null; throw e; }
}

async function updateWorker(admin: Admin, uid: string, nameInput: unknown, phoneInput: unknown) {
  const name = typeof nameInput === 'string' ? nameInput.trim() : '';
  if (!name || name.length > 80) return fail('Enter the worker\'s name.', 400);
  const digits = typeof phoneInput === 'string' ? indianMobileDigits(phoneInput) : null;
  if (!digits) return fail('Phone must be a 10-digit Indian mobile number starting with 6, 7, 8 or 9.', 400);
  const phone = `+91${digits}`;

  const auth = adminAuth();
  const db = adminFirestore();
  const workerRef = db.collection('workers').doc(uid);
  const customerRef = db.collection('customers').doc(uid);
  const adminRef = db.collection('admins').doc(uid);
  const [worker, customer, adminDoc, user] = await Promise.all([
    workerRef.get(), customerRef.get(), adminRef.get(), findUser(auth.getUser(uid)),
  ]);
  if (!worker.exists) return fail('Worker not found.', 404);

  // Older worker records may have no sign-in account; they only have a contact number.
  const loginChanges = user !== null && user.phoneNumber !== phone;
  if (loginChanges) {
    if (admin.role !== 'owner' && await isAdminOrCustomerAccount(uid)) {
      return fail('This worker also has an admin or customer account, so only the owner can change their number.', 403);
    }
    const holder = await findUser(auth.getUserByPhoneNumber(phone));
    if (holder && holder.uid !== uid) {
      // A removed worker's number (a shared SIM, say) can go to someone else.
      const stillWorker = (await db.collection('workers').doc(holder.uid).get()).exists;
      if (!holder.disabled || stillWorker || await isAdminOrCustomerAccount(holder.uid)) {
        return fail('This number already signs in to another account. Use a different number.', 409);
      }
      await auth.updateUser(holder.uid, { phoneNumber: null });
    }
    await auth.updateUser(uid, { phoneNumber: phone });
  }

  const batch = db.batch();
  batch.update(workerRef, { name, phone });
  if (customer.data()?.role === 'worker') batch.update(customerRef, { name, phone });
  else if (customer.exists && loginChanges) batch.update(customerRef, { phone });
  if (adminDoc.exists && loginChanges) batch.update(adminRef, { phone });
  try {
    await batch.commit();
  } catch (e) {
    // The login and the record must not end up with different numbers.
    if (loginChanges) await auth.updateUser(uid, { phoneNumber: user.phoneNumber ?? null });
    throw e;
  }

  const before = worker.data()!;
  await writeAdminAudit({
    adminId: admin.uid, action: 'worker.updated', entityType: 'worker', entityId: uid,
    summary: `Updated worker ${name}`,
    before: { name: before.name ?? null, phone: before.phone ?? null }, after: { name, phone, loginChanged: loginChanges },
  });
  return NextResponse.json({ ok: true, loginChanged: loginChanges });
}

async function removeWorker(admin: Admin, uid: string) {
  const auth = adminAuth();
  const db = adminFirestore();
  const workerRef = db.collection('workers').doc(uid);
  const [worker, adminDoc, shared, user] = await Promise.all([
    workerRef.get(), db.collection('admins').doc(uid).get(), isAdminOrCustomerAccount(uid), findUser(auth.getUser(uid)),
  ]);
  if (!worker.exists) return fail('Worker not found.', 404);

  // Access goes first and the worker record last, so a failure part-way leaves
  // them listed and "Remove" can simply be tapped again. Disabled rather than
  // deleted: their past work stays theirs, and adding them back restores it.
  // Someone who is also an admin or a resident keeps that account.
  if (user && !shared) {
    await auth.updateUser(uid, { disabled: true });
    await auth.revokeRefreshTokens(uid);
  }

  const [societies, sessions, usernames] = await Promise.all([
    db.collection('societies').get(),
    db.collection('cleaningSessions').where('workerIds', 'array-contains', uid).get(),
    db.collection('usernames').where('uid', '==', uid).get(),
  ]);

  const writer = db.bulkWriter();
  const writes: Promise<unknown>[] = [];

  for (const society of societies.docs) {
    const data = society.data();
    const roster = (data.towerWorkerAssignments ?? {}) as Record<string, string[]>;
    const onRoster = Object.values(roster).some(ids => ids.includes(uid));
    const listed = ((data.assignedWorkerIds as string[] | undefined) ?? []).includes(uid);
    if (!onRoster && !listed) continue;
    writes.push(writer.update(society.ref, {
      ...(onRoster ? { towerWorkerAssignments: Object.fromEntries(Object.entries(roster).map(([tower, ids]) => [tower, ids.filter(id => id !== uid)])) } : {}),
      ...(listed ? { assignedWorkerIds: FieldValue.arrayRemove(uid) } : {}),
    }));
  }

  // Finished sessions keep their crew: that is the record of who worked.
  let unassigned = 0;
  for (const session of sessions.docs) {
    const data = session.data();
    if (data.status !== 'scheduled' && data.status !== 'inprogress') continue;
    const ids = (data.workerIds as string[]) ?? [];
    const names = (data.workerNames as string[] | undefined) ?? [];
    if (ids.every(id => id === uid)) unassigned++;
    writes.push(writer.update(session.ref, {
      workerIds: ids.filter(id => id !== uid),
      workerNames: names.filter((_, i) => ids[i] !== uid),
      updatedAt: FieldValue.serverTimestamp(),
    }));
  }

  if (!adminDoc.exists) usernames.docs.forEach(d => writes.push(writer.delete(d.ref)));

  await Promise.all([Promise.all(writes), writer.close()]);
  await workerRef.delete();

  const before = worker.data()!;
  await writeAdminAudit({
    adminId: admin.uid, action: 'worker.removed', entityType: 'worker', entityId: uid,
    summary: `Removed worker ${String(before.name ?? uid)}`,
    before: { name: before.name ?? null, phone: before.phone ?? null, username: before.username ?? null },
    after: { signInDisabled: Boolean(user && !shared), sessionsLeftUnassigned: unassigned },
  });
  return NextResponse.json({ ok: true, unassigned });
}

/** Workers from the OTP days have no password, so they can't sign in until one is set. */
async function signInStatus() {
  const refs = await adminFirestore().collection('workers').listDocuments();
  const workers: Record<string, { password: boolean; google: boolean }> = {};
  for (let i = 0; i < refs.length; i += 100) {
    const { users } = await adminAuth().getUsers(refs.slice(i, i + 100).map(r => ({ uid: r.id })));
    for (const u of users) {
      const has = (id: string) => u.providerData.some(p => p.providerId === id);
      workers[u.uid] = { password: has('password'), google: has('google.com') };
    }
  }
  return NextResponse.json({ workers });
}

export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin(req.headers.get('authorization'), ['operations']);
    const { action, uid, name, phone } = await req.json() as Record<string, unknown>;
    if (action === 'sign-in-status') return await signInStatus();
    if (typeof uid !== 'string' || !uid || uid.includes('/')) return fail('uid is required.', 400);
    if (action === 'update') return await updateWorker(admin, uid, name, phone);
    if (action === 'remove') return await removeWorker(admin, uid);
    return fail('Unknown action.', 400);
  } catch (err: unknown) {
    if (err instanceof Error && err.message === 'UNAUTHORIZED') return fail('Unauthorized.', 401);
    if (err instanceof Error && err.message === 'FORBIDDEN') return fail('Your admin role cannot manage workers.', 403);
    console.error('[admin/worker]', err);
    return fail(toErrMsg(err), 500);
  }
}
