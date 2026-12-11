/**
 * Firebase password sign-in needs an email. Workers are created from a phone
 * number only, so when an admin gives one a password the account gets this
 * placeholder address. Nothing is ever sent to it; the worker signs in with
 * their phone number, which the server maps back to this account.
 */
export const STAFF_EMAIL_DOMAIN = 'staff.perfectcleaners.co.in';

export const staffEmailFor = (uid: string) => `${uid.toLowerCase()}@${STAFF_EMAIL_DOMAIN}`;

/** Normalises "+91 98765 43210", "919876543210" or "9876543210" to 10 digits, or null. */
export function indianMobileDigits(input: string): string | null {
  if (!/^[\d\s+()-]+$/.test(input.trim())) return null;
  const digits = input.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

export const MIN_PASSWORD_LENGTH = 8;
