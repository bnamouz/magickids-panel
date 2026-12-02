import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { ADDRESS_LIMITS, ZIP_RE } from './shared';
export { readStage3Json as readStoreJson } from '@/lib/payments/stage3';

const asciiDigits = (t: string) => t.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, c => String(c.charCodeAt(0) & 15));
/** Israeli mobile only (05X-XXXXXXX or +9725XXXXXXXX) → +9725XXXXXXXX. */
export function ilMobile(raw: string) {
  const c = asciiDigits(raw.trim()).replace(/[ ()\-.]/g, '');
  const n = /^05\d{8}$/.test(c) ? `+972${c.slice(1)}` : /^9725\d{8}$/.test(c) ? `+${c}` : c;
  return /^\+9725\d{8}$/.test(n) ? n : null;
}
export const BIDI = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
export const sameOrigin = (req: NextRequest) => req.headers.get('origin') === req.nextUrl.origin;
const addressText = (min: number, max: number) => z.string().trim().min(min).max(max).refine(v => !BIDI.test(v));
/** Delivery address: city and street + house number required; apartment/floor/entrance and a 7-digit postal code
 *  optional. Same control/BIDI filter as the other text fields. Output: trimmed, '' for empty optional fields. */
export const addressSchema = z.object({
  city: addressText(...ADDRESS_LIMITS.city), street: addressText(...ADDRESS_LIMITS.street),
  unit: z.union([z.literal(''), addressText(1, ADDRESS_LIMITS.unit[1])]).optional(),
  zip: z.string().max(12).transform(v => asciiDigits(v).replace(/[\s-]/g, '')).refine(v => v === '' || ZIP_RE.test(v)).optional(),
}).strict();
