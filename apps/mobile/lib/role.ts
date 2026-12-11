import AsyncStorage from '@react-native-async-storage/async-storage';
import firestore from '@react-native-firebase/firestore';

export type StaffRole = 'admin' | 'worker' | 'customer';

export const KEY_ROLE = '@pc/role';
export const KEY_ROLES = '@pc/roles';
export const KEY_ONBOARDING = '@pc/onboarding';

export const ROLE_HOME = {
  admin: '/(admin)/(tabs)',
  worker: '/(worker)/(tabs)',
  customer: '/(customer)/(tabs)',
} as const;

/**
 * Every area this uid may open, in priority order: admins/{uid}, workers/{uid},
 * and customers/{uid} (customer is also the fallback for anyone else).
 */
export async function resolveRoles(uid: string): Promise<StaffRole[]> {
  const db = firestore();
  const [adminSnap, workerSnap, customerSnap] = await Promise.all([
    db.collection('admins').doc(uid).get(),
    db.collection('workers').doc(uid).get(),
    db.collection('customers').doc(uid).get(),
  ]);
  // RNFirebase v22+ made `exists` a method. Reading it as a property yields the
  // function itself, which is always truthy — that resolved every user to admin.
  const roles: StaffRole[] = [];
  if (adminSnap.exists()) roles.push('admin');
  if (workerSnap.exists()) roles.push('worker');
  if (customerSnap.exists() || roles.length === 0) roles.push('customer');
  return roles;
}

/** The area a uid opens by default: admin wins over worker, worker over customer. */
export async function resolveRole(uid: string): Promise<StaffRole> {
  return (await resolveRoles(uid))[0];
}

export async function cacheRole(role: StaffRole, roles?: StaffRole[]) {
  await Promise.all([
    AsyncStorage.setItem(KEY_ROLE, role),
    roles ? AsyncStorage.setItem(KEY_ROLES, JSON.stringify(roles)) : Promise.resolve(),
    role !== 'customer' ? AsyncStorage.setItem(KEY_ONBOARDING, 'done') : Promise.resolve(),
  ]);
}

/** Roles cached at sign-in; null if not cached yet (older install). */
export async function cachedRoles(): Promise<StaffRole[] | null> {
  const raw = await AsyncStorage.getItem(KEY_ROLES);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StaffRole[]) : null;
  } catch {
    return null;
  }
}
