// One-time tickets for the database scheduler (pg_cron + pg_net, see docs/scheduler.md and the migration
// 20261211200000_scheduler_tickets.sql). The database creates a random ticket for every scheduled call and keeps only
// its SHA-256; the endpoint consumes the ticket here. There is no shared secret: a ticket is valid once, for one job,
// for a few minutes, and only when it exists in this application's own database.
import { createHash } from 'node:crypto';
import { getSupabaseAdmin } from '@/lib/supabase';

export const SCHEDULER_TICKET = { header: 'x-scheduler-ticket', maxAgeMs: 5 * 60_000 } as const;

type Req = { headers: { get(n: string): string | null } };
type Db = Pick<ReturnType<typeof getSupabaseAdmin>, 'from'>;

export const schedulerTicketHash = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');

/** True only when the request carries an unused, fresh ticket for this job. Consumes it. Any database error → false. */
export async function consumeSchedulerTicket(req: Req, job: string, deps: { db?: () => Db; now?: () => Date } = {}) {
  const token = req.headers.get(SCHEDULER_TICKET.header);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return false;
  const now = (deps.now ?? (() => new Date()))();
  try {
    const u = await (deps.db ?? getSupabaseAdmin)().from('scheduler_tickets')
      .update({ used_at: now.toISOString() })
      .eq('job', job).eq('token_hash', schedulerTicketHash(token)).is('used_at', null)
      .gte('created_at', new Date(now.getTime() - SCHEDULER_TICKET.maxAgeMs).toISOString())
      .select('id');
    return !u.error && u.data?.length === 1;
  } catch { return false; }
}
