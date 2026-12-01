import { getSupabaseAdmin } from '@/lib/supabase';
import { sealIdNumber } from './pii';
import type { StoreLang } from './shared';

/** Records a "ביטול עסקה" request for staff. It never changes the order, refunds or sends anything. The caller
 *  answers the same way whether or not the number+phone matched, so the form cannot be used to probe orders. */
export async function recordCancelRequest(i: { orderNumber: string; name: string; idNumber: string; phone: string; reason: string | null; lang: StoreLang }) {
  const db = getSupabaseAdmin();
  const match = await db.from('store_orders').select('id').eq('number', i.orderNumber).eq('phone', i.phone).maybeSingle();
  if (match.error) throw Error('db_read');
  const { error } = await db.from('store_cancel_requests').insert({
    order_number: i.orderNumber, name: i.name, id_number_enc: sealIdNumber(i.idNumber), phone: i.phone, reason: i.reason, language: i.lang, matched_order_id: match.data?.id ?? null,
  });
  if (error) throw Error('db_write');
}
