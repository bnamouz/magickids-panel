import { NextRequest, NextResponse } from 'next/server';
import { collectParams, handleCallback } from '@/lib/payments/upay-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/** Browser return from UPAY's hosted page. A trigger only: we verify with UPAY, then send the browser to a status page. */
export async function GET(req: NextRequest) {
  const params = collectParams(req.nextUrl.searchParams);
  const r = await handleCallback('return', { method: 'GET', contentType: null, params });
  // Phase 1: only the admin test has a status page. Other purposes get theirs in phase 2.
  const target = r.row?.purpose === 'test' ? `/admin/upay-test?ref=${encodeURIComponent(r.row.reference)}` : '/';
  const res = NextResponse.redirect(new URL(target, req.nextUrl.origin), 303);
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('Referrer-Policy', 'no-referrer');
  return res;
}
