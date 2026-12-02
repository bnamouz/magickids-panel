import { getSupabaseAdmin } from '@/lib/supabase';
import { verifyPayment } from '@/lib/payments/upay-service';
import type { ProductRow } from './catalog';
import { imageUrl, IMAGE_PATH_RE } from './images';
import { orderAddress, orderById, orderItems, orderPayment, viewPayment, viewStatus, type OrderRow } from './orders';
import { openIdNumber } from './pii';
import { auditPaidStore, settleStore } from './settle';

const db = () => getSupabaseAdmin();
/** Editable by staff. legacy_id, ref_* and suggested_price_agorot are written only by the offline import. */
export const PRODUCT_FIELDS = ['slug', 'name_he', 'name_ar', 'name_en', 'description_he', 'description_ar', 'description_en', 'price_agorot',
  'collection', 'category', 'brand', 'model', 'players', 'pieces', 'age_months', 'age_label_he', 'age_label_ar', 'age_label_en',
  'manufacturer', 'country_of_origin', 'warranty_he', 'small_parts_warning', 'active', 'in_stock', 'sort', 'image_paths', 'demo'] as const;
export type ProductInput = Partial<Pick<ProductRow, typeof PRODUCT_FIELDS[number]>>;

export const adminProduct = (r: ProductRow) => {
  const { image_paths, ...rest } = r;
  return { ...rest, images: (image_paths ?? []).map(path => ({ path, url: imageUrl(path) })) };
};
export async function listAdminProducts() {
  const { data, error } = await db().from('store_products').select('*').order('sort').order('created_at').limit(1000);
  if (error) throw Error('db_read');
  return (data as ProductRow[]).map(adminProduct);
}
/** The audit row is written by the table trigger in the same transaction (updated_by = actor). */
export async function saveProduct(actor: string, input: ProductInput, id?: string) {
  if (input.image_paths && input.image_paths.some(p => !IMAGE_PATH_RE.test(p))) return { error: 'invalid' as const };
  const row = { ...input, updated_by: actor, updated_at: new Date().toISOString(), ...(id ? {} : { created_by: actor }) };
  const q = id ? db().from('store_products').update(row).eq('id', id) : db().from('store_products').insert(row);
  const { data, error } = await q.select('*').maybeSingle();
  if (error) {
    if (error.code === '23505') return { error: 'slug_taken' as const };
    const blocked = /store_activation_blocked:([a-z,]+)/.exec(String(error.message ?? ''));
    if (blocked) return { error: 'activation_blocked' as const, missing: blocked[1].split(',') as ('price' | 'stock' | 'age')[] };
    if (error.code === '23514' || error.code === '23502' || error.code === '22P02') return { error: 'invalid' as const };
    throw Error('db_write');
  }
  if (!data) return { error: 'not_found' as const };
  return { product: adminProduct(data as ProductRow) };
}

