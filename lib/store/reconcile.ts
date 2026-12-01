import { randomUUID } from 'node:crypto';
import { getSupabaseAdmin } from '@/lib/supabase';
import { upayConfig } from '@/lib/payments/upay';
import { verifyPayment, type UpayPaymentRow } from '@/lib/payments/upay-service';
import { auditPaidStore, settleStore } from './settle';
import { notifyStorePaid } from './notify';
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
  // Paid orders whose confirmation was lost (definite failure only) get one more try per run.
  if (storeWhatsAppEnabled()) {
    // Rotation: least recently attempted first; each attempt is recorded before sending, at most 5 per order,
    // so a few permanently failing orders cannot starve the rest. Ready orders (staff moved on) still get it.
    const pending = await db().from('store_orders').select('id,notify_attempts').in('status', ['paid', 'ready']).is('notified_at', null)
      .gt('paid_at', back(2 * DAY)).lt('notify_attempts', 5).order('notify_last_at', { ascending: true, nullsFirst: true }).order('paid_at').limit(5);
    if (pending.error) outcome.errors++;
    for (const o of (pending.data ?? []) as { id: string; notify_attempts: number }[]) {
      const claim = await db().from('store_orders').update({ notify_attempts: o.notify_attempts + 1, notify_last_at: now.toISOString() })
        .eq('id', o.id).eq('notify_attempts', o.notify_attempts).is('notified_at', null).select('id');
      if (claim.error) { outcome.errors++; continue; }
      if (!claim.data?.length) continue;
      await notifyStorePaid(o.id).catch(() => { outcome.errors++; });
    }
  }
  const redacted = await db().rpc('store_redact_orders', { p_checked: safeToRedact, p_verified_after: at });
  if (redacted.error) outcome.errors++; else outcome.redacted = Number(redacted.data ?? 0);
}
