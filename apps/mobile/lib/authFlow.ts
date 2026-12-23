import AsyncStorage from '@react-native-async-storage/async-storage';
import auth from '@react-native-firebase/auth';
import { router } from 'expo-router';
import {
  GoogleSignin, isErrorWithCode, isSuccessResponse, statusCodes,
} from '@react-native-google-signin/google-signin';
import { showDialog } from '../components/AppDialog';
import { ApiError, fetchJson, NetworkError, WEB_API_URL } from './webApi';
import { cacheRole, KEY_ONBOARDING, KEY_ROLE, KEY_ROLES, resolveRoles } from './role';

export const MIN_PASSWORD_LENGTH = 8;

/** Same rule as the web API (apps/web/src/lib/username.ts). */
export const USERNAME_RE = /^[a-z][a-z0-9._]{2,19}$/;
export const USERNAME_HELP = 'Use 3 to 20 letters, numbers, dots or underscores, starting with a letter.';

const GOOGLE_WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? '';
export const googleSignInAvailable = GOOGLE_WEB_CLIENT_ID.length > 0;

let googleConfigured = false;
function configureGoogle() {
  if (googleConfigured) return;
  GoogleSignin.configure({ webClientId: GOOGLE_WEB_CLIENT_ID });
  googleConfigured = true;
}

/** Thrown for anything the user should see as-is in a dialog. */
export class AuthFlowError extends Error {}

/** Maps Firebase / network errors to short, user-facing sentences. */
export function authErrorMessage(err: unknown): string {
  if (err instanceof AuthFlowError || err instanceof ApiError) return err.message;
  if (err instanceof NetworkError) return 'No connection. Check your internet and try again.';
  const code = (err as { code?: string } | null)?.code ?? '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
    case 'auth/invalid-email':
      return 'Incorrect login or password.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Sign in instead.';
    case 'auth/weak-password':
      return `Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`;
    case 'auth/user-disabled':
      return 'This account has been disabled. Contact your manager.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a few minutes and try again.';
    case 'auth/network-request-failed':
      return 'No connection. Check your internet and try again.';
    case 'auth/credential-already-in-use':
      return 'This Gmail is already used by another account. Choose a different one, or ask your manager for help.';
    case 'auth/provider-already-linked':
      return 'A Gmail account is already linked. Unlink it first.';
    case 'auth/account-exists-with-different-credential':
      return 'This email already has a password account. Sign in with your password.';
    default:
      return (err as Error | null)?.message || 'Something went wrong. Please try again.';
  }
}

/**
 * Email signs in directly with Firebase. A phone number or staff username is
 * checked by the web API, which answers with a custom token: the account's
 * email never reaches the device.
 */
