import 'server-only';
import { adminAuth, adminFirestore } from './firebase/admin';

export type AdminCapability = 'owner' | 'operations' | 'billing' | 'support' | 'analyst';

export async function requireAdmin(token: string | null, allowed: AdminCapability[]) {
  if (!token) throw new Error('UNAUTHORIZED');
  // An expired or revoked token is a 401, not a server error: the app keeps a
  // queued action on 401 and retries it once the person has signed in again.
  const decoded = await adminAuth().verifyIdToken(token.replace(/^Bearer\s+/i, ''))
    .catch(() => { throw new Error('UNAUTHORIZED'); });
  const snap = await adminFirestore().collection('admins').doc(decoded.uid).get();
  if (!snap.exists) throw new Error('FORBIDDEN');
  const role = (snap.data()?.role as AdminCapability | undefined) ?? 'owner';
  if (role !== 'owner' && !allowed.includes(role)) throw new Error('FORBIDDEN');
  return { uid: decoded.uid, role };
}

/**
 * Whether this sign-in account belongs to an admin or a customer, rather than
 * being a plain worker account. Worker management must not be a way to take one
 * over: turning it into a worker, or setting its password, is owner-only.
 */
export async function isAdminOrCustomerAccount(uid: string): Promise<boolean> {
  const db = adminFirestore();
  const [admin, customer, enrolments] = await Promise.all([
    db.collection('admins').doc(uid).get(),
    db.collection('customers').doc(uid).get(),
    db.collection('customerSocietyRecords').where('customerId', '==', uid).limit(1).get(),
  ]);
  return admin.exists || !enrolments.empty || (customer.exists && customer.data()?.role !== 'worker');
}
