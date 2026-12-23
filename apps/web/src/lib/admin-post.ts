'use client';

import { auth } from '@pc/firebase';

/** POSTs to a staff API route as the signed-in person; throws with the server's message on failure. */
export async function adminPost<T = Record<string, unknown>>(path: string, body: unknown): Promise<T> {
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token ?? ''}` },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({})) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? 'Request failed. Please try again.');
  return json;
}
