import { NextRequest, NextResponse } from 'next/server';
import { parentCardEnabled, reconcileAuth, reconcileCardPayments } from '@/lib/payments/adhd-card';
import { reconcileStage3 } from '@/lib/payments/stage3';
import { reconcileStore } from '@/lib/store/reconcile';
import { consumeSchedulerTicket } from '@/lib/cron/scheduler-ticket';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;
/**
 * Every 10 minutes: trusted re-check of recent card payments. The on-time scheduler is the database (pg_cron + pg_net,
 * docs/scheduler.md), which authenticates with a one-time ticket; the GitHub Actions workflow
 * .github/workflows/upay-reconcile.yml stays as a backup and for manual runs (its own secret). Overlapping runs (any
 * scheduler, manual calls) are skipped by a database lease (upay_cron_leases, 90 s) taken inside
 * reconcileCardPayments; the answer then has locked: true.
 */
async function run(req: NextRequest) {
  if (!reconcileAuth(req) && !(await consumeSchedulerTicket(req, 'upay-reconcile'))) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  // Runs while UPAY is configured even if the parent flag was switched off again, so open payments still finish.
  // Any error inside the run (database or UPAY lookup) answers 502 so the scheduler shows a failed run; the lease
  // could not be taken because of a database error → 503 (an actual overlap answers 200 with locked: true).
  try {
    const [out, stage3, store] = await Promise.all([reconcileCardPayments(), reconcileStage3(), reconcileStore()]);
    return NextResponse.json({ parent_card_enabled: parentCardEnabled(), ...out, stage3, store }, { status: out.errors + stage3.errors + store.errors > 0 ? 502 : 200, headers: { 'Cache-Control': 'no-store' } });
  }
  catch { return NextResponse.json({ error: 'unavailable' }, { status: 503 }); }
}
export const GET = run;
export const POST = run;
