import { getSupabaseAdmin } from '@/lib/supabase';
import type { UpayPaymentRow } from '@/lib/payments/upay-service';
import { STORE_BUSINESS, STORE_CANCEL_URL, STORE_TERMS_URL } from './business';
import { hashOrderToken, ORDER_TOKEN_RE } from './session';
import { type DeliveryAddress, type OrderPayment, type OrderStatus, type OrderView } from './shared';

export type OrderRow = {
  id: string; number: string; status: Exclude<OrderStatus, 'expired'>; name: string | null; phone: string | null; email: string | null;
  note: string | null; language: 'he' | 'ar' | 'en'; total_agorot: number; shipping_agorot: number;
  ship_city: string | null; ship_street: string | null; ship_unit: string | null; ship_zip: string | null; upay_payment_id: string | null; paid_at: string | null;
  review_reason: string | null; extra_cashiers: string[]; created_at: string; expires_at: string; shipped_at: string | null;
  delivered_at: string | null; cancelled_at: string | null; notified_at: string | null; redacted_at: string | null;
};
export type ItemRow = { product_id: string; name_he: string; qty: number; unit_agorot: number; line_agorot: number;
  brand: string | null; model: string | null; manufacturer: string | null; country_of_origin: string | null; warranty_he: string | null;
  age_months: number | null; under3_warning: boolean; small_parts_warning: boolean };
const db = () => getSupabaseAdmin();

export function viewStatus(o: Pick<OrderRow, 'status' | 'expires_at' | 'review_reason'>, pay: Pick<UpayPaymentRow, 'status'> | null, now = Date.now()): OrderStatus {
  if (o.status === 'awaiting_payment' && (pay?.status === 'mismatch' || o.review_reason)) return 'review';
  if (o.status === 'awaiting_payment' && Date.parse(o.expires_at) <= now && pay?.status !== 'paid') return 'expired';
  return o.status;
}
export function viewPayment(o: Pick<OrderRow, 'status' | 'paid_at' | 'review_reason'>, pay: Pick<UpayPaymentRow, 'status'> | null): OrderPayment {
  if (o.review_reason || pay?.status === 'mismatch') return 'review';
  if (o.paid_at || pay?.status === 'paid') return 'paid';
  if (pay?.status === 'failed') return 'failed';
  return pay ? 'pending' : null;
}
/** See OrderView.can_start_again. An expired order without a fresh no-charge lookup is NOT terminal: a late
 *  capture is still possible and would be settled as review 'late' (manual refund). */
export function canStartAgain(o: Pick<OrderRow, 'status' | 'expires_at' | 'review_reason' | 'paid_at'>,
  pay: Pick<UpayPaymentRow, 'status' | 'raw_lookup' | 'last_verify_at'> | null, now = Date.now()) {
  if (o.status !== 'awaiting_payment' || o.review_reason || o.paid_at || !pay) return false;
  if (pay.status === 'failed') return true;
  if (pay.status !== 'created' || Date.parse(o.expires_at) > now) return false;
  const reason = (pay.raw_lookup as { decision?: { reason?: string } } | null)?.decision?.reason;
  return !!pay.last_verify_at && Date.parse(pay.last_verify_at) > Date.parse(o.expires_at) && (reason === 'no_transaction' || reason === 'declined');
}
export async function orderItems(id: string): Promise<ItemRow[]> {
  const { data, error } = await db().from('store_order_items').select('product_id,name_he,brand,model,manufacturer,country_of_origin,warranty_he,age_months,under3_warning,small_parts_warning,qty,unit_agorot,line_agorot').eq('order_id', id).order('name_he');
  if (error) throw Error('db_read');
  return (data ?? []) as ItemRow[];
}
export async function orderPayment(o: Pick<OrderRow, 'upay_payment_id'>): Promise<UpayPaymentRow | null> {
  if (!o.upay_payment_id) return null;
  const { data, error } = await db().from('upay_payments').select('*').eq('id', o.upay_payment_id).eq('purpose', 'store_order').maybeSingle();
  if (error) throw Error('db_read');
  return data as UpayPaymentRow | null;
}
export async function orderById(id: string): Promise<OrderRow | null> {
  const { data, error } = await db().from('store_orders').select('*').eq('id', id).maybeSingle();
  if (error) throw Error('db_read');
  return data as OrderRow | null;
}
export async function orderByToken(token: string): Promise<OrderRow | null> {
  if (!ORDER_TOKEN_RE.test(token)) return null;
  const { data, error } = await db().from('store_orders').select('*').eq('token_hash', hashOrderToken(token)).maybeSingle();
  if (error) throw Error('db_read');
  return data as OrderRow | null;
}
/** Delivery address of an order; null once redacted. Personal data: only for the order owner and admins. */
export function orderAddress(o: Pick<OrderRow, 'ship_city' | 'ship_street' | 'ship_unit' | 'ship_zip'>): DeliveryAddress | null {
  if (!o.ship_city || !o.ship_street) return null;
  return { city: o.ship_city, street: o.ship_street, unit: o.ship_unit, zip: o.ship_zip };
}
/** Customer view for the order owner (token or order session): no name, phone, email, note, reference or cashier.
 *  Includes the delivery address the owner entered, for the order details document. */
export async function publicOrderView(o: OrderRow): Promise<OrderView> {
  const [items, pay] = await Promise.all([orderItems(o.id), orderPayment(o)]);
  return {
    number: o.number, status: viewStatus(o, pay), payment: viewPayment(o, pay),
    items: items.map(i => ({ name: i.name_he, qty: i.qty, unit_agorot: i.unit_agorot, line_agorot: i.line_agorot, brand: i.brand, model: i.model,
      manufacturer: i.manufacturer, country_of_origin: i.country_of_origin, warranty: i.warranty_he,
      age_months: i.age_months, under3_warning: i.under3_warning, small_parts_warning: i.small_parts_warning })),
    items_agorot: o.total_agorot - o.shipping_agorot, shipping_agorot: o.shipping_agorot, total_agorot: o.total_agorot,
    created_at: o.created_at, paid_at: o.paid_at, address: orderAddress(o),
    business: STORE_BUSINESS, terms_url: STORE_TERMS_URL, cancel_url: STORE_CANCEL_URL,
    can_start_again: canStartAgain(o, pay),
  };
}
