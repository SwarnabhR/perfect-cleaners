'use client';

import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { setPersistence, browserLocalPersistence, type UserCredential } from 'firebase/auth';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import LogoMark from '@/components/ui/LogoMark';
import { auth, db } from '@pc/firebase';
import { useCustomerAuth } from '@/lib/auth/CustomerAuthContext';
import {
  MIN_PASSWORD_LENGTH, authErrorMessage, sendReset, signInWithGoogle, signInWithIdentifier, signUpWithEmail,
} from '@/lib/auth/passwordSignIn';
import { safeRedirect } from '@/lib/safe-redirect';
import { toErrMsg } from '@/lib/api-error';

type Step = 'credentials' | 'profile';
type Mode = 'signin' | 'signup';

// ─── Shared UI atoms ──────────────────────────────────────────────────────────

function FieldLabel({ children }: { children: string }) {
  return (
    <label style={{
      display: 'block',
      fontFamily: 'var(--pc-mono)', fontSize: 10,
      letterSpacing: '0.1em', textTransform: 'uppercase',
      color: 'var(--pc-fg-3)', marginBottom: 8,
    }}>
      {children}
    </label>
  );
}

function ErrorMsg({ msg }: { msg: string }) {
  if (!msg) return null;
  return (
    <p style={{
      fontFamily: 'var(--pc-sans)', fontSize: 13,
      color: 'var(--pc-danger)', marginTop: 8, lineHeight: 1.5,
    }}>
      {msg}
    </p>
  );
}

// ─── Inner component — uses useSearchParams, must be inside Suspense ─────────

