import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { budgetStage3, linkCheckout, linkedStatus, linkStatus, paymentBase, paymentLinkByToken,
  paymentLinksEnabled, readStage3Json, setPaymentSession, STAGE3_HEADERS } from '@/lib/payments/stage3';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const input = z.object({ action: z.enum(['view', 'checkout']), token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
const reply = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: STAGE3_HEADERS });

export async function POST(req: NextRequest) {
  if (req.headers.get('origin') !== req.nextUrl.origin) return reply({ status: 'unavailable' }, 403);
  let parsed: ReturnType<typeof input.safeParse>;
  try { parsed = input.safeParse(await readStage3Json(req, 512)); } catch (e) { return reply({ status: 'unavailable' },
    e instanceof Error && e.message === 'body_too_large' ? 413 : 400); }
  if (!parsed.success) return reply({ status: 'unavailable' }, 400);
  const { action, token } = parsed.data;
  try {
    if (!await budgetStage3(req, action)) return reply({ status: 'unavailable' }, 429);
    const link = await paymentLinkByToken(token);
    if (!link) return reply({ status: 'unavailable' }, 404);
    const details = { amount: link.amount_agorot / 100, language: link.language };
    const status = linkStatus(link, await linkedStatus(link));
    if (action === 'view' || status !== 'open') {
      const statusAvailable = action === 'checkout' && Boolean(link.upay_payment_id);
      const res = reply({ ...details, status: status === 'open' && !paymentLinksEnabled() ? 'unavailable' : status, statusAvailable });
      if (statusAvailable) setPaymentSession(res, link);
      return res;
    }
    if (!paymentLinksEnabled()) return reply({ ...details, status: 'unavailable' }, 503);
    const checkout = await linkCheckout(link, paymentBase(req.nextUrl.origin));
    if (!checkout) {
      const current = await paymentLinkByToken(token);
      if (!current) return reply({ status: 'unavailable' }, 404);
      const statusAvailable = Boolean(current.upay_payment_id);
      const res = reply({ ...details, status: linkStatus(current, await linkedStatus(current)), statusAvailable }, 409);
      if (statusAvailable) setPaymentSession(res, current);
      return res;
    }
    const res = reply({ ...details, status: 'pending', statusAvailable: true, checkout });
    setPaymentSession(res, link);
    return res;
  } catch { return reply({ status: 'unavailable' }, 503); }
}
