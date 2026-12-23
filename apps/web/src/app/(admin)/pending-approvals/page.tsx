'use client';
import { useEffect, useState } from 'react';
import { collection, query, where, getDocs, onSnapshot, doc, setDoc, updateDoc, serverTimestamp, increment } from 'firebase/firestore';
import { db, auth } from '@pc/firebase';
import type { PendingApproval, DayOfWeek, SocietyBillingConfig } from '@pc/firebase';
import Card from '@/components/ui/Card';
import Eyebrow from '@/components/ui/Eyebrow';
import Icon from '@/components/ui/Icon';
import { notifyApproval } from '@/lib/notification';

type LiveApproval = PendingApproval & { id: string; deepCleanAvailable?: boolean; deepCleanFee?: number };

const DAY_ORDER: DayOfWeek[] = [0, 1, 2, 3, 4, 5, 6];
const DAY_LABELS: Record<DayOfWeek, string> = { 0: 'Sun', 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat' };

function formatDays(days: DayOfWeek[] | undefined): string {
  if (!days || days.length === 0) return 'All tower days';
  return DAY_ORDER.filter(d => days.includes(d)).map(d => DAY_LABELS[d]).join(', ');
}

// The monthly-billing cron bills every active record unconditionally on the
// 1st of the month, regardless of when it was activated — so a record's
// first real bill always lands there, never "tomorrow".
function firstOfNextMonth(): Date {
  const d = new Date();
  d.setMonth(d.getMonth() + 1, 1);
  d.setHours(0, 0, 0, 0);
  return d;
}

interface ApprovalForm {
  paymentMethod: string;
  paymentNotes: string;
  deepCleanAvailable: boolean;
  deepCleanEnabled: boolean;
  deepCleanFee: number;
  deepCleanFrequency: 'weekly' | 'daily' | 'one-time';
  deepCleanDay: number;
  deepCleanDate: string;
}

const BLANK_FORM: ApprovalForm = {
  paymentMethod: 'phone',
  paymentNotes: '',
  deepCleanAvailable: false,
  deepCleanEnabled: false,
  deepCleanFee: 0,
  deepCleanFrequency: 'weekly',
  deepCleanDay: 1,
  deepCleanDate: '',
};

const monoLabel: React.CSSProperties = {
  fontFamily: 'var(--pc-mono)',
  fontSize: 9.5,
  color: 'var(--pc-fg-3)',
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  margin: '0 0 6px',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '10px 14px',
  boxSizing: 'border-box',
  background: 'var(--pc-card)',
  border: '1px solid var(--pc-line)',
  borderRadius: 8,
  color: 'var(--pc-fg)',
  fontFamily: 'var(--pc-sans)',
  fontSize: 14,
  outline: 'none',
};

export default function PendingApprovalsPage() {
  const [approvals, setApprovals] = useState<LiveApproval[]>([]);
  const [loading, setLoading] = useState(true);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [form, setForm] = useState<ApprovalForm>(BLANK_FORM);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    return onSnapshot(
      query(collection(db, 'pendingApprovals'), where('status', '==', 'pending')),
      snap => {
        setApprovals(snap.docs.map(d => ({ id: d.id, ...d.data() } as LiveApproval)));
        setLoading(false);
      },
      err => {
        console.warn('[PendingApprovals]', err.message);
        setLoading(false);
      }
    );
  }, []);

  function openApprovalForm(approval: LiveApproval) {
    setApprovingId(approval.id);
    setForm({
      ...BLANK_FORM,
      deepCleanAvailable: !!approval.deepCleanAvailable,
      deepCleanFee: approval.deepCleanFee ?? 0,
    });
  }

  function closeApprovalForm() {
    setApprovingId(null);
    setForm(BLANK_FORM);
  }

  async function handleApprove(approval: LiveApproval) {
    if (!form.paymentMethod.trim() || saving) return;
    setSaving(true);
    setNotice(null);

    try {
      // Someone an admin already added gets that record, not a second one.
      const linkToken = await auth.currentUser?.getIdToken();
      const linkRes = await fetch('/api/admin/approve-signup', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${linkToken}` },
        body:    JSON.stringify({ approvalId: approval.id, paymentMethod: form.paymentMethod, linkOnly: true }),
      });
      const link = await linkRes.json().catch(() => ({}));
      if (!linkRes.ok) throw new Error(link.error ?? 'Approval failed.');
      if (link.linked) {
        setNotice({ ok: true, text: `${approval.customerName}: ${(link.warnings as string[]).join(' ')}` });
        closeApprovalForm();
        return;
      }

      const customerId =approval.customerId || `customer_${approval.id}`;

      // Look up fee and schedule for this society + tower from billing config
      const configSnap = await getDocs(
        query(
          collection(db, 'societyBillingConfig'),
          where('societyId', '==', approval.societyId),
          where('tower',     '==', approval.tower),
        )
      );
      const billingConfig    = configSnap.docs[0]?.data();
      const tierPricing      = billingConfig?.tierPricing as { normal: number; premium: number; ultra: number } | undefined;
      const monthlyFee       = (approval.tier && tierPricing ? tierPricing[approval.tier] : undefined)
        ?? (billingConfig?.monthlyFee as number | undefined) ?? 500;
      const cleaningSchedule = (billingConfig?.cleaningSchedule as string | undefined) ?? 'Mon, Wed, Fri · 9:00 AM';
      const defaultDeepCleanFee = (billingConfig?.deepClean?.fee as number | undefined) ?? 0;
      const deepCleanFee = form.deepCleanFee > 0 ? form.deepCleanFee : defaultDeepCleanFee;

      // 1. Activate the CustomerSocietyRecord — self-signup (account/cleaning's
      // SelfSignupForm) already created one in 'pending' status with an
      // auto-generated ID. Update that same doc in place; a customer's own
      // /account/cleaning page queries by customerId with no orderBy/limit,
      // so creating a second doc here (as this used to do, keyed by a
      // deterministic ID) left the resident stuck looking at "pending"
      // forever even after approval, since docs[0] kept resolving to the
      // original doc.
      const existingSnap = await getDocs(
        query(
          collection(db, 'customerSocietyRecords'),
          where('customerId', '==', customerId),
          where('societyId',  '==', approval.societyId),
          where('tower',      '==', approval.tower),
        )
      );

      // Mirrors what the self-signup form itself wrote to cars[] — rebuilt
      // from the PendingApproval's own fields (rather than trusted as-is)
      // since this also has to cover the fallback branch below, where no
      // prior customerSocietyRecords doc exists at all.
      const cars = [
        { plate: approval.carPlate, make: approval.carMake, model: approval.carModel, category: 'car' as const },
        ...(approval.twoWheelerPlate
          ? [{ plate: approval.twoWheelerPlate, make: approval.twoWheelerMake ?? '', model: approval.twoWheelerModel ?? '', category: 'two-wheeler' as const }]
          : []),
      ];
      const twoWheelerFee = (billingConfig?.twoWheelerFee as number | undefined) ?? 0;

      const activeFields = {
        customerId,
        customerName:          approval.customerName,
        customerPhone:         approval.customerPhone,
        societyId:             approval.societyId,
        societyName:           approval.societyName,
        tower:                 approval.tower,
        ...(approval.unitNumber ? { unitNumber: approval.unitNumber } : {}),
        ...(approval.parkingNumber ? { parkingNumber: approval.parkingNumber } : {}),
        cars,
        preferredCleaningTime: approval.preferredCleaningTime,
        preferredCleaningDays: approval.preferredCleaningDays ?? [],
        signupSource:          'self_signup',
        status:                'active',
        ...(approval.tier ? { tier: approval.tier } : {}),
        billingFrequency:      (billingConfig?.billingFrequency as SocietyBillingConfig['billingFrequency']) ?? 'monthly',
        deepCleanEnabled:      form.deepCleanEnabled && (form.deepCleanAvailable || !!billingConfig?.deepClean),
        deepCleanAvailable:    form.deepCleanAvailable || !!billingConfig?.deepClean || deepCleanFee > 0,
        deepCleanFrequency:    form.deepCleanFrequency,
        ...(form.deepCleanFrequency === 'weekly' ? { deepCleanDay: form.deepCleanDay } : {}),
        ...(form.deepCleanFrequency === 'one-time' && form.deepCleanDate ? { deepCleanOneTimeScheduledDate: new Date(form.deepCleanDate) } : {}),
        deepCleanFee,
        monthlyFee:            monthlyFee + (approval.twoWheelerPlate ? twoWheelerFee : 0),
        nextBillingDate:       firstOfNextMonth(),
        paymentStatus:         'verified',
        paymentMethod:         form.paymentMethod,
        paymentNotes:          form.paymentNotes,
        updatedAt:             serverTimestamp(),
      };

      let recordId: string;
      if (existingSnap.docs[0]) {
        recordId = existingSnap.docs[0].id;
        await updateDoc(doc(db, 'customerSocietyRecords', recordId), activeFields);
      } else {
        // No pre-existing record (e.g. approval flow reached without a prior
        // self-signup doc) — fall back to creating one directly.
        recordId = `${customerId}_${approval.societyId}_${approval.tower}`;
        await setDoc(doc(db, 'customerSocietyRecords', recordId), {
          ...activeFields,
          skipDates:        [],
          rescheduledSlots: [],
          createdAt:        serverTimestamp(),
        });
      }

      // 2. Update PendingApproval to approved
      await setDoc(
        doc(db, 'pendingApprovals', approval.id),
        {
          status:     'approved',
          approvedAt: serverTimestamp(),
          approvedBy: auth.currentUser?.uid ?? 'unknown',
        },
        { merge: true },
      );

      // Only count this resident/car against the society once — approving an
      // already-active record a second time (existingSnap branch re-run) would
      // otherwise double-count. Self-signup records only ever reach this
      // handler from 'pending', so a fresh activation here is always a +1.
      if (!existingSnap.docs[0] || existingSnap.docs[0].data().status !== 'active') {
        updateDoc(doc(db, 'societies', approval.societyId), {
          activeResidents: increment(1),
          vehicleCount:    increment(cars.length),
        }).catch(err => console.warn('[PendingApprovals] society counter update failed:', err));
      }

      // 3. Backfill this customer into any cleaningSessions doc already
      // generated for this tower before they went active — generate-sessions
      // only builds cars[] at creation time and the rolling 2-week window is
      // normally always full, so without this the resident would be invisible
      // to every worker's live list for up to ~2 weeks. Best-effort: the
      // record is already active regardless of whether this succeeds.
      try {
        const token = await auth.currentUser?.getIdToken();
        if (token) {
          const resyncRes = await fetch('/api/admin/resync-sessions', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body:    JSON.stringify({ recordId, societyId: approval.societyId, tower: approval.tower }),
          });
          if (!resyncRes.ok) {
            const data = await resyncRes.json().catch(() => ({}));
            console.warn('[PendingApprovals] session resync failed:', data.error);
          }
        }
      } catch (err: unknown) {
        console.warn('[PendingApprovals] session resync failed:', err instanceof Error ? err.message : err);
      }

      // 4. Send SMS notification to customer
      const nextWeekDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
        .toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
      await notifyApproval(
        approval.customerPhone,
        approval.customerName,
        approval.societyName,
        approval.tower,
        cleaningSchedule,
        nextWeekDate,
      );

      closeApprovalForm();
    } catch (err: unknown) {
      console.error('[PendingApprovals] approve failed:', err instanceof Error ? err.message : err);
      setNotice({ ok: false, text: `Could not approve ${approval.customerName}. ${err instanceof Error ? err.message : 'Please try again.'}` });
    } finally {
      setSaving(false);
    }
  }

  async function handleReject(id: string, reason: string) {
    try {
      await setDoc(
        doc(db, 'pendingApprovals', id),
        {
          status: 'rejected',
          rejectionReason: reason,
        },
        { merge: true }
      );
    } catch (err: unknown) {
      console.error('[PendingApprovals] reject failed:', err instanceof Error ? err.message : err);
    }
  }

  return (
    <div className="admin-page-root">
      {/* Header */}
      <div>
        <Eyebrow style={{ display: 'block', marginBottom: 4 }}>CUSTOMERS</Eyebrow>
        <h1 className="admin-page-title">Pending Approvals</h1>
        <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, color: 'var(--pc-fg-3)', margin: '8px 0 0' }}>
          Review new signup requests and verify customer details before approval
        </p>
      </div>

      {notice && (
        <p role="status" style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, lineHeight: 1.5, margin: 0, color: notice.ok ? 'var(--pc-fg-2)' : 'var(--pc-danger)' }}>
          {notice.text}
        </p>
      )}

      {/* Stats */}
      {(() => {
        const todayMs = new Date().setHours(0,0,0,0);
        const todayNew = approvals.filter(a => {
          const ts = (a.submittedAt as unknown as { toDate?: () => Date });
          const d = typeof ts?.toDate === 'function' ? ts.toDate() : new Date(a.submittedAt as unknown as string);
          return d.getTime() >= todayMs;
        }).length;
        const societies = new Set(approvals.map(a => a.societyId)).size;
        const kpis = [
          { label: 'Awaiting Approval', value: loading ? '—' : String(approvals.length), icon: 'hourglass', color: 'var(--pc-warning)' },
          { label: 'New Today',          value: loading ? '—' : String(todayNew),          icon: 'phone',     color: 'var(--pc-info)'    },
          { label: 'Societies',          value: loading ? '—' : String(societies),          icon: 'building-2',color: 'var(--pc-sage)'   },
        ];
        return (
          <div className="kpi-grid-3">
            {kpis.map(({ label, value, icon, color }) => (
              <Card key={label} style={{ padding: 16, display: 'flex', alignItems: 'center', gap: 14 }}>
                <div style={{ width: 40, height: 40, borderRadius: 10, background: 'var(--pc-card-hi)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  <Icon name={icon} size={18} color={color} />
                </div>
                <div>
                  <p style={{ fontFamily: 'var(--pc-serif)', fontSize: 22, color: 'var(--pc-fg)', margin: '0 0 2px' }}>{value}</p>
                  <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 11, color: 'var(--pc-fg-3)', margin: 0 }}>{label}</p>
                </div>
              </Card>
            ))}
          </div>
        );
      })()}

      {/* List */}
      <Card style={{ padding: 0, overflow: 'hidden' }}>
        {loading ? (
          <div style={{ padding: 48, textAlign: 'center', fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)' }}>
            Loading…
          </div>
        ) : approvals.length === 0 ? (
          <div style={{ padding: 48, textAlign: 'center' }}>
            <p style={{ fontFamily: 'var(--pc-serif)', fontSize: 18, color: 'var(--pc-fg)', margin: '0 0 8px' }}>
              No pending approvals
            </p>
            <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', margin: 0 }}>
              All signup requests have been reviewed.
            </p>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: 16 }}>
            {approvals.map(approval => (
              <div
                key={approval.id}
                style={{
                  background: 'var(--pc-card)',
                  border: '1px solid var(--pc-line)',
                  borderRadius: 12,
                  padding: 16,
                }}
              >
                {/* Header */}
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 12 }}>
                  <div>
                    <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 16, fontWeight: 600, color: 'var(--pc-fg)', margin: '0 0 2px' }}>
                      {approval.customerName}
                    </p>
                    <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 11, color: 'var(--pc-fg-4)', margin: 0, letterSpacing: '0.04em' }}>
                      +91 {approval.customerPhone.replace('+91', '').replace(/\D/g, '').slice(0, 5)} {approval.customerPhone.replace('+91', '').replace(/\D/g, '').slice(5)}
                    </p>
                  </div>
                  <span
                    style={{
                      padding: '4px 12px',
                      borderRadius: 6,
                      background: 'color-mix(in srgb, var(--pc-warning) 12%, transparent)',
                      fontFamily: 'var(--pc-mono)',
                      fontSize: 10,
                      fontWeight: 600,
                      color: 'var(--pc-warning)',
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                    }}
                  >
                    Pending
                  </span>
                </div>

                {/* Details Grid */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: 12,
                    marginBottom: 16,
                  }}
                >
                  <div>
                    <p style={monoLabel}>Society</p>
                    <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)', margin: 0 }}>
                      {approval.societyName}
                    </p>
                  </div>
                  <div>
                    <p style={monoLabel}>Tower</p>
                    <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)', margin: 0 }}>
                      {approval.tower}
                    </p>
                  </div>
                  <div>
                    <p style={monoLabel}>Flat / Unit</p>
                    <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)', margin: 0 }}>
                      {approval.unitNumber || '—'}
                      {approval.parkingNumber ? ` · Parking ${approval.parkingNumber}` : ''}
                    </p>
                  </div>
                  <div>
                    <p style={monoLabel}>Car Plate</p>
                    <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 13, color: 'var(--pc-fg)', margin: 0 }}>
                      {approval.carPlate}
                    </p>
                  </div>
                  <div>
                    <p style={monoLabel}>Car Model</p>
                    <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)', margin: 0 }}>
                      {approval.carMake} {approval.carModel}
                    </p>
                  </div>
                  {approval.twoWheelerPlate && (
                    <div>
                      <p style={monoLabel}>Two-wheeler</p>
                      <p style={{ display: 'flex', alignItems: 'center', gap: 5, fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)', margin: 0 }}>
                        <Icon name="bike" size={12} color="var(--pc-fg-3)" />
                        {approval.twoWheelerPlate} · {approval.twoWheelerMake} {approval.twoWheelerModel}
                      </p>
                    </div>
                  )}
                  <div>
                    <p style={monoLabel}>Preferred Time</p>
                    <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)', margin: 0 }}>
                      {approval.preferredCleaningTime === 12
                        ? '12:00 PM'
                        : approval.preferredCleaningTime > 12
                          ? `${approval.preferredCleaningTime - 12}:00 PM`
                          : `${approval.preferredCleaningTime}:00 AM`}
                    </p>
                  </div>
                  <div>
                    <p style={monoLabel}>Preferred Days</p>
                    <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)', margin: 0 }}>
                      {formatDays(approval.preferredCleaningDays)}
                    </p>
                  </div>
                  <div>
                    <p style={monoLabel}>Submitted</p>
                    <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)', margin: 0 }}>
                      {(typeof (approval.submittedAt as unknown as { toDate?: unknown }).toDate === 'function'
                    ? (approval.submittedAt as unknown as { toDate: () => Date }).toDate()
                    : new Date(approval.submittedAt as string | number | Date)
                  ).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                    </p>
                  </div>
                </div>

                {/* Action Buttons */}
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => openApprovalForm(approval)}
                    style={{
                      flex: 1,
                      padding: '10px 0',
                      borderRadius: 8,
                      background: 'var(--pc-sage)',
                      border: 'none',
                      fontFamily: 'var(--pc-sans)',
                      fontSize: 13,
                      fontWeight: 600,
                      color: 'var(--pc-sage-ink)',
                      cursor: 'pointer',
                    }}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => { setRejectingId(approval.id); setRejectReason(''); }}
                    style={{
                      flex: 1,
                      padding: '10px 0',
                      borderRadius: 8,
                      background: 'transparent',
                      border: '1px solid var(--pc-danger)',
                      fontFamily: 'var(--pc-sans)',
                      fontSize: 13,
                      color: 'var(--pc-danger)',
                      cursor: 'pointer',
                    }}
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Approval Modal */}
      {approvingId && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 200,
            background: 'var(--pc-ink-scrim)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={closeApprovalForm}
        >
          <div
            style={{
              background: 'var(--pc-card)',
              borderRadius: 16,
              border: '1px solid var(--pc-line)',
              padding: 'clamp(16px,5vw,28px)',
              width: '100%',
              maxWidth: 480,
              maxHeight: '90vh',
              overflowY: 'auto',
            }}
            onClick={e => e.stopPropagation()}
          >
            <h2
              style={{
                fontFamily: 'var(--pc-serif)',
                fontSize: 22,
                fontWeight: 400,
                color: 'var(--pc-fg)',
                margin: '0 0 20px',
              }}
            >
              Approve Signup
            </h2>

            <div style={{ background: 'var(--pc-card-hi)', borderRadius: 8, padding: 12, marginBottom: 20 }}>
              <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-2)', margin: 0 }}>
                <strong style={{ color: 'var(--pc-fg)' }}>Before approving, verify:</strong>
                <br />
                ☐ Called customer to confirm details<br />
                ☐ Verified car registration & address<br />
                ☐ Discussed monthly fee & payment method<br />
                ☐ Recorded payment details below
              </p>
            </div>

            <form style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div>
                <p style={monoLabel}>Payment Method</p>
                <select
                  value={form.paymentMethod}
                  onChange={e => setForm({ ...form, paymentMethod: e.target.value })}
                  style={{
                    ...inputStyle,
                    cursor: 'pointer',
                  } as React.CSSProperties}
                >
                  <option value="phone">Phone Payment</option>
                  <option value="upi">UPI</option>
                  <option value="card">Card</option>
                  <option value="bank">Bank Transfer</option>
                </select>
              </div>

              <div>
                <p style={monoLabel}>Payment Notes</p>
                <textarea
                  value={form.paymentNotes}
                  onChange={e => setForm({ ...form, paymentNotes: e.target.value })}
                  placeholder="e.g., Will pay via WhatsApp Pay, call on Sundays"
                  style={{
                    ...inputStyle,
                    minHeight: 80,
                    fontFamily: 'var(--pc-sans)',
                    resize: 'vertical',
                  } as React.CSSProperties}
                />
              </div>

              <div style={{ borderTop: '1px solid var(--pc-line)', paddingTop: 14 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)' }}>
                  <input type="checkbox" checked={form.deepCleanAvailable} onChange={e => setForm(f => ({ ...f, deepCleanAvailable: e.target.checked, deepCleanEnabled: e.target.checked ? f.deepCleanEnabled : false }))} />
                  Offer deep cleaning to this customer
                </label>
                {form.deepCleanAvailable && <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 12 }}>
                  <div><p style={monoLabel}>Fee (₹)</p><input type="number" min="0" value={form.deepCleanFee} onChange={e => setForm(f => ({ ...f, deepCleanFee: Math.max(0, Number(e.target.value) || 0) }))} style={inputStyle} /></div>
                  <div><p style={monoLabel}>Frequency</p><select value={form.deepCleanFrequency} onChange={e => setForm(f => ({ ...f, deepCleanFrequency: e.target.value as ApprovalForm['deepCleanFrequency'] }))} style={inputStyle}><option value="weekly">Weekly</option><option value="daily">Daily</option><option value="one-time">One-time</option></select></div>
                  {form.deepCleanFrequency === 'weekly' && <div><p style={monoLabel}>Weekday (0=Sun)</p><select value={form.deepCleanDay} onChange={e => setForm(f => ({ ...f, deepCleanDay: Number(e.target.value) }))} style={inputStyle}>{['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((day, index) => <option key={day} value={index}>{day}</option>)}</select></div>}
                  {form.deepCleanFrequency === 'one-time' && <div><p style={monoLabel}>Service date</p><input type="date" value={form.deepCleanDate} onChange={e => setForm(f => ({ ...f, deepCleanDate: e.target.value }))} style={inputStyle} /></div>}
                  <label style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 10, fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)' }}><input type="checkbox" checked={form.deepCleanEnabled} onChange={e => setForm(f => ({ ...f, deepCleanEnabled: e.target.checked }))} /> Subscribe customer on approval</label>
                </div>}
              </div>

              <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
                <button
                  type="button"
                  onClick={async () => {
                    const approval = approvals.find(a => a.id === approvingId);
                    if (approval) {
                      await handleApprove(approval);
                    }
                  }}
                  disabled={saving || !form.paymentMethod}
                  style={{
                    flex: 1,
                    padding: '11px 0',
                    borderRadius: 999,
                    background: 'var(--pc-sage)',
                    border: 'none',
                    fontFamily: 'var(--pc-sans)',
                    fontSize: 13,
                    fontWeight: 600,
                    color: 'var(--pc-sage-ink)',
                    cursor: saving ? 'not-allowed' : 'pointer',
                    opacity: saving ? 0.6 : 1,
                  }}
                >
                  {saving ? 'Approving…' : 'Approve & Add'}
                </button>
                <button
                  type="button"
                  onClick={closeApprovalForm}
                  style={{
                    padding: '11px 20px',
                    borderRadius: 999,
                    background: 'transparent',
                    border: '1px solid currentColor',
                    fontFamily: 'var(--pc-sans)',
                    fontSize: 13,
                    color: 'var(--pc-fg-3)',
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Reason Modal */}
      {rejectingId && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'var(--pc-ink-scrim)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => setRejectingId(null)}
        >
          <div
            style={{ background: 'var(--pc-card)', borderRadius: 16, border: '1px solid var(--pc-line)', padding: 'clamp(16px,5vw,28px)', width: '100%', maxWidth: 420 }}
            onClick={e => e.stopPropagation()}
          >
            <h2 style={{ fontFamily: 'var(--pc-serif)', fontSize: 20, fontWeight: 400, color: 'var(--pc-fg)', margin: '0 0 16px' }}>
              Reject Signup
            </h2>
            <p style={monoLabel}>Rejection Reason</p>
            <textarea
              value={rejectReason}
              onChange={e => setRejectReason(e.target.value)}
              placeholder="e.g., Unverifiable address, duplicate account…"
              style={{ ...inputStyle, minHeight: 80, resize: 'vertical', fontFamily: 'var(--pc-sans)' } as React.CSSProperties}
            />
            <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
              <button
                type="button"
                disabled={!rejectReason.trim()}
                onClick={async () => {
                  await handleReject(rejectingId, rejectReason.trim() || 'Rejected');
                  setRejectingId(null);
                }}
                style={{
                  flex: 1, padding: '11px 0', borderRadius: 999,
                  background: 'var(--pc-danger)', border: 'none',
                  fontFamily: 'var(--pc-sans)', fontSize: 13, fontWeight: 600,
                  color: '#fff', cursor: !rejectReason.trim() ? 'not-allowed' : 'pointer',
                  opacity: !rejectReason.trim() ? 0.5 : 1,
                }}
              >
                Confirm Reject
              </button>
              <button
                type="button"
                onClick={() => setRejectingId(null)}
                style={{ padding: '11px 20px', borderRadius: 999, background: 'transparent', border: '1px solid currentColor', fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', cursor: 'pointer' }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