function SignInContent() {
  const router       = useRouter();
  const searchParams = useSearchParams();
  const { user, loading } = useCustomerAuth();

  const [step,       setStep]       = useState<Step>('credentials');
  const [mode,       setMode]       = useState<Mode>('signin');
  const [identifier, setIdentifier] = useState('');
  const [password,   setPassword]   = useState('');
  const [phone,      setPhone]      = useState('');
  const [firstName,  setFirstName]  = useState('');
  const [lastName,   setLastName]   = useState('');
  const [busy,       setBusy]       = useState(false);
  const [error,      setError]      = useState('');
  const [notice,     setNotice]     = useState('');
  const [resolving,  setResolving]  = useState(false);

  const redirectTo = safeRedirect(searchParams.get('from'), '/account');

  // Skip login if already signed in (and profile is complete).
  // Gated on `resolving` so this doesn't fire mid-sign-in: the auth-state
  // listener updates `user` before our own getDoc-based profile check below
  // has a chance to set step to 'profile', which would otherwise redirect
  // brand-new customers away before their profile (and Firestore doc) exists.
  useEffect(() => {
    if (!loading && user && step !== 'profile' && !resolving) router.replace(redirectTo);
  }, [user, loading, redirectTo, router, step, resolving]);

  async function run(signIn: () => Promise<UserCredential>) {
    setError(''); setNotice(''); setBusy(true); setResolving(true);
    try {
      await setPersistence(auth, browserLocalPersistence);
      const cred = await signIn();
      const snap = await getDoc(doc(db, 'customers', cred.user.uid));
      if (snap.exists() && snap.data().name && snap.data().phone) {
        router.replace(redirectTo);
      } else {
        const [first = '', ...rest] = (cred.user.displayName ?? '').split(' ');
        setFirstName(first); setLastName(rest.join(' '));
        setPhone((cred.user.phoneNumber ?? '').replace(/^\+91/, ''));
        setBusy(false);
        setStep('profile');
      }
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
    } finally {
      setResolving(false);
    }
  }

  function handleCredentials(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (mode === 'signup' && !identifier.includes('@')) { setError('Enter your email address.'); return; }
    if (mode === 'signup' && password.length < MIN_PASSWORD_LENGTH) { setError(`Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`); return; }
    void run(() => (mode === 'signup' ? signUpWithEmail(identifier, password) : signInWithIdentifier(identifier, password)));
  }

  async function handleForgot() {
    if (!identifier.includes('@')) { setError('Enter your email above to get a reset link.'); return; }
    setError(''); setBusy(true);
    try {
      await sendReset(identifier);
      setNotice(`If an account exists for ${identifier.trim()}, a reset link is on its way.`);
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    const trimFirst = firstName.trim();
    const trimLast  = lastName.trim();
    if (!trimFirst || !trimLast) { setError('Name is required.'); return; }
    if (!/^[6-9]\d{9}$/.test(phone)) { setError('Enter a 10-digit mobile number starting with 6, 7, 8 or 9.'); return; }
    setError(''); setBusy(true);
    try {
      await setDoc(doc(db, 'customers', user.uid), {
        name:  `${trimFirst} ${trimLast}`,
        ...(user.email && { email: user.email }),
        phone: `+91${phone}`,
        vehicles:  [],
        createdAt: serverTimestamp(),
      }, { merge: true });
      router.replace(redirectTo);
    } catch (err) {
      setError(toErrMsg(err, 'Could not save profile. Please try again.'));
      setBusy(false);
    }
  }

  if (loading) return null;

  const inputBase: React.CSSProperties = {
    width: '100%', boxSizing: 'border-box', padding: '12px 14px',
    background: 'var(--pc-card)', border: '1px solid var(--pc-line)',
    borderRadius: 'var(--pc-radius-sm)', color: 'var(--pc-fg)',
    fontFamily: 'var(--pc-sans)', fontSize: 15, outline: 'none',
    transition: 'border-color 0.15s ease',
  };

  const primaryBtn: React.CSSProperties = {
    width: '100%', marginTop: 24, padding: '13px 24px',
    background: busy ? 'var(--pc-warm-3)' : 'var(--pc-warm)',
    color: 'var(--pc-ink)', border: 'none', borderRadius: 999,
    fontFamily: 'var(--pc-sans)', fontSize: 13, fontWeight: 600,
    letterSpacing: '0.06em', textTransform: 'uppercase',
    cursor: busy ? 'not-allowed' : 'pointer',
    transition: 'background 0.15s ease',
  };

  return (
    <main style={{
      minHeight: '100vh', display: 'flex',
      alignItems: 'center', justifyContent: 'center',
      background: 'var(--pc-ink)', padding: '24px 16px',
    }}>
      <div style={{ width: '100%', maxWidth: 400 }}>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 48 }}>
          <LogoMark width={18} height={22} color="var(--pc-fg)" />
          <span style={{
            fontFamily: 'var(--pc-mono)', fontSize: 11,
            letterSpacing: '0.18em', textTransform: 'uppercase', color: 'var(--pc-fg)',
          }}>
            Perfect Cleaners
          </span>
        </div>

        {step === 'credentials' && (
          <form onSubmit={handleCredentials}>
            <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--pc-fg-3)', marginBottom: 12 }}>
              {mode === 'signup' ? '[ACCOUNT] / CREATE' : '[ACCOUNT] / SIGN IN'}
            </p>
            <h1 style={{ fontFamily: 'var(--pc-serif)', fontSize: 32, fontWeight: 400, color: 'var(--pc-fg)', letterSpacing: '-0.02em', lineHeight: 1.05, marginBottom: 10 }}>
              {mode === 'signup' ? 'Create your account.' : 'Sign in.'}
            </h1>
            <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', marginBottom: 28, lineHeight: 1.6 }}>
              {mode === 'signup'
                ? 'Use your email and a password, or continue with Google.'
                : 'Use your email or mobile number and password, or continue with Google.'}
            </p>

            <FieldLabel>{mode === 'signup' ? 'Email address' : 'Email or mobile number'}</FieldLabel>
            <input
              type={mode === 'signup' ? 'email' : 'text'} autoComplete={mode === 'signup' ? 'email' : 'username'}
              placeholder={mode === 'signup' ? 'rahul@example.com' : 'rahul@example.com or 98765 43210'} value={identifier}
              onChange={e => { setIdentifier(e.target.value); setError(''); }}
              required autoFocus
              style={{ ...inputBase, marginBottom: 16 }}
            />
            <FieldLabel>Password</FieldLabel>
            <input
              type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              placeholder={mode === 'signup' ? `At least ${MIN_PASSWORD_LENGTH} characters` : ''} value={password}
              onChange={e => { setPassword(e.target.value); setError(''); }}
              required style={inputBase}
            />
            <ErrorMsg msg={error} />
            {notice && <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-2)', marginTop: 8, lineHeight: 1.5 }}>{notice}</p>}
            <button type="submit" disabled={busy || !identifier.trim() || !password} style={primaryBtn}>
              {busy ? 'Please wait…' : mode === 'signup' ? 'Create Account →' : 'Sign In →'}
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: '20px 0' }}>
              <span style={{ flex: 1, height: 1, background: 'var(--pc-line)' }} />
              <span style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', color: 'var(--pc-fg-4)' }}>OR</span>
              <span style={{ flex: 1, height: 1, background: 'var(--pc-line)' }} />
            </div>
            <button type="button" onClick={() => void run(signInWithGoogle)} disabled={busy} style={{
              width: '100%', padding: '13px 24px', background: 'transparent',
              color: 'var(--pc-fg)', border: '1px solid var(--pc-line-strong)', borderRadius: 999,
              fontFamily: 'var(--pc-sans)', fontSize: 13, fontWeight: 600,
              letterSpacing: '0.06em', textTransform: 'uppercase', cursor: busy ? 'not-allowed' : 'pointer',
            }}>
              Continue with Google
            </button>

            <div style={{ marginTop: 20, textAlign: 'center' }}>
              <button type="button" onClick={() => { setMode(m => (m === 'signin' ? 'signup' : 'signin')); setPassword(''); setError(''); setNotice(''); }} style={{ background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-2)', textDecoration: 'underline', textUnderlineOffset: 3 }}>
                {mode === 'signin' ? 'Create an account' : 'I already have an account'}
              </button>
              {mode === 'signin' && (
                <button type="button" onClick={handleForgot} disabled={busy} style={{ background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-4)', marginLeft: 20, textDecoration: 'underline', textUnderlineOffset: 3 }}>
                  Forgot password
                </button>
              )}
            </div>
          </form>
        )}

        {step === 'profile' && (
          <form onSubmit={handleProfile}>
            <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--pc-fg-3)', marginBottom: 12 }}>
              [ACCOUNT] / CREATE PROFILE
            </p>
            <h1 style={{ fontFamily: 'var(--pc-serif)', fontSize: 32, fontWeight: 400, color: 'var(--pc-fg)', letterSpacing: '-0.02em', lineHeight: 1.05, marginBottom: 10 }}>
              One last step.
            </h1>
            <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', marginBottom: 28, lineHeight: 1.6 }}>
              Tell us your name and mobile number to complete your account.
            </p>

            <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
              <div style={{ flex: 1 }}>
                <FieldLabel>First name</FieldLabel>
                <input
                  type="text" autoComplete="given-name" autoFocus
                  placeholder="Rahul" value={firstName}
                  onChange={e => { setFirstName(e.target.value); setError(''); }}
                  required style={inputBase}
                />
              </div>
              <div style={{ flex: 1 }}>
                <FieldLabel>Last name</FieldLabel>
                <input
                  type="text" autoComplete="family-name"
                  placeholder="Sharma" value={lastName}
                  onChange={e => { setLastName(e.target.value); setError(''); }}
                  required style={inputBase}
                />
              </div>
            </div>

            <FieldLabel>Mobile number</FieldLabel>
            <div style={{ display: 'flex' }}>
              <span style={{
                display: 'flex', alignItems: 'center',
                padding: '12px 12px 12px 14px',
                background: 'var(--pc-card)',
                border: '1px solid var(--pc-line)', borderRight: 'none',
                borderRadius: 'var(--pc-radius-sm) 0 0 var(--pc-radius-sm)',
                fontFamily: 'var(--pc-mono)', fontSize: 13,
                color: 'var(--pc-fg-3)', userSelect: 'none', flexShrink: 0,
              }}>+91</span>
              <input
                type="tel" inputMode="numeric" maxLength={10} autoComplete="tel-national"
                placeholder="98765 43210" value={phone}
                onChange={e => { setPhone(e.target.value.replace(/\D/g, '')); setError(''); }}
                required
                style={{ ...inputBase, borderRadius: '0 var(--pc-radius-sm) var(--pc-radius-sm) 0', flex: 1 }}
              />
            </div>

            <ErrorMsg msg={error} />
            <button
              type="submit"
              disabled={busy || !firstName.trim() || !lastName.trim() || phone.length < 10}
              style={primaryBtn}
            >
              {busy ? 'Saving…' : 'Create Account →'}
            </button>
          </form>
        )}

        <p style={{ marginTop: 40, fontFamily: 'var(--pc-sans)', fontSize: 12, color: 'var(--pc-fg-4)', textAlign: 'center', lineHeight: 1.6 }}>
          By signing in you agree to our terms of service and privacy policy.
        </p>
      </div>
    </main>
  );
}

// ─── Page export — Suspense required for useSearchParams with Turbopack ───────

export default function SignInPage() {
  return (
    <Suspense>
      <SignInContent />
    </Suspense>
  );
}
