import { createHash, randomBytes } from 'node:crypto';

export const newBookingToken = () => randomBytes(24).toString('hex');
export const tokenHash = (t: string) => createHash('sha256').update(`adhd-pay:v1:${t}`).digest('hex');
export const isBookingToken = (t: unknown): t is string => typeof t === 'string' && /^[0-9a-f]{48}$/.test(t);
/** Personal booking links are valid for 14 days from issue; a row without an expiry (issued earlier) never expires. */
export const BOOKING_TOKEN_TTL_DAYS = 14;
export const BOOKING_TOKEN_TTL_MS = BOOKING_TOKEN_TTL_DAYS * 864e5;
export const tokenExpired = (expiresAt: string | null | undefined, now = new Date()) => Boolean(expiresAt) && new Date(expiresAt as string).getTime() <= now.getTime();
