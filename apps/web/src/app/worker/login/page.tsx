'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { signInWithCustomToken, signInWithEmailAndPassword } from 'firebase/auth';
import { collection, doc, getDoc, query, where, limit, getDocs } from 'firebase/firestore';
import { auth, db } from '@pc/firebase';
import { safeRedirect } from '@/lib/safe-redirect';
import { toErrMsg } from '@/lib/api-error';
import Icon from '@/components/ui/Icon';

function WorkerLoginContent() {
  const router       = useRouter();
  const searchParams = useSearchParams();
  const redirectTo   = safeRedirect(searchParams.get('from'), '/worker/dashboard');

  const [identifier, setIdentifier] = useState('');
  const [password,   setPassword]   = useState('');
  const [busy,       setBusy]       = useState(false);
  const [error,      setError]      = useState('');

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault();
    if (!identifier.trim() || !password) return;
    setError(''); setBusy(true);
    try {
      const id = identifier.trim();
      if (id.includes('@')) {
        await signInWithEmailAndPassword(auth, id, password);
      } else {
        const res  = await fetch('/api/auth/password-login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: id, password }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? 'Sign-in failed.');
        await signInWithCustomToken(auth, json.token);
      }

      // Must be a registered worker: workers/{uid}, or (older records whose doc
      // id differs from the auth uid) a worker doc carrying this phone number.
      const user = auth.currentUser;
      let isWorker = false;
      if (user) {
        isWorker = (await getDoc(doc(db, 'workers', user.uid))).exists();
        if (!isWorker && user.phoneNumber) {
          const wSnap = await getDocs(query(collection(db, 'workers'), where('phone', '==', user.phoneNumber), limit(1)));
          isWorker = !wSnap.empty;
        }
      }
      if (!isWorker) {
        await auth.signOut();
        setError('This account is not registered as a worker. Contact your manager.');
        setBusy(false);
        return;
      }
      router.replace(redirectTo);
    } catch (err) {
      const code = (err as { code?: string })?.code ?? '';
      setError(/invalid-credential|wrong-password|user-not-found|invalid-email/.test(code)
        ? 'Incorrect login or password.'
        : toErrMsg(err, 'Sign-in failed.'));
      setBusy(false);
    }
  }

  const inp: React.CSSProperties = {
    width: '100%', boxSizing: 'border-box', padding: '12px 14px',
    background: 'var(--pc-card)', border: '1px solid var(--pc-line-strong)',
    borderRadius: 'var(--pc-radius-sm)', color: 'var(--pc-fg)',
    fontFamily: 'var(--pc-sans)', fontSize: 15, outline: 'none',
  };

  return (
    <div style={{
      minHeight: '100vh', background: 'var(--pc-ink)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: '24px 20px',
    }}>
      <div style={{ width: '100%', maxWidth: 380 }}>

        {/* Logo */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 40 }}>
          <div style={{
            width: 36, height: 36, borderRadius: 8,
            background: 'var(--pc-sage)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <Icon name="hard-hat" size={18} color="var(--pc-sage-ink)" />
          </div>
          <div>
            <div style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, fontWeight: 600, color: 'var(--pc-fg)' }}>
              Perfect Cleaners
            </div>
            <div style={{ fontFamily: 'var(--pc-mono)', fontSize: 9, color: 'var(--pc-fg-4)', letterSpacing: '0.12em' }}>
              WORKER PORTAL
            </div>
          </div>
        </div>

        <form onSubmit={handleSignIn}>
          <h1 style={{ fontFamily: 'var(--pc-serif)', fontSize: 28, fontWeight: 400, color: 'var(--pc-fg)', letterSpacing: '-0.02em', margin: '0 0 8px' }}>
            Worker sign in.
          </h1>
          <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', margin: '0 0 28px', lineHeight: 1.6 }}>
            Use your registered mobile number and the password your manager set.
          </p>
          <label style={{ display: 'block', fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--pc-fg-3)', marginBottom: 8 }}>
            Mobile number or email
          </label>
          <input
            type="text" autoComplete="username" placeholder="98765 43210" value={identifier} autoFocus
            onChange={e => { setIdentifier(e.target.value); setError(''); }}
            required style={inp}
          />
          <label style={{ display: 'block', fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--pc-fg-3)', margin: '16px 0 8px' }}>
            Password
          </label>
          <input
            type="password" autoComplete="current-password" value={password}
            onChange={e => { setPassword(e.target.value); setError(''); }}
            required style={inp}
          />
          {error && (
            <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-danger)', marginTop: 8 }}>
              {error}
            </p>
          )}
          <button type="submit" disabled={busy || !identifier.trim() || !password} style={{
            width: '100%', marginTop: 20, padding: '13px 0', borderRadius: 999,
            background: (busy || !identifier.trim() || !password) ? 'var(--pc-warm-3)' : 'var(--pc-warm)',
            color: 'var(--pc-ink)', border: 'none',
            fontFamily: 'var(--pc-sans)', fontSize: 13, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase',
            cursor: (busy || !identifier.trim() || !password) ? 'not-allowed' : 'pointer',
          }}>
            {busy ? 'Signing in…' : 'Sign in →'}
          </button>
          <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 12, color: 'var(--pc-fg-4)', marginTop: 16, textAlign: 'center' }}>
            Forgot your password? Ask your manager to reset it.
          </p>
        </form>
      </div>
    </div>
  );
}

export default function WorkerLoginPage() {
  return (
    <Suspense>
      <WorkerLoginContent />
    </Suspense>
  );
}
