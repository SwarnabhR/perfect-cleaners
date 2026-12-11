'use client';

import {
  GoogleAuthProvider, createUserWithEmailAndPassword, sendPasswordResetEmail,
  signInWithCustomToken, signInWithEmailAndPassword, signInWithPopup,
  type UserCredential,
} from 'firebase/auth';
import { auth } from '@pc/firebase';

export const MIN_PASSWORD_LENGTH = 8;

/**
 * Email signs in directly with Firebase; a phone number or admin username is
 * checked by /api/auth/password-login, which answers with a custom token.
 */
export async function signInWithIdentifier(identifier: string, password: string): Promise<UserCredential> {
  const id = identifier.trim();
  if (id.includes('@')) return signInWithEmailAndPassword(auth, id, password);
  const res = await fetch('/api/auth/password-login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: id, password }),
  });
  const json = await res.json().catch(() => ({})) as { token?: string; error?: string };
  if (!res.ok || !json.token) throw new Error(json.error ?? 'Sign-in failed.');
  return signInWithCustomToken(auth, json.token);
}

export const signUpWithEmail = (email: string, password: string) =>
  createUserWithEmailAndPassword(auth, email.trim(), password);

export const signInWithGoogle = () => signInWithPopup(auth, new GoogleAuthProvider());

export const sendReset = (email: string) => sendPasswordResetEmail(auth, email.trim());

/** Short, user-facing message for Firebase Auth and API errors. */
export function authErrorMessage(err: unknown, fallback = 'Sign-in failed. Please try again.'): string {
  const code = (err as { code?: string } | null)?.code ?? '';
  if (/invalid-credential|wrong-password|user-not-found|invalid-email/.test(code)) return 'Incorrect login or password.';
  if (code === 'auth/email-already-in-use') return 'An account with this email already exists. Sign in instead.';
  if (code === 'auth/weak-password') return `Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (code === 'auth/too-many-requests') return 'Too many attempts. Wait a few minutes and try again.';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return '';
  if (code === 'auth/popup-blocked') return 'Your browser blocked the Google window. Allow pop-ups and try again.';
  if (code === 'auth/operation-not-allowed') return 'This sign-in method is not enabled yet.';
  if (code === 'auth/account-exists-with-different-credential') return 'This email already has a password account. Sign in with your password.';
  if (code === 'auth/network-request-failed') return 'No connection. Check your internet and try again.';
  return err instanceof Error && err.message ? err.message : fallback;
}
