import 'server-only';
import { FieldValue } from 'firebase-admin/firestore';
import { adminFirestore, adminMessaging } from './firebase/admin';

/**
 * Tells one worker something: an entry in their in-app inbox plus a push when
 * their phone has registered for one. Best-effort — never throws, so it can't
 * undo the action it reports on. Returns whether a push was handed to FCM.
 */
export async function notifyWorker(
  workerId: string,
  note: { type: 'job_assigned' | 'schedule_update'; title: string; body: string; sessionId: string },
): Promise<boolean> {
  try {
    const ref = adminFirestore().collection('workers').doc(workerId);
    const worker = await ref.get();
    if (!worker.exists) return false;
    await ref.collection('notifications').add({ ...note, read: false, createdAt: FieldValue.serverTimestamp() });

    const token = worker.data()?.fcmToken as string | undefined;
    if (!token) return false;
    await adminMessaging().send({
      token,
      notification: { title: note.title, body: note.body },
      data: { type: note.type, sessionId: note.sessionId },
      android: { priority: 'high', notification: { sound: 'default' } },
      apns: { payload: { aps: { sound: 'default', badge: 1 } } },
    });
    return true;
  } catch (err) {
    console.error('[notify-worker]', workerId, err instanceof Error ? err.message : err);
    return false;
  }
}
