import { NextRequest, NextResponse } from 'next/server';
import { reconcileAuth } from '@/lib/payments/adhd-card';
import { consumeSchedulerTicket } from '@/lib/cron/scheduler-ticket';
import { runSchedulerWatchdog, sendWatchdogTestEmail } from '@/lib/cron/scheduler-watchdog';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;
/**
 * Checks that the database scheduler's payment re-check completed successfully in the last 30 minutes
 * (docs/scheduler.md). Healthy → 200. Not healthy → 503 and one e-mail to the owner (at most one per six hours).
 * Callers, each independent of the others: the database itself every 10 minutes (one-time ticket), the GitHub backup
 * workflow (x-reconcile-secret) and a daily Vercel cron (Bearer CRON_SECRET).
 * A ticket for the job 'scheduler-watchdog-test' sends the fixed one-time test e-mail instead. No request input is read.
 */
const noStore = { 'Cache-Control': 'no-store' };
async function run(req: NextRequest) {
  try {
    if (!reconcileAuth(req) && !(await consumeSchedulerTicket(req, 'scheduler-watchdog'))) {
      if (await consumeSchedulerTicket(req, 'scheduler-watchdog-test')) return NextResponse.json({ test: await sendWatchdogTestEmail() }, { headers: noStore });
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
    const out = await runSchedulerWatchdog();
    return NextResponse.json(out, { status: out.healthy ? 200 : 503, headers: noStore });
  } catch { return NextResponse.json({ error: 'unavailable' }, { status: 503 }); }
}
export const GET = run;
export const POST = run;
