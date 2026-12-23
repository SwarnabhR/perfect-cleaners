'use client';

import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { collection, doc, onSnapshot, orderBy, query, limit, where } from 'firebase/firestore';
import { db } from '@pc/firebase';
import Nav from '@/components/marketing/Nav';
import Footer from '@/components/marketing/Footer';
import { useCustomerAuth } from '@/lib/auth/CustomerAuthContext';
import AccountTabBar from '../AccountTabBar';

// ─── Razorpay loader ──────────────────────────────────────────────────────────
// Disabled for now (see handlePayNow below) — the Razorpay account isn't live
// yet, and society billing is a phone-payment model (the admin calls and
// collects) rather than online self-checkout. Left in place, commented out,
// so online pay-now is a straightforward flip back on once real keys exist.

// function loadRazorpay(): Promise<any> {
//   return new Promise(resolve => {
//     if (typeof window !== 'undefined' && (window as any).Razorpay) {
//       resolve((window as any).Razorpay);
//       return;
//     }
//     const script = document.createElement('script');
//     script.src   = 'https://checkout.razorpay.com/v1/checkout.js';
//     script.async = true;
//     script.onload = () => resolve((window as any).Razorpay);
//     document.body.appendChild(script);
//   });
// }

// ─── Types ────────────────────────────────────────────────────────────────────

