'use client';

import { useEffect, useRef, useState } from 'react';
import type { UserCredential } from 'firebase/auth';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db } from '@pc/firebase';
import {
  MIN_PASSWORD_LENGTH, authErrorMessage, sendReset, signInWithGoogle, signInWithIdentifier, signUpWithEmail,
} from '@/lib/auth/passwordSignIn';
import { toErrMsg } from '@/lib/api-error';

// ─── Types ────────────────────────────────────────────────────────────────────

interface AuthBottomSheetProps {
  open:       boolean;
  onClose:    () => void;
  onSuccess?: (uid: string) => void;
  /** Contextual headline shown above the form, e.g. "Sign in to book" */
  heading?:   string;
}

type Step = 'credentials' | 'profile';
type Mode = 'signin' | 'signup';

// ─── Sub-atoms ────────────────────────────────────────────────────────────────

function FieldLabel({ children }: { children: string }) {
  return (
    <label style={{
      display: 'block', fontFamily: 'var(--pc-mono)', fontSize: 10,
      letterSpacing: '0.1em', textTransform: 'uppercase',
      color: 'var(--pc-fg-3)', marginBottom: 8,
    }}>
      {children}
    </label>
  );
}

function Err({ msg }: { msg: string }) {
  if (!msg) return null;
  return <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-danger)', marginTop: 8, lineHeight: 1.5 }}>{msg}</p>;
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function AuthBottomSheet({ open, onClose, onSuccess, heading }: AuthBottomSheetProps) {
  const [step,       setStep]       = useState<Step>('credentials');
  const [mode,       setMode]       = useState<Mode>('signin');
  const [identifier, setIdentifier] = useState('');
  const [password,   setPassword]   = useState('');
  const [phone,      setPhone]      = useState('');
  const [firstName,  setFirstName]  = useState('');
  const [lastName,   setLastName]   = useState('');
  const [uid,        setUid]        = useState('');
  const [busy,       setBusy]       = useState(false);
  const [error,      setError]      = useState('');
  const [notice,     setNotice]     = useState('');
  const [isDesktop,  setIsDesktop]  = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    setIsDesktop(mq.matches);
    const handler = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  // Reset state when sheet opens
  useEffect(() => {
    if (open) {
      setStep('credentials'); setMode('signin'); setIdentifier(''); setPassword(''); setPhone('');
      setFirstName(''); setLastName(''); setUid(''); setError(''); setNotice(''); setBusy(false);
    }
  }, [open]);

  // Body scroll lock while open
  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [open]);

  // Escape key
  useEffect(() => {
    if (!open) return;
    const fn = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, [open, onClose]);

  // New user → collect profile before proceeding
  async function afterSignIn(cred: UserCredential) {
    const snap = await getDoc(doc(db, 'customers', cred.user.uid));
    if (snap.exists() && snap.data().name) {
      onSuccess?.(cred.user.uid);
      onClose();
      return;
    }
    const [first = '', ...rest] = (cred.user.displayName ?? '').split(' ');
    setFirstName(first); setLastName(rest.join(' '));
    setPhone((cred.user.phoneNumber ?? '').replace(/^\+91/, ''));
    setUid(cred.user.uid);
    setBusy(false);
    setStep('profile');
  }

  async function handleCredentials(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (mode === 'signup' && !identifier.includes('@')) { setError('Enter your email address.'); return; }
    if (mode === 'signup' && password.length < MIN_PASSWORD_LENGTH) { setError(`Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`); return; }
    setError(''); setNotice(''); setBusy(true);
    try {
      const cred = mode === 'signup'
        ? await signUpWithEmail(identifier, password)
        : await signInWithIdentifier(identifier, password);
      await afterSignIn(cred);
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
    }
  }

  async function handleGoogle() {
    if (busy) return;
    setError(''); setNotice(''); setBusy(true);
    try {
      await afterSignIn(await signInWithGoogle());
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
    }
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
    if (!uid) return;
    const trimFirst = firstName.trim();
    const trimLast  = lastName.trim();
    if (!trimFirst || !trimLast) { setError('Name is required.'); return; }
    if (!/^[6-9]\d{9}$/.test(phone)) { setError('Enter a 10-digit mobile number starting with 6, 7, 8 or 9.'); return; }
    setError(''); setBusy(true);
    try {
      const email = auth.currentUser?.email;
      await setDoc(doc(db, 'customers', uid), {
        name:      `${trimFirst} ${trimLast}`,
        ...(email && { email }),
        phone:     `+91${phone}`,
        vehicles:  [],
        createdAt: serverTimestamp(),
      }, { merge: true });
      onSuccess?.(uid);
      onClose();
    } catch (err) {
      setError(toErrMsg(err, 'Could not save profile. Please try again.'));
      setBusy(false);
    }
  }

  const inputStyle: React.CSSProperties = {
    width: '100%', boxSizing: 'border-box', padding: '12px 14px',
    background: 'var(--pc-ink-raised)', border: '1px solid var(--pc-line-strong)',
    borderRadius: 'var(--pc-radius-sm)', color: 'var(--pc-fg)',
    fontFamily: 'var(--pc-sans)', fontSize: 15, outline: 'none',
  };

  const primaryBtn: React.CSSProperties = {
    width: '100%', marginTop: 20, padding: '14px 24px',
    background: (busy || (step === 'credentials' && (!identifier.trim() || !password)))
      ? 'var(--pc-warm-3)' : 'var(--pc-warm)',
    color: 'var(--pc-ink)', border: 'none', borderRadius: 999,
    fontFamily: 'var(--pc-sans)', fontSize: 13, fontWeight: 600,
    letterSpacing: '0.06em', textTransform: 'uppercase',
    cursor: 'pointer', transition: 'background 0.15s ease',
  };

  return (
    <>
      {/* Backdrop */}
      <div
        ref={overlayRef}
        onClick={e => { if (e.target === overlayRef.current) onClose(); }}
        style={{
          position: 'fixed', inset: 0, zIndex: 200,
          background: 'rgba(10,9,8,0.72)',
          backdropFilter: 'blur(6px)',
          WebkitBackdropFilter: 'blur(6px)',
          opacity: open ? 1 : 0,
          pointerEvents: open ? 'auto' : 'none',
          transition: 'opacity 0.28s ease',
        }}
        aria-hidden="true"
      />

      {/* Sheet / Modal */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Sign in to continue"
        style={isDesktop ? {
          position: 'fixed',
          top: '50%', left: '50%',
          transform: open ? 'translate(-50%, -50%) scale(1)' : 'translate(-50%, -50%) scale(0.96)',
          zIndex: 201,
          width: 460,
          background: 'var(--pc-ink-raised)',
          border: '1px solid var(--pc-line-strong)',
          borderRadius: 'var(--pc-radius-md)',
          opacity: open ? 1 : 0,
          pointerEvents: open ? 'auto' : 'none',
          transition: 'opacity 0.22s ease, transform 0.22s ease',
          overflowY: 'auto',
          maxHeight: '90dvh',
        } : {
          position: 'fixed', bottom: 0, left: 0, right: 0,
          zIndex: 201,
          background: 'var(--pc-ink-raised)',
          borderTop: '1px solid var(--pc-line-strong)',
          borderRadius: '24px 24px 0 0',
          padding: '0 0 env(safe-area-inset-bottom)',
          transform: open ? 'translateY(0)' : 'translateY(100%)',
          transition: 'transform 0.32s cubic-bezier(0.32, 0.72, 0, 1)',
          maxHeight: '92dvh',
          overflowY: 'auto',
        }}
      >
        {/* Handle — mobile only */}
        {!isDesktop && <div style={{
          width: 40, height: 4, borderRadius: 999,
          background: 'var(--pc-line-strong)',
          margin: '12px auto 0',
        }} />}

        {/* Close button */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          style={{
            position: 'absolute', top: 16, right: 16,
            width: 32, height: 32, borderRadius: '50%',
            background: 'var(--pc-card)',
            border: '1px solid var(--pc-line-strong)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            cursor: 'pointer', color: 'var(--pc-fg-3)',
          }}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="M1 1l10 10M11 1L1 11" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
          </svg>
        </button>

        {/* Content */}
        <div style={{ padding: isDesktop ? '32px 32px 36px' : '20px 24px 32px' }}>
          {/* Heading */}
          <p style={{
            fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em',
            textTransform: 'uppercase', color: 'var(--pc-fg-3)', marginBottom: 10,
          }}>
            {step === 'profile' ? '[ACCOUNT] / CREATE PROFILE' : mode === 'signup' ? '[ACCOUNT] / CREATE' : '[ACCOUNT] / SIGN IN'}
          </p>
          <h2 style={{
            fontFamily: 'var(--pc-serif)', fontSize: 'clamp(22px, 5vw, 30px)',
            fontWeight: 400, color: 'var(--pc-fg)',
            letterSpacing: '-0.02em', lineHeight: 1.1, marginBottom: heading ? 8 : 20,
          }}>
            {step === 'profile' ? 'One last step.' : mode === 'signup' ? 'Create your account.' : 'Sign in.'}
          </h2>
          {heading && step === 'credentials' && (
            <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', marginBottom: 20, lineHeight: 1.5 }}>
              {heading}
            </p>
          )}
          {step === 'profile' && (
            <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', marginBottom: 20, lineHeight: 1.5 }}>
              Tell us your name and mobile number to complete your account.
            </p>
          )}

          {step === 'credentials' && (
            <form onSubmit={handleCredentials}>
              <FieldLabel>{mode === 'signup' ? 'Email address' : 'Email or mobile number'}</FieldLabel>
              <input
                type={mode === 'signup' ? 'email' : 'text'} autoComplete={mode === 'signup' ? 'email' : 'username'} autoFocus
                placeholder={mode === 'signup' ? 'rahul@example.com' : 'rahul@example.com or 98765 43210'} value={identifier}
                onChange={e => { setIdentifier(e.target.value); setError(''); }}
                style={{ ...inputStyle, marginBottom: 16 }}
              />
              <FieldLabel>Password</FieldLabel>
              <input
                type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                placeholder={mode === 'signup' ? `At least ${MIN_PASSWORD_LENGTH} characters` : ''} value={password}
                onChange={e => { setPassword(e.target.value); setError(''); }}
                style={inputStyle}
              />
              <Err msg={error} />
              {notice && <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-2)', marginTop: 8, lineHeight: 1.5 }}>{notice}</p>}
              <button type="submit" disabled={busy || !identifier.trim() || !password} style={primaryBtn}>
                {busy ? 'Please wait…' : mode === 'signup' ? 'Create Account →' : 'Sign In →'}
              </button>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: '18px 0' }}>
                <span style={{ flex: 1, height: 1, background: 'var(--pc-line)' }} />
                <span style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', color: 'var(--pc-fg-4)' }}>OR</span>
                <span style={{ flex: 1, height: 1, background: 'var(--pc-line)' }} />
              </div>
              <button type="button" onClick={handleGoogle} disabled={busy} style={{
                width: '100%', padding: '13px 24px', background: 'transparent',
                color: 'var(--pc-fg)', border: '1px solid var(--pc-line-strong)', borderRadius: 999,
                fontFamily: 'var(--pc-sans)', fontSize: 13, fontWeight: 600,
                letterSpacing: '0.06em', textTransform: 'uppercase', cursor: busy ? 'not-allowed' : 'pointer',
              }}>
                Continue with Google
              </button>
              <div style={{ display: 'flex', justifyContent: 'center', gap: 20, marginTop: 16 }}>
                <button type="button" onClick={() => { setMode(m => (m === 'signin' ? 'signup' : 'signin')); setPassword(''); setError(''); setNotice(''); }} style={{
                  background: 'none', border: 'none', cursor: 'pointer',
                  fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-2)',
                  textDecoration: 'underline', textUnderlineOffset: 3,
                }}>{mode === 'signin' ? 'Create an account' : 'I already have an account'}</button>
                {mode === 'signin' && (
                  <button type="button" onClick={handleForgot} disabled={busy} style={{
                    background: 'none', border: 'none', cursor: 'pointer',
                    fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-4)',
                    textDecoration: 'underline', textUnderlineOffset: 3,
                  }}>Forgot password</button>
                )}
              </div>
            </form>
          )}

          {step === 'profile' && (
            <form onSubmit={handleProfile}>
              <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
                <div style={{ flex: 1 }}>
                  <FieldLabel>First name</FieldLabel>
                  <input
                    type="text" autoComplete="given-name" autoFocus
                    placeholder="Rahul" value={firstName}
                    onChange={e => { setFirstName(e.target.value); setError(''); }}
                    required style={inputStyle}
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <FieldLabel>Last name</FieldLabel>
                  <input
                    type="text" autoComplete="family-name"
                    placeholder="Sharma" value={lastName}
                    onChange={e => { setLastName(e.target.value); setError(''); }}
                    required style={inputStyle}
                  />
                </div>
              </div>
              <FieldLabel>Mobile number</FieldLabel>
              <div style={{ display: 'flex' }}>
                <span style={{
                  display: 'flex', alignItems: 'center',
                  padding: '12px 12px 12px 14px',
                  background: 'var(--pc-ink-raised)',
                  border: '1px solid var(--pc-line-strong)', borderRight: 'none',
                  borderRadius: 'var(--pc-radius-sm) 0 0 var(--pc-radius-sm)',
                  fontFamily: 'var(--pc-mono)', fontSize: 13,
                  color: 'var(--pc-fg-3)', flexShrink: 0, userSelect: 'none',
                }}>+91</span>
                <input
                  type="tel" inputMode="numeric" maxLength={10} autoComplete="tel-national"
                  placeholder="98765 43210" value={phone}
                  onChange={e => { setPhone(e.target.value.replace(/\D/g, '')); setError(''); }}
                  style={{ ...inputStyle, borderRadius: '0 var(--pc-radius-sm) var(--pc-radius-sm) 0', flex: 1 }}
                />
              </div>
              <Err msg={error} />
              <button
                type="submit"
                disabled={busy || !firstName.trim() || !lastName.trim() || phone.length < 10}
                style={primaryBtn}
              >
                {busy ? 'Saving…' : 'Create Account →'}
              </button>
            </form>
          )}
        </div>
      </div>
    </>
  );
}
