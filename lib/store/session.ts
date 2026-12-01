import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextRequest, NextResponse } from 'next/server';
import { storeSecret } from './flags';

/** Order capability: 32 random bytes (base64url, 43 chars) shown only once in the URL fragment; the DB keeps a hash. */
export const ORDER_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const newOrderToken = () => randomBytes(32).toString('base64url');
export const hashOrderToken = (t: string) => createHash('sha256').update('mk-store-order-v1:').update(t).digest('hex');
export const orderUrl = (token: string, lang: string) => `/store/order?lang=${lang}#${token}`;

const COOKIE = '__Host-mk_store_order';
const MAX_AGE = 45 * 86_400;
const SIGNED = /^([0-9a-f-]{36})\.(\d{10})\.([A-Za-z0-9_-]{43})$/;
const mac = (key: string, body: string) => createHmac('sha256', key).update('mk-store-session-v1:').update(body).digest('base64url');

export function setOrderSession(res: NextResponse, orderId: string) {
  const key = storeSecret();
  if (!key) throw Error('unavailable');
  const body = `${orderId}.${Math.floor(Date.now() / 1000) + MAX_AGE}`;
  res.cookies.set(COOKIE, `${body}.${mac(key, body)}`, { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: MAX_AGE });
}
export function orderSession(req: Pick<NextRequest, 'cookies'>): string | null {
  const key = storeSecret();
  const m = SIGNED.exec(req.cookies.get(COOKIE)?.value ?? '');
  if (!key || !m || Number(m[2]) <= Math.floor(Date.now() / 1000)) return null;
  const want = Buffer.from(mac(key, `${m[1]}.${m[2]}`));
  return want.length === m[3].length && timingSafeEqual(want, Buffer.from(m[3])) ? m[1] : null;
}
