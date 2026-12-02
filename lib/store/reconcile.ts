import { randomUUID } from 'node:crypto';
import { getSupabaseAdmin } from '@/lib/supabase';
import { upayConfig } from '@/lib/payments/upay';
import { verifyPayment, type UpayPaymentRow } from '@/lib/payments/upay-service';
import { auditPaidStore, settleStore } from './settle';
import { NOTIFY_BACKOFF_MS, NOTIFY_MAX, notifyStorePaid } from './notify';
import { storeWhatsAppEnabled } from './flags';

const db = () => getSupabaseAdmin();
const PAY = 'upay_payments', LEASE = 'upay-store', DAY = 86_400_000;

/** Own lane and lease (upay-store), bounded per run. Keeps reconciling issued orders even with the store flag off. */
export async function reconcileStore(now = new Date(), fetchImpl?: typeof fetch) {
  const outcome = { checked: 0, errors: 0, locked: false, redacted: 0 };
  const holder = randomUUID();
  const acquired = await db().from('upay_cron_leases').update({ holder, expires_at: new Date(now.getTime() + 90_000).toISOString() })
    .eq('name', LEASE).lt('expires_at', now.toISOString()).select('name');
  if (acquired.error) return { ...outcome, errors: 1 };
  if (!acquired.data?.length) {
    // Deployed before the migration (no lease row): quiet while the store is off, an error once it is on.
    const known = await db().from('upay_cron_leases').select('name').eq('name', LEASE).maybeSingle();
    return { ...outcome, locked: !!known.data, errors: known.error || (!known.data && process.env.UPAY_STORE_ENABLED === '1') ? 1 : 0 };
  }
  try { await batch(outcome, now, fetchImpl); }
  finally {
    const released = await db().from('upay_cron_leases').update({ expires_at: new Date(0).toISOString() }).eq('name', LEASE).eq('holder', holder);
    if (released.error) outcome.errors++;
  }
  return outcome;
}

async function batch(outcome: { checked: number; errors: number; redacted: number }, now: Date, fetchImpl?: typeof fetch) {
  const at = now.toISOString(), back = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const started = Date.now(), safeToRedact: string[] = [];
  const [closed, open, paid] = await Promise.all([
    db().from(PAY).select('*').eq('purpose', 'store_order').in('status', ['paid', 'mismatch']).is('target_settled_at', null)
      .order('settle_checked_at', { nullsFirst: true }).limit(10),
    db().from(PAY).select('*').eq('purpose', 'store_order').in('status', ['created', 'failed']).gt('created_at', back(45 * DAY))
      .or(`store_checked_at.is.null,store_checked_at.lt.${back(5 * 60_000)}`).order('store_checked_at', { nullsFirst: true }).order('created_at').limit(5),
    db().from(PAY).select('*').eq('purpose', 'store_order').eq('status', 'paid').gt('paid_at', back(30 * DAY))
      .or(`store_checked_at.is.null,store_checked_at.lt.${back(20 * 3_600_000)}`).order('store_checked_at', { nullsFirst: true }).order('created_at').limit(3),
  ]);
  if (open.error || paid.error || closed.error) outcome.errors++;
  await Promise.all([
    ...(closed.data ?? []).map(async (p: UpayPaymentRow) => {
      try {
        await db().from(PAY).update({ settle_checked_at: at }).eq('id', p.id).throwOnError();
        await settleStore(p);
      } catch { outcome.errors++; }
    }),
    ...(upayConfig() ? [...open.data ?? [], ...paid.data ?? []] : []).map(async (p: UpayPaymentRow & { store_checked_at: string | null }) => {
      if (Date.now() - started > 5000) return;
      try {
        let claim = db().from(PAY).update({ store_checked_at: at }).eq('id', p.id);
        claim = p.store_checked_at ? claim.eq('store_checked_at', p.store_checked_at) : claim.is('store_checked_at', null);
        const { data, error } = await claim.select('id');
        if (error) throw Error('claim_failed');
        if (!data?.length) return;
        outcome.checked++;
        if (p.status === 'paid') {
          try { await auditPaidStore(p, fetchImpl); }
          catch {
            await db().from(PAY).update({ store_checked_at: back(19 * 3_600_000) }).eq('id', p.id).eq('store_checked_at', at);
            throw Error('audit_lookup_failed');
          }
        } else {
          const checked = await verifyPayment(p, { force: true, now, fetchImpl });
          if (checked.outcome === 'lookup_error') throw Error('lookup_failed');
          await settleStore(checked.row);
          const lookup = checked.row.raw_lookup as { decision?: { reason?: string } } | null;
          if (checked.outcome === 'failed' || (checked.outcome === 'pending' && lookup?.decision?.reason === 'no_transaction')) safeToRedact.push(p.id);
        }
      } catch { outcome.errors++; }
    }),
  ]);
  if (storeWhatsAppEnabled()) await retryConfirmations(outcome, now);
  const redacted = await db().rpc('store_redact_orders', { p_checked: safeToRedact, p_verified_after: at });
  if (redacted.error) outcome.errors++; else outcome.redacted = Number(redacted.data ?? 0);
}

