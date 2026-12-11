import { NextRequest, NextResponse } from 'next/server';
import { adminAuth, adminFirestore } from '@/lib/firebase/admin';
import { clientIpKey, overRateLimit } from '@/lib/rate-limit';
import { indianMobileDigits } from '@/lib/staff-email';
import { toErrMsg } from '@/lib/api-error';

// One sign-in for every account: the identifier may be an email, a +91 mobile
// number or an admin username. Phone numbers and usernames are mapped to the
// account's email server-side (that lookup needs the Admin SDK), the password
// is checked against Firebase Auth here, and the client gets a custom token.
// The email itself is never returned, so a phone number can't be used to
// discover someone's address.

const BAD_LOGIN = 'Incorrect login or password.';

async function emailFor(identifier: string): Promise<string | null> {
  const id = identifier.trim();
  if (id.includes('@')) return id.toLowerCase();

  const digits = indianMobileDigits(id);
  if (digits) {
    try {
      return (await adminAuth().getUserByPhoneNumber(`+91${digits}`)).email ?? null;
    } catch (e) {
      if ((e as { code?: string }).code === 'auth/user-not-found') return null;
      throw e;
    }
  }

  const snap = await adminFirestore().collection('admins')
    .where('username', '==', id.toLowerCase()).limit(1).get();
  return snap.empty ? null : ((snap.docs[0].data().email as string | undefined) ?? null);
}

export async function POST(req: NextRequest) {
  try {
    const { identifier, password } = await req.json() as { identifier?: unknown; password?: unknown };
    if (typeof identifier !== 'string' || typeof password !== 'string' || !identifier.trim() || !password) {
      return NextResponse.json({ error: BAD_LOGIN }, { status: 401 });
    }

    if (await overRateLimit('password_login', clientIpKey(req), { perMinute: 10, perHour: 60 })) {
      return NextResponse.json({ error: 'Too many attempts. Try again later.' }, { status: 429 });
    }

    const email = await emailFor(identifier);
    if (!email) {
      return NextResponse.json({ error: BAD_LOGIN }, { status: 401 });
    }

    const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
    if (!apiKey) throw new Error('NEXT_PUBLIC_FIREBASE_API_KEY is not configured.');
    const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: false }),
    });
    const data = await res.json().catch(() => ({})) as { localId?: string; error?: { message?: string } };

    if (!res.ok || !data.localId) {
      const code = data.error?.message ?? '';
      if (code.startsWith('USER_DISABLED')) {
        return NextResponse.json({ error: 'This account has been disabled. Contact your manager.' }, { status: 403 });
      }
      if (code.startsWith('TOO_MANY_ATTEMPTS')) {
        return NextResponse.json({ error: 'Too many attempts. Try again later.' }, { status: 429 });
      }
      if (/EMAIL_NOT_FOUND|INVALID_PASSWORD|INVALID_LOGIN_CREDENTIALS|INVALID_EMAIL|MISSING_PASSWORD/.test(code)) {
        return NextResponse.json({ error: BAD_LOGIN }, { status: 401 });
      }
      throw new Error(`Password check failed: ${code || res.status}`);
    }

    const token = await adminAuth().createCustomToken(data.localId);
    return NextResponse.json({ token });
  } catch (err: unknown) {
    console.error('[password-login]', err);
    return NextResponse.json({ error: toErrMsg(err) }, { status: 500 });
  }
}
