import { toErrMsg } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { adminAuth, adminFirestore } from '@/lib/firebase/admin';
import { isAdminOrCustomerAccount, requireAdmin } from '@/lib/admin-server-auth';
import { writeAdminAudit } from '@/lib/admin-audit';
import { claimUsername, UsernameError } from '@/lib/username';
import { MIN_PASSWORD_LENGTH, staffEmailFor } from '@/lib/staff-email';

export async function POST(req: NextRequest) {
  try {
    const { name, phone, idToken, password, username } = await req.json();

    if (!name?.trim() || !phone || !idToken) {
      return NextResponse.json({ error: 'name, phone, and idToken are required.' }, { status: 400 });
    }

    const digits = phone.replace(/\D/g, '');
    // Indian mobiles start 6–9. Without this check Firebase Auth's own
    // rejection surfaced to the admin as a bare "TOO_SHORT".
    if (!/^[6-9]\d{9}$/.test(digits)) {
      return NextResponse.json({ error: 'Phone must be a 10-digit Indian mobile number starting with 6, 7, 8 or 9.' }, { status: 400 });
    }

    if (password !== undefined && (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH)) {
      return NextResponse.json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` }, { status: 400 });
    }

    const admin = await requireAdmin(`Bearer ${idToken}`, ['operations']);

    const formattedPhone = `+91${digits}`;

    // Checked before anything is created, so a taken name leaves nothing behind.
    const wantsUsername = typeof username === 'string' && username.trim() !== '';
    if (wantsUsername) {
      const holder = await adminAuth().getUserByPhoneNumber(formattedPhone).then(u => u.uid, () => null);
      await claimUsername(holder, username, { checkOnly: true });
    }

    // Find or create Firebase Auth user for this phone
    let uid: string;
    let sharedAccount = false;
    try {
      const existing = await adminAuth().getUserByPhoneNumber(formattedPhone);
      uid = existing.uid;
      sharedAccount = await isAdminOrCustomerAccount(uid);
    } catch (e: unknown) {
      if ((e as { code?: string })?.code === 'auth/user-not-found') {
        const created = await adminAuth().createUser({ phoneNumber: formattedPhone });
        uid = created.uid;
      } else {
        throw e;
      }
    }

    // This number already signs in an admin or a customer — or was mistyped.
    if (sharedAccount && admin.role !== 'owner') {
      return NextResponse.json({ error: 'This number already belongs to an admin or customer account. Check the number, or ask the owner to add this worker.' }, { status: 403 });
    }

    // Workers sign in with phone number + password; Firebase password accounts
    // need an email, so a phone-only account gets a placeholder staff address.
    // Someone who already has an account keeps their own password: even an
    // owner has to reset that deliberately, from "Set password".
    // Removing a worker disables their sign-in; adding them back restores it.
    if ((await adminAuth().getUser(uid)).disabled) await adminAuth().updateUser(uid, { disabled: false });

    const passwordKept = sharedAccount && typeof password === 'string';
    if (typeof password === 'string' && !sharedAccount) {
      const user = await adminAuth().getUser(uid);
      await adminAuth().updateUser(uid, { email: user.email ?? staffEmailFor(uid), password });
      await adminAuth().revokeRefreshTokens(uid);
    }

    const db = adminFirestore();
    const workerRef = db.collection('workers').doc(uid);
    const snap = await workerRef.get();

    const customerRef = db.collection('customers').doc(uid);

    if (snap.exists) {
      // Worker already exists — update name/phone only
      await workerRef.update({ name: name.trim(), phone: formattedPhone });
      // Ensure the customer doc has role: 'worker' (may have been missing)
      await customerRef.set({ role: 'worker', name: name.trim(), phone: formattedPhone }, { merge: true });
      await writeAdminAudit({ adminId: admin.uid, action: 'worker.updated', entityType: 'worker', entityId: uid, summary: `Updated worker ${name.trim()}`, before: snap.data(), after: { name: name.trim(), phone: formattedPhone } });
      if (wantsUsername) await claimUsername(uid, username);
      return NextResponse.json({ uid, updated: true, passwordKept });
    }

    // Create the workers document
    await workerRef.set({
      id:                   uid,
      name:                 name.trim(),
      phone:                formattedPhone,
      isOnline:             false,
      totalJobs:            0,
      carsCompletedToday:   0,
      createdAt:            FieldValue.serverTimestamp(),
    });

    // Write customers/{uid} with role:'worker' so the mobile app routes to the
    // worker tab group when this phone number signs in.
    await customerRef.set({
      name:      name.trim(),
      phone:     formattedPhone,
      role:      'worker',
      vehicles:  [],
      createdAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    await writeAdminAudit({ adminId: admin.uid, action: 'worker.created', entityType: 'worker', entityId: uid, summary: `Created worker ${name.trim()}`, after: { name: name.trim(), phone: formattedPhone } });

    if (wantsUsername) await claimUsername(uid, username);

    return NextResponse.json({ uid, created: true, passwordKept });
  } catch (err: unknown) {
    if (err instanceof UsernameError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof Error && (err.message === 'UNAUTHORIZED' || err.message === 'FORBIDDEN')) {
      return NextResponse.json({ error: err.message === 'UNAUTHORIZED' ? 'Unauthorized.' : 'Forbidden.' }, { status: err.message === 'UNAUTHORIZED' ? 401 : 403 });
    }
    console.error('[create-worker]', err);
    return NextResponse.json({ error: toErrMsg(err) }, { status: 500 });
  }
}