export async function signInWithPassword(identifier: string, password: string) {
  const id = identifier.trim();
  if (id.includes('@')) {
    await auth().signInWithEmailAndPassword(id, password);
    return;
  }

  const res = await fetchJson(`${WEB_API_URL}/api/auth/password-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: id, password }),
  });
  const data = (res.data ?? {}) as { token?: string; error?: string };
  if (!res.ok || !data.token) throw new ApiError(data.error ?? 'Sign-in failed. Please try again.', res.status);
  await auth().signInWithCustomToken(data.token);
}

/** Sends a reset link for email accounts; staff on phone/username ask an admin. */
export async function sendPasswordReset(identifier: string) {
  const id = identifier.trim();
  if (!id.includes('@')) {
    throw new AuthFlowError('Staff: ask your manager to reset your password. Others: enter your email to get a reset link.');
  }
  await auth().sendPasswordResetEmail(id);
}

/** Opens the Google account picker. Null when the user closed it. */
async function pickGoogleCredential() {
  if (!googleSignInAvailable) {
    throw new AuthFlowError('Google sign-in is not set up for this build yet. Use your username or phone and password.');
  }
  configureGoogle();
  try {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    const res = await GoogleSignin.signIn();
    if (!isSuccessResponse(res)) return null;
    const idToken = res.data.idToken;
    if (!idToken) throw new AuthFlowError('Google did not return a sign-in token. Please try again.');
    return auth.GoogleAuthProvider.credential(idToken);
  } catch (err) {
    if (isErrorWithCode(err)) {
      if (err.code === statusCodes.IN_PROGRESS) return null;
      if (err.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) {
        throw new AuthFlowError('Google Play services is not available on this phone.');
      }
      // DEVELOPER_ERROR: the app's SHA-1 or web client ID is not registered in Firebase.
      if (String(err.code) === '10' || err.code === 'DEVELOPER_ERROR') {
        throw new AuthFlowError('Google sign-in is not configured for this app build. Use your username or phone and password.');
      }
    }
    throw err;
  }
}

/** 'new' means this Gmail had no account, so Firebase just made an empty one. */
export async function signInWithGoogle(): Promise<'cancelled' | 'existing' | 'new'> {
  const credential = await pickGoogleCredential();
  if (!credential) return 'cancelled';
  const res = await auth().signInWithCredential(credential);
  return res.additionalUserInfo?.isNewUser ? 'new' : 'existing';
}

/**
 * Removes the empty account a first Google sign-in just made. Left in place it
 * would hold on to the Gmail, and staff could never link it to their own account.
 */
export async function discardNewGoogleAccount() {
  signingOut = true;
  try {
    await auth().currentUser?.delete();
    await GoogleSignin.signOut().catch(() => {});
  } finally {
    setTimeout(() => { signingOut = false; }, 1000);
  }
}

const GOOGLE = 'google.com';

export const linkedGoogleEmail = (): string | null =>
  auth().currentUser?.providerData.find(p => p.providerId === GOOGLE)?.email ?? null;

/** Attaches a Gmail account to the signed-in user. False when the picker was closed. */
export async function linkGoogle(): Promise<boolean> {
  const user = auth().currentUser;
  if (!user) throw new AuthFlowError('You are signed out. Please sign in again.');
  // Forget the last pick, so the person always chooses which Gmail to link.
  if (googleSignInAvailable) {
    configureGoogle();
    await GoogleSignin.signOut().catch(() => {});
  }
  const credential = await pickGoogleCredential();
  if (!credential) return false;
  await user.linkWithCredential(credential);
  await user.reload();
  return true;
}

export async function unlinkGoogle() {
  const user = auth().currentUser;
  if (!user) throw new AuthFlowError('You are signed out. Please sign in again.');
  if (!user.providerData.some(p => p.providerId === 'password')) {
    throw new AuthFlowError('You have no password yet, so Gmail is your only way in. Ask your manager to set a password first.');
  }
  await user.unlink(GOOGLE);
  await user.reload();
}

let signingOut = false;
/** True while the person is signing out themselves, as opposed to their session being ended. */
export const isSigningOut = () => signingOut;

/** Signs out of Firebase and Google, so the next Google sign-in shows the account picker. */
export async function signOutEverywhere() {
  signingOut = true;
  try {
    if (googleSignInAvailable) {
      configureGoogle();
      await GoogleSignin.signOut().catch(() => {});
    }
    await auth().signOut();
    await AsyncStorage.removeItem(KEY_ROLES);
  } finally {
    // Auth listeners can fire a moment after signOut() resolves.
    setTimeout(() => { signingOut = false; }, 1000);
  }
}

/**
 * An admin removed this worker while the app was open. Someone who is also an
 * admin moves to that area; anyone else is signed out.
 */
export async function leaveWorkerArea(uid: string) {
  const roles = await resolveRoles(uid);
  if (roles.includes('worker') || auth().currentUser?.uid !== uid) return;
  if (roles[0] === 'admin') { await routeAfterSignIn(uid); return; }
  await AsyncStorage.multiRemove([KEY_ROLE, KEY_ROLES, KEY_ONBOARDING]);
  await signOutEverywhere();
  router.replace('/(auth)/login');
  showDialog('Access ended', 'You are no longer on the worker team in this app. If this is a mistake, contact your manager.');
}

/** Sign-out question, warning about taps that have not reached the server yet. */
export function signOutMessage(question: string, pending: number): string {
  if (pending === 0) return question;
  return `${question}\n\n${pending} change${pending === 1 ? ' has' : 's have'} not been sent yet. ${pending === 1 ? 'It stays' : 'They stay'} on this phone and will be sent when you sign in here again.`;
}

/**
 * One way in for everyone: the role comes from the signed-in uid —
 * admins/{uid} → admin, workers/{uid} → worker, otherwise customer.
 */
export async function routeAfterSignIn(uid: string) {
  const roles = await resolveRoles(uid);
  const role = roles[0];
  if (role !== 'customer') {
    await cacheRole(role, roles);
    router.replace(role === 'admin' ? '/(admin)/(tabs)' : '/(worker)/(tabs)');
    return;
  }
  const existing = await AsyncStorage.getItem(KEY_ONBOARDING);
  await AsyncStorage.multiSet([[KEY_ROLE, 'customer'], [KEY_ROLES, JSON.stringify(roles)]]);
  router.replace(existing ? '/(customer)/' : '/(onboarding)/name');
}
