import AsyncStorage from '@react-native-async-storage/async-storage';
import auth from '@react-native-firebase/auth';
import { adminPost, NetworkError, ApiError } from './webApi';

// AsyncStorage-backed outbox for the actions that go over HTTP: admin ones
// (approve signup, mark paid, edit a society record) and the worker's car taps
// (start, mark done, not here, undo). Firestore-direct writes are already
// queued by the SDK's own offline engine — this covers only the fetch calls,
// which have no such queue. Replayed on reconnect by ConnectivityProvider.
//
// Every item belongs to the person who tapped it. On a shared phone the next
// person neither sees nor sends it; it waits until its owner signs in again.

const KEY = '@pc/outbox';
const FAILED_KEY = '@pc/outbox-failed';

// A server that keeps failing on one item for this long is not having a hiccup.
const GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;
const GIVE_UP_AFTER_ATTEMPTS = 20;

export interface OutboxItem {
  id: string;
  path: string;
  body: unknown;
  opId: string;
  createdAt: number;
  attempts: number;
  /** Who made the tap. Missing only on items queued by an older app version. */
  uid?: string;
  /** What it was, in words — shown if the server refuses it. */
  label?: string;
  /** It was sent but the answer never came, so the server may already have it. */
  maybeSent?: boolean;
}

export interface FailedItem { id: string; uid?: string; label: string; reason: string }

// Serialise storage changes so two quick actions can't clobber the stored
// lists. Held only while reading and writing the phone, never during a network
// call: a tap must always be saveable, even while an older one is being sent.
let chain: Promise<unknown> = Promise.resolve();
function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

const listeners = new Set<() => void>();
/** Called whenever the stored queue changes. */
export function onOutboxChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function newId(): string {
  const rand = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');
  return `${Date.now()}-${rand()}${rand()}`;
}

const currentUid = () => auth().currentUser?.uid;
const isMine = (item: { uid?: string }) => item.uid === undefined || item.uid === currentUid();

async function readList<T>(key: string): Promise<T[]> {
  const raw = await AsyncStorage.getItem(key);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

async function update(change: (items: OutboxItem[]) => OutboxItem[]): Promise<void> {
  await serialize(async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify(change(await readList<OutboxItem>(KEY))));
  });
  listeners.forEach(l => l());
}

/** The signed-in person's unsent actions, oldest first. */
export async function getPending(): Promise<OutboxItem[]> {
  try {
    return (await readList<OutboxItem>(KEY)).filter(isMine);
  } catch {
    return [];
  }
}

async function enqueue(item: Pick<OutboxItem, 'path' | 'body' | 'opId' | 'uid' | 'label' | 'maybeSent'>): Promise<string> {
  const id = newId();
  await update(items => [...items, { ...item, id, createdAt: Date.now(), attempts: 0 }]);
  return id;
}

function describe(item: OutboxItem): string {
  if (item.label) return item.label;
  if (item.path.startsWith('/api/session/')) return 'A car update';
  if (item.path.endsWith('/record-payment')) return 'A payment';
  if (item.path.endsWith('/approve-signup')) return 'A signup approval';
  return 'A resident change';
}

/** Actions the server refused for good. Kept until the person has seen them. */
export async function getFailed(): Promise<FailedItem[]> {
  return (await readList<FailedItem>(FAILED_KEY).catch(() => [])).filter(isMine);
}

export async function clearFailed(ids: string[]): Promise<void> {
  await serialize(async () => {
    const left = (await readList<FailedItem>(FAILED_KEY)).filter(f => !ids.includes(f.id));
    await AsyncStorage.setItem(FAILED_KEY, JSON.stringify(left));
  });
}

async function moveToFailed(item: OutboxItem, reason: string): Promise<void> {
  await serialize(async () => {
    // Recorded as failed before it leaves the queue: a crash in between can
    // repeat it, never lose it.
    const failed = await readList<FailedItem>(FAILED_KEY);
    if (!failed.some(f => f.id === item.id)) {
      failed.push({ id: item.id, uid: item.uid, label: describe(item), reason });
      await AsyncStorage.setItem(FAILED_KEY, JSON.stringify(failed));
    }
  });
  await update(items => items.filter(i => i.id !== item.id));
}

// Replies to replayed items, so an undo tapped just after one went out can
// still find the server's id for it. Only needed for a few seconds.
const sentReplies = new Map<string, Record<string, unknown>>();
let sendingId: string | null = null;

let flushing: Promise<void> | null = null;

/** Replays the signed-in person's queue in order. Calls while one is running join it. */
export function flush(): Promise<void> {
  flushing ??= replay().finally(() => { flushing = null; });
  return flushing;
}

