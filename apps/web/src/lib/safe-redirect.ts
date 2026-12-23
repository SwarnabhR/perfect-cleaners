/**
 * The page to open after signing in, taken from `?from=`. Only a path on this
 * site is accepted, so a crafted sign-in link can't send someone elsewhere.
 */
export function safeRedirect(from: string | null, fallback: string): string {
  if (!from || !from.startsWith('/')) return fallback;
  try {
    // The URL parser sees through "//host", "/\host" and embedded tabs.
    const base = 'https://local.invalid';
    return new URL(from, base).origin === base ? from : fallback;
  } catch {
    return fallback;
  }
}
