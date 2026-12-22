import 'server-only';
import { FieldValue } from 'firebase-admin/firestore';
import { adminAuth, adminFirestore } from './firebase/admin';

// Staff usernames live in `usernames/{name}` → { uid }. The document ID is what
// makes a name unique, and the collection is server-only (no Firestore rule
// opens it). The name is mirrored on admins/{uid} and workers/{uid} so screens
// can show it.

/** Starts with a letter and has no "@", so it can't be mistaken for a phone or email. */
const USERNAME = /^[a-z][a-z0-9._]{2,19}$/;
export const USERNAME_HELP = 'Use 3 to 20 letters, numbers, dots or underscores, starting with a letter.';

export const normalizeUsername = (input: unknown) => (typeof input === 'string' ? input.trim().toLowerCase() : '');
export const isValidUsername = (name: string) => USERNAME.test(name);

export class UsernameError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409) { super(message); }
}

/**
 * Gives `uid` this username, releasing the one they had. With `checkOnly`,
 * just throws if it can't be used (uid is null for a worker not created yet).
 */
export async function claimUsername(uid: string | null, input: unknown, { checkOnly = false } = {}): Promise<string> {
  const name = normalizeUsername(input);
  if (!isValidUsername(name)) throw new UsernameError(USERNAME_HELP, 400);

  const db = adminFirestore();
  const ref = db.collection('usernames').doc(name);
  await db.runTransaction(async tx => {
    const [held, admins] = await Promise.all([
      tx.get(ref),
      // Admins from before this list existed have a name only on their own doc.
      tx.get(db.collection('admins').where('username', '==', name)),
    ]);
    const holder = held.data()?.uid as string | undefined;
    let taken = admins.docs.some(d => d.id !== uid);
    if (!taken && holder && holder !== uid) {
      // A removed worker's name can be given to someone else.
      const docs = await Promise.all([
        tx.get(db.collection('admins').doc(holder)), tx.get(db.collection('workers').doc(holder)),
      ]);
      taken = docs.some(d => d.exists);
    }
    if (taken) throw new UsernameError('This username is already taken. Try another one.', 409);
    if (checkOnly || !uid) return;

    const [admin, worker, previous] = await Promise.all([
      tx.get(db.collection('admins').doc(uid)),
      tx.get(db.collection('workers').doc(uid)),
      tx.get(db.collection('usernames').where('uid', '==', uid)),
    ]);
    if (!admin.exists && !worker.exists) throw new UsernameError('Usernames are for staff accounts.', 404);

    previous.docs.forEach(d => { if (d.id !== name) tx.delete(d.ref); });
    tx.set(ref, { uid, updatedAt: FieldValue.serverTimestamp() });
    if (admin.exists) tx.update(admin.ref, { username: name });
    if (worker.exists) tx.update(worker.ref, { username: name });
  });
  return name;
}

/** The email Firebase checks the password against, or null for an unknown username. */
export async function emailForUsername(input: string): Promise<string | null> {
  const name = normalizeUsername(input);
  if (!name) return null;
  const db = adminFirestore();

  let uid: string | undefined;
  let fallback: string | undefined;
  if (isValidUsername(name)) uid = (await db.collection('usernames').doc(name).get()).data()?.uid;
  if (!uid) {
    const legacy = (await db.collection('admins').where('username', '==', name).limit(1).get()).docs[0];
    if (!legacy) return null;
    uid = legacy.id;
    fallback = legacy.data().email;
  }
  try {
    return (await adminAuth().getUser(uid)).email ?? fallback ?? null;
  } catch (e) {
    if ((e as { code?: string }).code === 'auth/user-not-found') return fallback ?? null;
    throw e;
  }
}
