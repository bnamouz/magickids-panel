// Personal self-cancellation links for parents. One HMAC domain per record type, all keyed with
// BOOKING_HASH_SECRET (never rotated by this feature):
//   website bookings   cancel-pediatrics:v1:<id> / cancel-adhd:v1:<id>   (lib/booking/server.ts, unchanged)
//   panel appointments cancel-appointment:v1:<id>
//   treatment requests cancel-treatment:v1:<id>
// A token is bound to the record id, not to its time: after a reschedule the same link opens a preview of the
// record's current appointment. The destructive call must echo the start shown in that preview and the claim
// rechecks it atomically ('changed' → the page shows the new time again before anything is cancelled).
import { createHmac, timingSafeEqual } from 'node:crypto';

export type CancelKind = 'appointment' | 'treatment';
import type { CancelLang } from './cancel-copy';
export type { CancelLang } from './cancel-copy';
const BASE = 'https://app.magickidsinstitute.com';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class CancelLinkUnavailable extends Error { constructor() { super('unavailable'); } }

export function cancelToken(kind: CancelKind, id: string) {
  const secret = process.env.BOOKING_HASH_SECRET;
  if (!secret || secret.length < 32) throw new CancelLinkUnavailable();
  if (kind !== 'appointment' && kind !== 'treatment') throw new CancelLinkUnavailable();
  return createHmac('sha256', secret).update(`cancel-${kind}:v1:${id.toLowerCase()}`).digest('hex');
}
/** Timing-safe; false for any malformed input or a missing secret. */
export function validCancelToken(kind: CancelKind, id: string, token: string) {
  if (!UUID.test(id) || !/^[a-f0-9]{64}$/.test(token)) return false;
  let want: string;
  try { want = cancelToken(kind, id); } catch { return false; }
  return timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(want, 'hex'));
}
/** The token travels in the URL fragment only (never sent to the server in the page request, never in logs). */
export function cancelUrl(kind: CancelKind, id: string, lang: CancelLang) {
  return `${BASE}/book/cancel?lang=${lang}#kind=${kind}&id=${id}&token=${cancelToken(kind, id)}`;
}
/** Null when no link can be built (secret missing); callers then keep their contact-only line. */
export function cancelUrlOrNull(kind: CancelKind, id: string, lang: CancelLang) {
  try { return cancelUrl(kind, id, lang); } catch { return null; }
}

export { CANCEL_LINK_BLOCK, CANCEL_LINK_BLOCK_NEW_TIME, cancelBlock } from './cancel-copy';
