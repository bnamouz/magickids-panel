import { getSupabaseAdmin } from '@/lib/supabase';
import { hasReference, verifyByReference } from '@/lib/payments/upay';
import type { UpayPaymentRow } from '@/lib/payments/upay-service';
import { notifyStorePaid } from './notify';

const db = () => getSupabaseAdmin();

/** Called from IPN/return/reconcile after the shared verification. Only store_settle decides; never throws past a
 *  failed notification (that is retried by reconcile through notified_at). */
export async function settleStore(payment: UpayPaymentRow | null) {
  if (!payment || payment.purpose !== 'store_order' || !['paid', 'mismatch'].includes(payment.status)) return;
  const { data, error } = await db().rpc('store_settle', { p_pay: payment.id });
  if (error || data !== true) throw Error('settlement_failed');
  if (payment.status === 'paid' && payment.target_id) await notifyStorePaid(payment.target_id).catch(() => null);
}

/** Fresh authenticated lookup of a paid order: any other successful capture with our reference → review. */
export async function auditPaidStore(payment: UpayPaymentRow, fetchImpl?: typeof fetch) {
  if (payment.purpose !== 'store_order' || payment.status !== 'paid' || !payment.upay_cashierid) return;
  const lookup = await verifyByReference(payment.reference, { fetchImpl });
  if (!lookup.ok) throw Error('audit_lookup_failed');
  const extra = lookup.transactions.filter(t => t.transferstatus === 'S' && t.cashierid !== payment.upay_cashierid
    && hasReference(t.productdescription, payment.reference)).map(t => t.cashierid);
  if (extra.length) {
    const { error } = await db().rpc('store_flag_duplicate', { p_pay: payment.id, p_cashiers: [...new Set(extra)].slice(0, 20) });
    if (error) throw Error('duplicate_record_failed');
  }
}
