import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { paymentBase } from '@/lib/payments/stage3';
import { storeCheckout } from '@/lib/store/checkout';
import { STORE_HEADERS, storeEnabled } from '@/lib/store/flags';
import { addressSchema, BIDI, ilMobile, readStoreJson, sameOrigin } from '@/lib/store/input';
import { budgetStore } from '@/lib/store/rate';
import { setOrderSession } from '@/lib/store/session';
import { LIMITS } from '@/lib/store/shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const text = (min: number, max: number) => z.string().trim().min(min).max(max).refine(v => !BIDI.test(v));
const body = z.object({
  idempotencyKey: z.string().uuid(), lang: z.enum(['he', 'ar', 'en']), name: text(2, 100), phone: z.string().max(22),
  email: z.union([z.literal(''), z.string().trim().max(254).email()]).optional(), note: z.string().trim().max(300).refine(v => !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v)).optional(),
  address: addressSchema, acceptTerms: z.literal(true),
  items: z.array(z.object({ productId: z.string().uuid(), qty: z.number().int() }).strict()).min(1).max(LIMITS.maxLines),
  /** Products + delivery fee as shown in the cart; compared with the server total only. */
  expectedTotalAgorot: z.number().int(),
}).strict();
const reply = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: STORE_HEADERS });

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return reply({ error: 'forbidden' }, 403);
  if (!storeEnabled()) return reply({ error: 'store_disabled' }, 404);
  let raw: unknown;
  try { raw = await readStoreJson(req, 8000); }
  catch (e) { return reply({ error: (e as Error).message === 'body_too_large' ? 'too_large' : 'invalid' }, (e as Error).message === 'body_too_large' ? 413 : 400); }
  const parsed = body.safeParse(raw);
  if (!parsed.success) return reply({ error: 'invalid' }, 400);
  const d = parsed.data, phone = ilMobile(d.phone);
  if (!phone) return reply({ error: 'invalid' }, 400);
  let base: string;
  try {
    if (!await budgetStore(req, 'checkout', phone)) return reply({ error: 'rate_limited' }, 429);
    base = paymentBase(req.nextUrl.origin);
  } catch { return reply({ error: 'unavailable' }, 503); }
  try {
    const r = await storeCheckout({ idempotencyKey: d.idempotencyKey, lang: d.lang, name: d.name, phone, email: d.email || null,
      note: d.note || null, address: { city: d.address.city, street: d.address.street, unit: d.address.unit || null, zip: d.address.zip || null },
      items: d.items, expectedTotalAgorot: d.expectedTotalAgorot }, base);
    if (!r.ok) {
      if (r.error === 'unavailable') return reply({ error: 'unavailable', productIds: r.productIds }, 409);
      if (r.error === 'price_changed') return reply({ error: 'price_changed', total_agorot: r.total_agorot }, 409);
      if (r.error === 'duplicate') return reply({ error: 'duplicate' }, 409);
      return reply({ error: r.error }, r.error === 'limits' ? 422 : 400);
    }
    const res = reply({ order: { number: r.number, items_agorot: r.items_agorot, shipping_agorot: r.shipping_agorot, total_agorot: r.total_agorot }, orderUrl: r.orderUrl, checkout: r.checkout });
    setOrderSession(res, r.orderId);
    return res;
  } catch {
    // The RPC may have committed with a lost response: never invite a retry with a new key from here.
    return reply({ error: 'unavailable' }, 503);
  }
}