const LIST = 'id,number,status,total_agorot,shipping_agorot,ship_city,name,phone,created_at,paid_at,review_reason,expires_at,upay_payment_id';
export async function listAdminOrders(f: { status?: string; q?: string }) {
  let q = db().from('store_orders').select(LIST).order('created_at', { ascending: false }).limit(200);
  // 'expired' is virtual: an awaiting_payment order past expires_at (see viewStatus).
  if (f.status === 'expired') q = q.eq('status', 'awaiting_payment').lt('expires_at', new Date().toISOString());
  else if (f.status === 'awaiting_payment') q = q.eq('status', 'awaiting_payment').gte('expires_at', new Date().toISOString());
  else if (f.status && ['paid', 'review', 'cancelled', 'shipped', 'delivered'].includes(f.status)) q = q.eq('status', f.status);
  const term = (f.q ?? '').trim();
  if (/^MKS-\d{6}$/i.test(term)) q = q.eq('number', term.toUpperCase());
  else if (/^\d{4,10}$/.test(term.replace(/\D/g, '')) && term.replace(/\D/g, '').length >= 4) q = q.like('phone', `%${term.replace(/\D/g, '').replace(/^0/, '')}%`);
  const { data, error } = await q;
  if (error) throw Error('db_read');
  const rows = (data ?? []) as unknown as OrderRow[];
  const ids = rows.map(o => o.id), pays = rows.flatMap(o => o.upay_payment_id ? [o.upay_payment_id] : []);
  const [reqs, payRows] = await Promise.all([
    ids.length ? db().from('store_cancel_requests').select('matched_order_id').in('matched_order_id', ids).is('resolved_at', null) : { data: [], error: null },
    pays.length ? db().from('upay_payments').select('id,status').in('id', pays) : { data: [], error: null },
  ]);
  if (reqs.error || payRows.error) throw Error('db_read');
  const open = new Map<string, number>();
  for (const r of (reqs.data ?? []) as { matched_order_id: string }[]) open.set(r.matched_order_id, (open.get(r.matched_order_id) ?? 0) + 1);
  const pay = new Map(((payRows.data ?? []) as { id: string; status: 'created' | 'paid' | 'failed' | 'mismatch' }[]).map(p => [p.id, p]));
  return rows.map(o => {
    const p = o.upay_payment_id ? pay.get(o.upay_payment_id) ?? null : null;
    return { id: o.id, number: o.number, status: viewStatus(o, p), payment: viewPayment(o, p), total_agorot: o.total_agorot, shipping_agorot: o.shipping_agorot, city: o.ship_city, name: o.name, phone: o.phone,
      created_at: o.created_at, paid_at: o.paid_at, review_reason: o.review_reason, open_cancel_requests: open.get(o.id) ?? 0 };
  });
}
export async function adminOrderDetail(id: string) {
  const o = await orderById(id);
  if (!o) return null;
  const [items, pay, reqs] = await Promise.all([orderItems(id), orderPayment(o),
    db().from('store_cancel_requests').select('*').eq('matched_order_id', id).order('created_at', { ascending: false })]);
  if (reqs.error) throw Error('db_read');
  return {
    order: { id: o.id, number: o.number, status: viewStatus(o, pay), payment: viewPayment(o, pay),
      items_agorot: o.total_agorot - o.shipping_agorot, shipping_agorot: o.shipping_agorot, total_agorot: o.total_agorot, address: orderAddress(o), name: o.name,
      phone: o.phone, email: o.email, note: o.note, language: o.language, created_at: o.created_at, paid_at: o.paid_at,
      review_reason: o.review_reason, extra_cashiers: o.extra_cashiers, shipped_at: o.shipped_at, delivered_at: o.delivered_at,
      cancelled_at: o.cancelled_at, redacted_at: o.redacted_at, reference: pay?.reference ?? null, cashier_id: pay?.upay_cashierid ?? null,
      items: items.map(i => ({ product_id: i.product_id, name: i.name_he, qty: i.qty, unit_agorot: i.unit_agorot, line_agorot: i.line_agorot,
        brand: i.brand, model: i.model, manufacturer: i.manufacturer, country_of_origin: i.country_of_origin, warranty: i.warranty_he,
        age_months: i.age_months, under3_warning: i.under3_warning, small_parts_warning: i.small_parts_warning })) },
    cancelRequests: (reqs.data ?? []).map(cancelView),
  };
}
/** The audit row is written first ("recheck requested by"): if it fails nothing else happens. The recheck itself is
 *  the same idempotent verify+settle the IPN/cron already run (provider-driven, no staff-chosen outcome), so a
 *  later failure leaves a recorded request and an unchanged or correctly settled order. */
export async function adminRecheck(id: string, actor: string) {
  const o = await orderById(id);
  if (!o) return null;
  const audit = await db().from('audit_log').insert({ actor_id: actor, actor_type: 'user', action: 'store_order_rechecked', entity_type: 'store_order', entity_id: id, metadata: {} });
  if (audit.error) throw Error('db_write');
  let pay = await orderPayment(o);
  if (pay) {
    if (pay.status === 'paid') await auditPaidStore(pay);
    else if (pay.status !== 'mismatch') {
      const checked = await verifyPayment(pay, { force: true });
      if (checked.outcome === 'lookup_error' || checked.outcome === 'not_configured') throw Error('lookup_failed');
      pay = checked.row;
    }
    await settleStore(pay);
  }
  return adminOrderDetail(id);
}
export async function adminSetStatus(id: string, actor: string, status: 'shipped' | 'delivered' | 'cancelled') {
  const { data, error } = await db().rpc('store_set_status', { p_id: id, p_actor: actor, p_status: status });
  if (error) throw Error('db_write');
  return data as 'ok' | 'not_found' | 'bad_transition';
}
export async function listCancelRequests(openOnly: boolean) {
  let q = db().from('store_cancel_requests').select('*').order('created_at', { ascending: false }).limit(200);
  if (openOnly) q = q.is('resolved_at', null);
  const { data, error } = await q;
  if (error) throw Error('db_read');
  return (data ?? []).map(cancelView);
}
const cancelView = (r: Record<string, unknown>) => {
  const { id_number_enc, ...rest } = r;
  return { ...rest, id_number: openIdNumber((id_number_enc as string | null) ?? null) };
};
export async function resolveCancelRequest(id: string, actor: string, note: string | null) {
  const { data, error } = await db().rpc('store_resolve_cancel', { p_id: id, p_actor: actor, p_note: note ?? '' });
  if (error) throw Error('db_write');
  if (!data) return null;
  const r = await db().from('store_cancel_requests').select('*').eq('id', id).maybeSingle();
  return r.data ? cancelView(r.data) : null;
}
