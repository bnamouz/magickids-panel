import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { budgetParentPay, HOME_MOXO_AGOROT, PARENT_CATEGORIES, parentCheckout, parentPayEnabled, parseStage3Amount,
  paymentBase, readStage3Json, setPaymentSession, stage3Phone, STAGE3_HEADERS } from '@/lib/payments/stage3';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const name = z.string().trim().min(2).max(100).refine(v => !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v));
const body = z.object({
  idempotencyKey: z.string().uuid(), category: z.enum(PARENT_CATEGORIES), name, childName: name,
  phone: z.string().max(22), language: z.enum(['he', 'ar', 'en']),
  amount: z.string().max(12).optional(), consent: z.literal(true), website: z.literal(''),
}).strict();
const reply = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: STAGE3_HEADERS });

export async function POST(req: NextRequest) {
  if (req.headers.get('origin') !== req.nextUrl.origin) return reply({ error: 'invalid' }, 403);
  if (!parentPayEnabled()) return reply({ error: 'unavailable' }, 503);
  let parsed: ReturnType<typeof body.safeParse>;
  try { parsed = body.safeParse(await readStage3Json(req, 2000)); }
  catch { return reply({ error: 'invalid' }, 400); }
  if (!parsed.success) return reply({ error: 'invalid' }, 400);
  const { idempotencyKey, category, name, childName, language, phone: rawPhone, amount } = parsed.data;
  const phone = stage3Phone(rawPhone);
  const amountAgorot = category === 'home_moxo' ? HOME_MOXO_AGOROT : parseStage3Amount(amount ?? '');
  if (!phone || !amountAgorot || amountAgorot < 100 || amountAgorot > 500_000 ||
      (category === 'home_moxo' && amount !== undefined)) return reply({ error: 'invalid' }, 400);
  let base: string;
  try {
    if (!await budgetParentPay(req, phone)) return reply({ error: 'rate_limited' }, 429);
    base = paymentBase(req.nextUrl.origin);
  } catch { return reply({ error: 'unavailable' }, 503); }
  try {
    const result = await parentCheckout({ idempotencyKey, category, name, childName, language, phone, amountAgorot }, base);
    if (!result) return reply({ error: 'already_started' }, 409);
    const res = reply({ checkout: result.checkout, statusAvailable: true }, 201);
    setPaymentSession(res, result.link);
    return res;
  } catch {
    // If the call committed and its response was lost, never suggest a new attempt or mint an
    // authenticated session from the client's idempotency key.
    return reply({ error: 'already_started' }, 409);
  }
}
