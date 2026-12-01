import type { NextRequest } from 'next/server';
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
