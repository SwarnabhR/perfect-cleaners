import 'server-only';
import { FieldValue } from 'firebase-admin/firestore';
import { adminFirestore } from './firebase/admin';

// A resident an admin added has customerId `admin_<id>` until they sign up.
// Email and Google sign-ups have only typed their phone number, so it cannot
// prove the record is theirs; the admin's phone call while approving does.

const sameText = (a: unknown, b: unknown) => {
  const clean = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return clean(a) !== '' && clean(a) === clean(b);
};

export interface LinkResult { recordId: string; warnings: string[] }

/**
 * If the resident behind this signup request was already added by an admin
 * (same phone and tower, plus the same flat or a shared vehicle), hands that
 * record to their account and closes the request. Fee, dues, vehicles and
 * status are left alone. Returns null when there is nothing to link.
 */
export async function linkExistingEnrolment(approvalId: string, adminUid: string): Promise<LinkResult | null> {
  const db = adminFirestore();
  const records = db.collection('customerSocietyRecords');
  const approvalRef = db.collection('pendingApprovals').doc(approvalId);

  const linked = await db.runTransaction(async tx => {
    const approval = (await tx.get(approvalRef)).data();
    const uid = approval?.customerId as string | undefined;
    if (!approval || approval.status !== 'pending' || !approval.customerPhone || !uid || uid.startsWith('admin_')) return null;

    const byPhone = await tx.get(records.where('customerPhone', '==', approval.customerPhone));
    const plates = [approval.carPlate, approval.twoWheelerPlate];
    const match = byPhone.docs.find(d => {
      const r = d.data();
      return String(r.customerId ?? '').startsWith('admin_')
        && r.societyId === approval.societyId && r.tower === approval.tower
        && (sameText(r.unitNumber, approval.unitNumber)
          || ((r.cars as { plate?: string }[] | undefined) ?? []).some(car => plates.some(p => sameText(p, car.plate))));
    });
    if (!match) return null;

    // One flat can hold several records under one customerId; they move together.
    const oldId = match.data().customerId as string;
    const [siblings, own] = await Promise.all([
      tx.get(records.where('customerId', '==', oldId)),
      tx.get(records.where('customerId', '==', uid)),
    ]);
    for (const d of siblings.docs) tx.update(d.ref, { customerId: uid, updatedAt: FieldValue.serverTimestamp() });
    // The request's own placeholder would otherwise show them as still pending.
    for (const d of own.docs) {
      const r = d.data();
      if (r.status === 'pending' && r.societyId === approval.societyId && r.tower === approval.tower) tx.delete(d.ref);
    }
    tx.update(approvalRef, {
      status: 'approved', approvedAt: FieldValue.serverTimestamp(), approvedBy: adminUid, linkedRecordId: match.id,
    });
    return {
      recordId: match.id, oldId, uid,
      places: siblings.docs.map(d => ({ societyId: d.data().societyId as string, tower: d.data().tower as string })),
    };
  });
  if (!linked) return null;

  const { recordId, oldId, uid, places } = linked;
  const warnings: string[] = [];

  // Worker lists carry the customerId on each car. Left on the old id, the next
  // resync would add this resident's cars a second time.
  try {
    for (const place of new Map(places.map(p => [`${p.societyId}::${p.tower}`, p])).values()) {
      const sessions = await db.collection('cleaningSessions')
        .where('societyId', '==', place.societyId)
        .where('tower', '==', place.tower)
        .where('status', 'in', ['scheduled', 'inprogress'])
        .get();
      for (const session of sessions.docs) {
        await db.runTransaction(async tx => {
          const cars = ((await tx.get(session.ref)).data()?.cars as Record<string, unknown>[] | undefined) ?? [];
          if (!cars.some(car => car.customerId === oldId)) return;
          tx.update(session.ref, {
            cars: cars.map(car => (car.customerId === oldId ? { ...car, customerId: uid } : car)),
            updatedAt: FieldValue.serverTimestamp(),
          });
        });
      }
    }
  } catch (err) {
    warnings.push('Some upcoming cleanings still use the old record.');
    console.warn('[link-enrolment] sessions not moved:', err);
  }

  // Per-day billing counts washes by customerId, so past logs move as well.
  try {
    const logs = await db.collection('cleaningLogs').where('customerId', '==', oldId).get();
    for (let i = 0; i < logs.docs.length; i += 400) {
      const batch = db.batch();
      logs.docs.slice(i, i + 400).forEach(d => batch.update(d.ref, { customerId: uid }));
      await batch.commit();
    }
  } catch (err) {
    warnings.push('Some past cleanings were not moved to their account.');
    console.warn('[link-enrolment] logs not moved:', err);
  }

  return { recordId, warnings };
}