interface TxEntry {
  id:     string;
  label:  string;
  amount: number;
  type:   'charge' | 'payment';
  date:   string;
  ts:     number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const monoLabel: React.CSSProperties = {
  fontFamily:    'var(--pc-mono)',
  fontSize:       9.5,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color:         'var(--pc-fg-4)',
  margin:         0,
};

// ─── Main page ────────────────────────────────────────────────────────────────

export default function WalletPage() {
  const { user, loading } = useCustomerAuth();
  const router   = useRouter();
  const pathname = usePathname();

  const [outstanding, setOutstanding] = useState<number | null>(null);
  const [entries,     setEntries]     = useState<TxEntry[]>([]);
  const [txLoading,   setTxLoading]   = useState(true);
  const [societyDues, setSocietyDues] = useState<{ societyName: string; amountDue: number; billingFrequency: string; paymentStatus: string; tower: string }[]>([]);
  const [duesState,   setDuesState]   = useState<'loading' | 'ready' | 'error'>('loading');

  // Auth guard
  useEffect(() => {
    if (!loading && !user) router.replace('/signin?from=/account/wallet');
  }, [user, loading, router]);

  // Live outstanding balance
  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(
      doc(db, 'customers', user.uid),
      snap => setOutstanding(snap.exists() ? (snap.data()?.outstandingBalance ?? 0) : 0),
      err  => console.warn('[Wallet] balance:', err.message),
    );
    return unsub;
  }, [user]);

  // Transaction history
  useEffect(() => {
    if (!user) return;
    setTxLoading(true);
    const q    = query(
      collection(db, 'customers', user.uid, 'transactions'),
      orderBy('createdAt', 'desc'),
      limit(50),
    );
    const unsub = onSnapshot(
      q,
      snap => {
        const rows: TxEntry[] = snap.docs.map(d => {
          const data = d.data();
          const at   = data.createdAt?.toDate?.() ?? new Date();
          return {
            id:     d.id,
            label:  data.label ?? 'Wash',
            amount: data.amount ?? 0,
            type:   data.type === 'payment' ? 'payment' : 'charge',
            date:   at.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
            ts:     at.getTime(),
          };
        });
        setEntries(rows);
        setTxLoading(false);
      },
      err => {
        console.warn('[Wallet] transactions:', err.message);
        setTxLoading(false);
      },
    );
    return unsub;
  }, [user]);

  // Live society dues. These sit on the enrolment record (monthly billing adds
  // to pendingAmount), separate from the per-wash outstandingBalance above.
  useEffect(() => {
    if (!user) return;
    return onSnapshot(query(
      collection(db, 'customerSocietyRecords'),
      where('customerId', '==', user.uid),
    ), snap => {
      const dues = snap.docs.filter(d => d.data().status !== 'pending').map(d => {
        const data = d.data() as Partial<import('@pc/firebase').CustomerSocietyRecord>;
        return {
          societyName:      data.societyName ?? '',
          amountDue:        (data.paymentStatus === 'pending_payment' ? data.pendingAmount : undefined) ?? data.monthlyFee ?? 0,
          billingFrequency: data.billingFrequency ?? 'monthly',
          paymentStatus:    data.paymentStatus ?? 'not_verified',
          tower:            data.tower ?? '',
        };
      });
      setSocietyDues(dues);
      setDuesState('ready');
    }, err => {
      console.warn('[Wallet] society dues:', err.message);
      setDuesState('error');
    });
  }, [user]);

  // Online self-checkout is disabled for now — see the Razorpay loader
  // comment above. Society billing is phone-payment: our team calls to
  // collect, same as the rest of the enrollment flow. This just surfaces
  // that expectation instead of opening a checkout sheet.
  //
  // Previous online-payment implementation (restore when Razorpay is live):
  //
  // const handlePayNow = useCallback(async () => {
  //   if (!user || (outstanding ?? 0) <= 0) return;
  //   setPayError(null);
  //   setPaying(true);
  //   try {
  //     // 1. Create Razorpay order
  //     const orderRes = await fetch('/api/payment/create-order', {
  //       method:  'POST',
  //       headers: { 'Content-Type': 'application/json' },
  //       body:    JSON.stringify({
  //         amount:  outstanding,
  //         receipt: `settle_${user.uid}_${Date.now()}`,
  //       }),
  //     });
  //     const { orderId, keyId, error: orderErr } = await orderRes.json();
  //     if (orderErr || !orderId) throw new Error(orderErr ?? 'Could not create order.');
  //
  //     // 2. Load and open Razorpay checkout
  //     const RazorpayCheckout = await loadRazorpay();
  //     const rzp = new RazorpayCheckout({
  //       key:         keyId,
  //       amount:      Math.round((outstanding ?? 0) * 100),
  //       currency:    'INR',
  //       order_id:    orderId,
  //       name:        'Perfect Cleaners',
  //       description: 'Settle outstanding balance',
  //       prefill:     { contact: user.phoneNumber ?? '' },
  //       theme:       { color: '#4A5E44' },
  //       modal:       { ondismiss: () => setPaying(false) },
  //       handler: async (response: any) => {
  //         // 3. Verify and record the payment
  //         const idToken   = await user.getIdToken();
  //         const verifyRes = await fetch('/api/payment/settle-balance', {
  //           method:  'POST',
  //           headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${idToken}` },
  //           body:    JSON.stringify({
  //             razorpay_order_id:   response.razorpay_order_id,
  //             razorpay_payment_id: response.razorpay_payment_id,
  //             razorpay_signature:  response.razorpay_signature,
  //             customerId:          user.uid,
  //             amount:              outstanding,
  //           }),
  //         });
  //         const { ok, error: verifyErr } = await verifyRes.json();
  //         if (!ok) throw new Error(verifyErr ?? 'Payment verification failed.');
  //         setPayDone(true);
  //         setPaying(false);
  //       },
  //     });
  //     rzp.open();
  //   } catch (err: any) {
  //     setPayError(err.message ?? 'Payment failed.');
  //     setPaying(false);
  //   }
  // }, [user, outstanding]);

  if (loading) return (
    <div style={{ minHeight: '100vh', background: 'var(--pc-ink)', display: 'flex', flexDirection: 'column' }}>
      <Nav />
    </div>
  );
  if (!user) return null;

  // True only once every loader has resolved with real data, so we never tell
  // someone they are paid up before (or without) knowing their society dues.
  const dataReady   = outstanding !== null && !txLoading && duesState === 'ready';
  const societyOwed = societyDues.reduce((sum, d) => sum + (d.paymentStatus === 'pending_payment' ? d.amountDue : 0), 0);
  const totalOwed   = outstanding !== null && duesState === 'ready' ? outstanding + societyOwed : null;
  const billedBySociety = societyDues.some(d => d.paymentStatus === 'pending_payment' || d.paymentStatus === 'paid');
  const neverBilled = dataReady && outstanding === 0 && entries.length === 0 && !billedBySociety;
  const isPaid      = dataReady && !neverBilled && (totalOwed ?? 0) <= 0;

  return (
    <div style={{ minHeight: '100vh', background: 'var(--pc-ink)', display: 'flex', flexDirection: 'column' }}>
      <Nav />

      <main style={{
        flex:      1,
        maxWidth:  800,
        width:     '100%',
        margin:    '0 auto',
        padding:   'var(--pc-space-12) var(--pc-space-6) var(--pc-space-20)',
      }}>

        {/* Header */}
        <div style={{ marginBottom: 'var(--pc-space-6)' }}>
          <p style={{
            fontFamily:    'var(--pc-mono)',
            fontSize:       10,
            letterSpacing: '0.1em',
            textTransform: 'uppercase',
            color:         'var(--pc-fg-3)',
            margin:        '0 0 10px',
          }}>
            [ACCOUNT]
          </p>
          <h1 style={{
            fontFamily:    'var(--pc-serif)',
            fontSize:      'clamp(28px, 5vw, 44px)',
            fontWeight:     400,
            color:         'var(--pc-fg)',
            letterSpacing: '-0.02em',
            lineHeight:     1.05,
            margin:         0,
          }}>
            Your bill.
          </h1>
        </div>

        <AccountTabBar pathname={pathname} />

        {/* No billing history yet — customer has never been charged */}
        {neverBilled ? (
          <div style={{
            background:   'var(--pc-card)',
            border:       '1px solid var(--pc-line)',
            borderRadius: 'var(--pc-radius-lg)',
            padding:      48,
            textAlign:    'center',
          }}>
            <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--pc-fg-4)', margin: '0 0 12px' }}>
              [NO BILLING YET]
            </p>
            <p style={{ fontFamily: 'var(--pc-serif)', fontSize: 22, fontWeight: 400, color: 'var(--pc-fg)', margin: '0 0 8px', letterSpacing: '-0.01em' }}>
              Nothing to show here.
            </p>
            <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', margin: 0, lineHeight: 1.6 }}>
              Bills appear here after your first society wash. Your car gets cleaned — you pay at your own pace.
            </p>
          </div>
        ) : (
          <>
        {/* Society dues */}
        {societyDues.length > 0 && (
          <div style={{
            background:   'var(--pc-card)',
            border:       '1px solid var(--pc-line)',
            borderRadius: 'var(--pc-radius-lg)',
            padding:      'var(--pc-space-6)',
            marginBottom: 'var(--pc-space-6)',
          }}>
            <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--pc-fg-3)', margin: '0 0 14px' }}>
              [SOCIETY DUES]
            </p>
            {societyDues.map((due, i) => (
              <div key={i} style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                padding: '12px 0', borderBottom: i < societyDues.length - 1 ? '1px solid var(--pc-line)' : 'none',
              }}>
                <div>
                  <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, color: 'var(--pc-fg)', margin: '0 0 2px', fontWeight: 500 }}>
                    {due.societyName}
                  </p>
                  <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 12, color: 'var(--pc-fg-3)', margin: 0 }}>
                    {due.tower} · ₹{due.amountDue.toLocaleString('en-IN')}
                    {due.paymentStatus === 'pending_payment' ? ' to pay' : due.billingFrequency === 'one-time' ? ' one-time' : due.billingFrequency === 'per-day' ? ' this cycle' : '/month'}
                  </p>
                </div>
                <span style={{
                  padding: '3px 10px', borderRadius: 999, whiteSpace: 'nowrap',
                  fontFamily: 'var(--pc-mono)', fontSize: 9.5, letterSpacing: '0.06em',
                  background: due.paymentStatus === 'paid'
                    ? 'color-mix(in srgb, var(--pc-sage) 15%, transparent)'
                    : 'color-mix(in srgb, var(--pc-warning) 12%, transparent)',
                  border: `1px solid ${due.paymentStatus === 'paid'
                    ? 'rgba(74,94,68,0.3)' : 'rgba(234,179,8,0.3)'}`,
                  color: due.paymentStatus === 'paid' ? 'var(--pc-sage-hi)' : 'var(--pc-warning)',
                }}>
                  {due.paymentStatus === 'paid' ? 'PAID' : due.paymentStatus === 'pending_payment' ? 'DUE' : '—'}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Outstanding balance card */}
        <div style={{
          background:   isPaid ? 'var(--pc-sage)' : 'var(--pc-card)',
          border:       isPaid ? 'none' : '1px solid var(--pc-line-strong)',
          borderRadius: 'var(--pc-radius-lg)',
          padding:      32,
          marginBottom: 'var(--pc-space-6)',
          overflow:     'hidden',
        }}>
          <p style={{
            fontFamily:    'var(--pc-mono)',
            fontSize:       10,
            letterSpacing: '0.1em',
            textTransform: 'uppercase',
            color:          isPaid ? 'color-mix(in srgb, var(--pc-sage-ink) 70%, transparent)' : 'var(--pc-fg-3)',
            margin:         0,
          }}>
            [OUTSTANDING BALANCE]
          </p>

          <p style={{
            fontFamily:    'var(--pc-serif)',
            fontSize:      'clamp(44px, 8vw, 64px)',
            fontWeight:     400,
            color:          isPaid ? 'var(--pc-sage-ink)' : 'var(--pc-fg)',
            letterSpacing: '-0.03em',
            lineHeight:     1.1,
            margin:        '8px 0 0',
          }}>
            {totalOwed === null ? '—' : `₹${totalOwed.toLocaleString('en-IN')}`}
          </p>

          <p style={{
            fontFamily: 'var(--pc-sans)',
            fontSize:    13,
            color:       isPaid ? 'color-mix(in srgb, var(--pc-sage-ink) 70%, transparent)' : 'var(--pc-fg-3)',
            margin:     '8px 0 24px',
          }}>
            {duesState === 'error'
              ? 'We could not load your bill. Please refresh the page.'
              : isPaid
                ? 'All paid up — nothing outstanding.'
                : totalOwed === null
                  ? 'Loading your bill…'
                  : 'Our team will call you to collect — no need to pay through the app.'}
          </p>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {(totalOwed ?? 0) > 0 && (
              <span style={{
                display:       'inline-flex',
                alignItems:    'center',
                padding:       '10px 24px',
                background:    'var(--pc-card-hi)',
                border:        '1px solid var(--pc-line-strong)',
                color:         'var(--pc-fg-2)',
                borderRadius:   999,
                fontFamily:    'var(--pc-sans)',
                fontSize:       13,
                fontWeight:     600,
                letterSpacing: '0.04em',
              }}>
                We’ll be in touch to collect this
              </span>
            )}

            <button
              type="button"
              onClick={() => alert(
                'Society cleaning is billed at the rate shown for your tower and added to your outstanding balance. ' +
                'Our team calls to collect it by phone — there is no in-app payment or due date. ' +
                'Your car will continue to be cleaned regardless.'
              )}
              style={{
                padding:       '10px 20px',
                background:    'transparent',
                color:          isPaid ? 'color-mix(in srgb, var(--pc-sage-ink) 80%, transparent)' : 'var(--pc-fg-3)',
                border:        `1px solid ${isPaid ? 'color-mix(in srgb, var(--pc-sage-ink) 30%, transparent)' : 'var(--pc-line-strong)'}`,
                borderRadius:   999,
                fontFamily:    'var(--pc-sans)',
                fontSize:       13,
                cursor:        'pointer',
                letterSpacing: '0.04em',
              }}
            >
              How it works
            </button>
          </div>
        </div>

        {/* Transaction history */}
        <div>
          <p style={{
            fontFamily:    'var(--pc-mono)',
            fontSize:       10,
            letterSpacing: '0.1em',
            textTransform: 'uppercase',
            color:         'var(--pc-fg-3)',
            margin:        '0 0 14px',
          }}>
            Activity
          </p>

          {txLoading ? (
            <div style={{
              background:   'var(--pc-card)',
              border:       '1px solid var(--pc-line)',
              borderRadius: 'var(--pc-radius-md)',
              padding:      'var(--pc-space-8)',
              display:      'flex',
              flexDirection:'column',
              gap:           12,
            }}>
              {[140, 180, 110].map((w, i) => (
                <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ height: 13, width: w, background: 'var(--pc-card-hi)', borderRadius: 4, animation: 'pc-pulse 1.6s ease-in-out infinite' }} />
                    <div style={{ height: 10, width: 80, background: 'var(--pc-card-hi)', borderRadius: 4, animation: 'pc-pulse 1.6s ease-in-out infinite' }} />
                  </div>
                  <div style={{ height: 16, width: 60, background: 'var(--pc-card-hi)', borderRadius: 4, animation: 'pc-pulse 1.6s ease-in-out infinite' }} />
                </div>
              ))}
            </div>
          ) : entries.length === 0 ? (
            <div style={{
              background:   'var(--pc-card)',
              border:       '1px solid var(--pc-line)',
              borderRadius: 'var(--pc-radius-md)',
              padding:      'var(--pc-space-12) var(--pc-space-6)',
              textAlign:    'center',
            }}>
              <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--pc-fg-4)', marginBottom: 8 }}>
                [NO TRANSACTIONS YET]
              </p>
              <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, color: 'var(--pc-fg-3)' }}>
                Wash charges will appear here after your first society clean.
              </p>
            </div>
          ) : (
            <div style={{
              background:   'var(--pc-card)',
              border:       '1px solid var(--pc-line)',
              borderRadius: 'var(--pc-radius-md)',
              overflow:     'hidden',
            }}>
              {entries.map((entry, i) => (
                <div
                  key={entry.id}
                  style={{
                    display:       'flex',
                    justifyContent:'space-between',
                    alignItems:    'center',
                    padding:       '14px 20px',
                    borderBottom:   i < entries.length - 1 ? '1px solid var(--pc-line)' : 'none',
                    gap:            16,
                  }}
                >
                  {/* Icon + label */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                    <div style={{
                      width:        32,
                      height:       32,
                      borderRadius: '50%',
                      background:   entry.type === 'payment' ? 'var(--pc-success)' : 'var(--pc-sage)',
                      display:     'flex',
                      alignItems:  'center',
                      justifyContent: 'center',
                      flexShrink:   0,
                      fontSize:     14,
                    }}>
                      {entry.type === 'payment' ? '↓' : '✓'}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, fontWeight: 500, color: 'var(--pc-fg)', margin: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {entry.label}
                      </p>
                      <p style={{ ...monoLabel, marginTop: 3 }}>
                        {entry.date}
                      </p>
                    </div>
                  </div>

                  {/* Amount */}
                  <p style={{
                    fontFamily:  'var(--pc-serif)',
                    fontSize:     18,
                    color:        entry.type === 'payment' ? 'var(--pc-success)' : 'var(--pc-fg)',
                    margin:       0,
                    whiteSpace:  'nowrap',
                    flexShrink:   0,
                  }}>
                    {entry.type === 'payment' ? '−' : '+'}₹{entry.amount.toLocaleString('en-IN')}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
          </>
        )}
      </main>

      <Footer />
    </div>
  );
}
