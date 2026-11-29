import { NextRequest, NextResponse } from 'next/server';
import { parentCardEnabled, reconcileAuth, reconcileCardPayments } from '@/lib/payments/adhd-card';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;
/** Every 10 minutes (GitHub Actions, like intake-link-retry): trusted re-check of recent unpaid card payments. */
async function run(req: NextRequest) {
  if (!reconcileAuth(req)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  // Runs while UPAY is configured even if the parent flag was switched off again, so open payments still finish.
  try { return NextResponse.json({ parent_card_enabled: parentCardEnabled(), ...(await reconcileCardPayments()) }, { headers: { 'Cache-Control': 'no-store' } }); }
  catch { return NextResponse.json({ error: 'unavailable' }, { status: 503 }); }
}
export const GET = run;
export const POST = run;
