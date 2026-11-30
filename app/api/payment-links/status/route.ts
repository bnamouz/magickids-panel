import { NextRequest, NextResponse } from 'next/server';
import { budgetStage3, linkedStatus, linkStatus, paymentLinkForSession, paymentSession, STAGE3_HEADERS } from '@/lib/payments/stage3';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const unavailable = { status: 'unavailable', kind: 'link', language: 'he' };
const reply = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: STAGE3_HEADERS });

export async function GET(req: NextRequest) {
  const session = paymentSession(req);
  if (!session) return reply(unavailable, 404);
  try {
    if (!await budgetStage3(req, 'status')) return reply(unavailable, 429);
    const link = await paymentLinkForSession(session);
    if (!link?.upay_payment_id) return reply(unavailable, 404);
    const parentKey = req.headers.get('x-mk-parent-checkout');
    const matchesParentCheckout = link.source === 'parent' && !link.prescription_id &&
      !!parentKey && parentKey.toLowerCase() === link.idempotency_key;
    return reply({ status: linkStatus(link, await linkedStatus(link)),
      kind: link.prescription_id ? 'prescription' : link.source === 'parent' ? 'parent' : 'link', language: link.language,
      ...(matchesParentCheckout ? { matchesParentCheckout: true } : {}) });
  } catch { return reply(unavailable, 503); }
}