async function replay(): Promise<void> {
  const uid = currentUid();
  if (!uid) return;
  // After a server error, later actions on the same thing wait their turn
  // (order matters: "not here", then "car is here") while the rest carry on.
  const blocked = new Set<string>();
  const tried = new Set<string>();

  for (;;) {
    if (currentUid() !== uid) return; // signed out or switched mid-way
    // Re-read each time: taps are added, and undone, while this runs.
    const item = (await getPending()).find(i => !tried.has(i.id) && !blocked.has(i.path));
    if (!item) return;
    tried.add(item.id);
    sendingId = item.id;
    try {
      const reply = await adminPost(item.path, item.body, { opId: item.opId });
      if (sentReplies.size > 50) sentReplies.clear();
      sentReplies.set(item.id, reply);
      await update(items => items.filter(i => i.id !== item.id));
    } catch (err) {
      if (err instanceof NetworkError) { // network gone again — keep everything
        if (err.maybeSent) await update(items => items.map(i => (i.id === item.id ? { ...i, maybeSent: true } : i)));
        return;
      }
      if (!(err instanceof ApiError)) throw err;
      const { status } = err;
      // 409 = the server's "already handled" guard: this action — or someone
      // else's — already landed.
      if (status === 409) {
        await update(items => items.filter(i => i.id !== item.id));
        continue;
      }
      // Needs a fresh sign-in, or a pause: nothing behind it would fare better.
      if (status === 401 || status === 429) return;
      if (status === 408 || status >= 500) {
        const attempts = item.attempts + 1;
        if (attempts >= GIVE_UP_AFTER_ATTEMPTS && Date.now() - item.createdAt > GIVE_UP_AFTER_MS) {
          await moveToFailed(item, 'The server could not process it.');
          continue;
        }
        blocked.add(item.path);
        await update(items => items.map(i => (i.id === item.id ? { ...i, attempts } : i)));
        continue;
      }
      await moveToFailed(item, err.message); // refused for good
    } finally {
      sendingId = null;
    }
  }
}

/**
 * Send now, or queue when there is no signal. `queued: true` means the action
 * is saved on the phone and will be sent later; the caller should reflect the
 * change optimistically. While older actions are still waiting, new ones join
 * the back of the queue so they can't overtake them.
 */
export async function postOrQueue<T = Record<string, unknown>>(
  path: string,
  body: unknown,
  { label, timeoutMs }: { label?: string; timeoutMs?: number } = {},
): Promise<{ queued: boolean; data?: T; queuedId?: string }> {
  // One id for the tap, whether it goes out now, later, or (after a timeout) both.
  const opId = newId();
  // Read once: an ended session signs the person out while this is running.
  const uid = currentUid();
  const queue = async (maybeSent = false) =>
    ({ queued: true, queuedId: await enqueue({ path, body, opId, uid, label, maybeSent }) });

  if (uid && (await getPending()).length > 0) return queue();
  try {
    const data = await adminPost<T>(path, body, { opId, timeoutMs });
    return { queued: false, data };
  } catch (err) {
    const retryable = err instanceof NetworkError
      || (err instanceof ApiError && (err.status === 408 || err.status === 429 || err.status >= 500
        // Signed out by the server while the app was open: keep the tap for after sign-in.
        || (err.status === 401 && Boolean(uid))));
    if (retryable) return queue(err instanceof NetworkError && err.maybeSent);
    throw err;
  }
}

async function removeQueued(id: string): Promise<OutboxItem | null> {
  let removed: OutboxItem | null = null;
  await update(items => {
    if (sendingId === id) return items; // going out right now
    removed = items.find(i => i.id === id) ?? null;
    return items.filter(i => i.id !== id);
  });
  return removed;
}

/**
 * Undo a "mark done" tap that was queued. Usually it is still on the phone and
 * is simply dropped. If it has gone out, returns the server's log id so the
 * caller can undo it there; null means it was sent but can't be traced.
 */
export async function undoQueuedClean(id: string): Promise<{ dropped: true } | { dropped: false; logId: string | null }> {
  let item = await removeQueued(id);
  if (!item) {
    while (sendingId === id) await new Promise(r => setTimeout(r, 200)); // ends with the request's own timeout
    const reply = sentReplies.get(id);
    if (reply) return { dropped: false, logId: typeof reply.logId === 'string' ? reply.logId : null };
    item = await removeQueued(id); // that send failed, so it went back to waiting
    if (!item) return { dropped: false, logId: null };
  }
  if (item.maybeSent) {
    // The server may have it after all. It files a clean under the tap's own
    // id, so ask it to undo that; if nothing landed, it answers "already undone".
    const { customerId, carPlate, service } = item.body as Record<string, unknown>;
    await enqueue({
      path: item.path, opId: newId(), uid: item.uid, label: item.label,
      body: { customerId, carPlate, service, action: 'undo_car', logId: item.opId },
    });
  }
  return { dropped: true };
}
