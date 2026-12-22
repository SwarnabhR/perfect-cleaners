import auth from '@react-native-firebase/auth';

export const WEB_API_URL = process.env.EXPO_PUBLIC_WEB_API_URL ?? 'https://perfectcleaners.co.in';

/** Long enough for the slower admin routes; car taps pass their own, shorter limit. */
const DEFAULT_TIMEOUT_MS = 20_000;

/** No answer from the server (offline / DNS / timeout). Safe to queue and replay later. */
export class NetworkError extends Error {
  /** The request went out and only the answer is missing, so it may have been applied. */
  maybeSent: boolean;
  constructor(message = 'No connection to the server. Check your internet and try again.', maybeSent = false) {
    super(message);
    this.name = 'NetworkError';
    this.maybeSent = maybeSent;
  }
}

/** The server answered with a non-2xx status. */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** React Native's fetch and token refresh never give up on a dead link by themselves. */
function withTimeout<T>(work: Promise<T>, ms: number, onTimeout?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { onTimeout?.(); reject(new NetworkError()); }, ms);
    work.then(
      v => { clearTimeout(timer); resolve(v); },
      e => { clearTimeout(timer); reject(e); },
    );
  });
}

/**
 * fetch + JSON body within one time limit. Rejects with NetworkError when no
 * complete answer arrives; an answer of any status resolves.
 */
export async function fetchJson(
  url: string, init: RequestInit, timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const controller = new AbortController();
  let timedOut = false;
  const request = (async () => {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let data: unknown = {};
    try { data = JSON.parse(text); } catch { /* an HTML error page; the status says enough */ }
    return { ok: res.ok, status: res.status, data };
  })();
  try {
    return await withTimeout(request, timeoutMs, () => { timedOut = true; controller.abort(); });
  } catch {
    throw new NetworkError(undefined, timedOut);
  }
}

/**
 * POSTs JSON to an authenticated web admin endpoint.
 *
 * `opId` identifies one tap (sent as `X-Op-Id`) and stays the same when it is
 * resent, so the server can recognise a copy of something it already did.
 *
 * Throws `NetworkError` when no answer came back and `ApiError` for a non-2xx
 * response, so callers — and the outbox — can tell the two apart.
 */
export async function adminPost<T = Record<string, unknown>>(
  path: string,
  body: unknown,
  { opId, timeoutMs = DEFAULT_TIMEOUT_MS }: { opId?: string; timeoutMs?: number } = {},
): Promise<T> {
  const user = auth().currentUser;
  if (!user) throw new ApiError('You are signed out. Please sign in again.', 401);
  // The sign-in itself lives on the phone and survives having no signal; only
  // the hourly ID token needs the network to refresh. Anything other than a
  // definite "this session is over" counts as a network failure, so the action
  // is queued, never lost.
  let token: string;
  try {
    token = await withTimeout(user.getIdToken(), timeoutMs);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code ?? '';
    if (['auth/user-token-expired', 'auth/user-disabled', 'auth/user-not-found', 'auth/invalid-user-token'].includes(code)) {
      // Signing out here is what sends the person to the login screen (see
      // SessionGuard); their unsent taps stay on the phone until they return.
      void auth().signOut().catch(() => {});
      throw new ApiError('Your sign-in has ended. Please sign in again.', 401);
    }
    throw new NetworkError();
  }

  const res = await fetchJson(`${WEB_API_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(opId ? { 'X-Op-Id': opId } : {}),
    },
    body: JSON.stringify(body),
  }, timeoutMs);

  const data = (res.data ?? {}) as { error?: string };
  if (!res.ok) {
    // A replay that hits an already-applied guard is a success, not a failure:
    // record-payment returns 409 ALREADY_SETTLED when the due is already paid.
    // Treat exactly that as applied so the outbox drops it instead of retrying.
    if (res.status === 409 && data.error === 'ALREADY_SETTLED') return data as T;
    throw new ApiError(data.error ?? 'Request failed.', res.status);
  }
  return data as T;
}
