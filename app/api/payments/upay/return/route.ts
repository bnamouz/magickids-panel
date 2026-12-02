import { NextRequest, NextResponse } from 'next/server';
import { collectParams, handleCallback } from '@/lib/payments/upay-service';
import { afterCallback } from '@/lib/payments/adhd-card';
import { orderById } from '@/lib/store/orders';
import { orderSession } from '@/lib/store/session';
import { settleStore } from '@/lib/store/settle';
import { isStage3Purpose, paymentLinkForSession, paymentSession, settleStage3 } from '@/lib/payments/stage3';
import { isPlanLink } from '@/lib/therapists/payment-step';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/** Browser return from UPAY's hosted page. A trigger only: we verify with UPAY, then send the browser to a status page. */
export async function GET(req: NextRequest) {
  const params = collectParams(req.nextUrl.searchParams);
  const r = await handleCallback('return', { method: 'GET', contentType: null, params });
  const f = await afterCallback(r.row).catch(() => null);
  await settleStage3(r.row).catch(() => { /* verified result can be settled by reconcile */ });
  await settleStore(r.row).catch(() => { /* same: reconcile settles */ });
  // Store: no token in the URL; the order page reads the __Host- session cookie set at checkout.
  // The status page reads the order from the __Host- session cookie, so only send it there when the cookie is for
  // this very order; otherwise (other order's cookie, none) it is told to ask for the saved order link instead.
  const storeOrder = r.row?.purpose === 'store_order' && r.row.target_id ? await orderById(r.row.target_id).catch(() => null) : null;
  const storeMatch = !!storeOrder && orderSession(req) === storeOrder.id && storeOrder.upay_payment_id === r.row?.id;
  const lang = ['he', 'ar', 'en'].includes(f?.request?.language ?? '') ? f!.request!.language : 'he';
  const session = paymentSession(req);
  const link = r.row && isStage3Purpose(r.row.purpose) && session?.id === r.row.target_id
    ? await paymentLinkForSession(session).catch(() => null) : null;
  // Treatment payment step: back to the parent's personal page, which restores its link from this tab's
  // session storage (nothing personal in the URL; without the stored link it asks to reopen the WhatsApp link).
  const plan = r.row?.purpose === 'payment_link' && r.row.target_id ? await isPlanLink(r.row.target_id).catch(() => false) : false;
  const target = plan ? `/treatment-payment?lang=${link?.language ?? 'he'}&back=1`
    : storeOrder ? `/store/order?lang=${storeOrder.language}${storeMatch ? '' : '&session=other'}`
    : r.row?.purpose === 'test' ? `/admin/upay-test?ref=${encodeURIComponent(r.row.reference)}`
    : r.row?.purpose === 'adhd_payment' && f?.request ? `/book/adhd/paid?ref=${encodeURIComponent(r.row.reference)}&lang=${lang}`
    : link?.upay_payment_id === r.row?.id && link ? `/pay/status?lang=${link.language}${link.source === 'parent' ? '&from=parent' : ''}` : '/';
  const res = NextResponse.redirect(new URL(target, req.nextUrl.origin), 303);
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('Referrer-Policy', 'no-referrer');
  return res;
}