/**
 * Paid confirmations that were not sent (definite failure only; 'unknown'/'sending' set notified_at and are never
 * resent). The queue is keyed on paid_at, not on the current status: a paid order that staff already moved to
 * 'shipped' still gets it. Fair rotation: least recently attempted first, backoff 15 min x attempts, each attempt
 * claimed (compare-and-set) before sending, at most 5. Orders that will never get it are closed explicitly
 * (notify_skipped + audit), so nothing is dropped silently.
 */
export async function retryConfirmations(outcome: { errors: number }, now: Date,
  send: (id: string, opts: { claimed: boolean; now: Date }) => Promise<unknown> = notifyStorePaid) {
  const iso = now.toISOString(), cutoff = new Date(now.getTime() - 2 * DAY).toISOString();
  const open = await db().from('store_orders').select('id,status,paid_at,notify_attempts,notify_last_at')
    .not('paid_at', 'is', null).is('notified_at', null).is('notify_skipped', null)
    .order('notify_last_at', { ascending: true, nullsFirst: true }).order('paid_at').limit(50);
  if (open.error) { outcome.errors++; return; }
  type Row = { id: string; status: string; paid_at: string; notify_attempts: number; notify_last_at: string | null };
  let sent = 0;
  for (const o of (open.data ?? []) as Row[]) {
    const skip = o.notify_attempts >= NOTIFY_MAX ? 'attempts' : !['paid', 'shipped'].includes(o.status) ? 'status'
      : o.paid_at < cutoff ? 'window' : null;
    if (skip) {
      // Audit first: if the audit fails the row stays open and is retried next run (a rare duplicate audit row on
      // a failed close is preferred over a closed row without one).
      const a = await db().from('audit_log').insert({ actor_id: null, actor_type: 'system', action: 'store_paid_confirmation_skipped',
        entity_type: 'store_order', entity_id: o.id, metadata: { reason: skip, attempts: o.notify_attempts, status: o.status } });
      if (a.error) { outcome.errors++; continue; }
      const closed = await db().from('store_orders').update({ notify_skipped: skip }).eq('id', o.id).is('notify_skipped', null).is('notified_at', null).select('id');
      if (closed.error) outcome.errors++;
      continue;
    }
    if (sent >= 5) continue;
    if (o.notify_last_at && Date.parse(o.notify_last_at) > now.getTime() - NOTIFY_BACKOFF_MS * o.notify_attempts) continue;
    const claim = await db().from('store_orders').update({ notify_attempts: o.notify_attempts + 1, notify_last_at: iso })
      .eq('id', o.id).eq('notify_attempts', o.notify_attempts).is('notified_at', null).select('id');
    if (claim.error) { outcome.errors++; continue; }
    if (!claim.data?.length) continue;
    sent++;
    await send(o.id, { claimed: true, now }).catch(() => { outcome.errors++; });
  }
}
