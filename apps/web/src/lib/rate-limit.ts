import 'server-only';
import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { adminFirestore } from './firebase/admin';

/** Hashed client IP, so raw addresses never land in Firestore. */
export function clientIpKey(req: NextRequest): string {
  const ip = req.headers.get('x-real-ip')
    ?? req.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim()
    ?? 'unknown';
  return createHash('sha256').update(ip).digest('hex').slice(0, 32);
}

/**
 * Fixed-window limiter backed by `apiRateLimits/{bucket}_{key}`. Returns true
 * when the caller is over either limit (the attempt is not counted then).
 */
export async function overRateLimit(
  bucket: string,
  key: string,
  { perMinute, perHour }: { perMinute: number; perHour: number },
): Promise<boolean> {
  const now = Date.now();
  const minute = Math.floor(now / 60_000);
  const hour = Math.floor(now / 3_600_000);
  const ref = adminFirestore().collection('apiRateLimits').doc(`${bucket}_${key}`);
  return adminFirestore().runTransaction(async tx => {
    const prev = (await tx.get(ref)).data();
    const minuteCount = prev?.minute === minute ? (prev.minuteCount as number | undefined) ?? 0 : 0;
    const hourCount = prev?.hour === hour ? (prev.hourCount as number | undefined) ?? 0 : 0;
    if (minuteCount >= perMinute || hourCount >= perHour) return true;
    tx.set(ref, {
      minute, minuteCount: minuteCount + 1,
      hour, hourCount: hourCount + 1,
      expiresAt: new Date((hour + 2) * 3_600_000),
    });
    return false;
  });
}
