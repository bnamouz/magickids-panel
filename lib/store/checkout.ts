import { getSupabaseAdmin } from '@/lib/supabase';
import { newPaymentReference } from '@/lib/payments/upay';
import { hostedForm } from '@/lib/payments/upay-service';
import { hashOrderToken, newOrderToken, orderUrl } from './session';
import { LIMITS, type StoreLang } from './shared';

export type CheckoutInput = {
  idempotencyKey: string; lang: StoreLang; name: string; phone: string; email: string | null; note: string | null;
  items: { productId: string; qty: number }[]; expectedTotalAgorot: number;
};
export type CheckoutResult =
  | { ok: true; orderId: string; number: string; total_agorot: number; token: string; orderUrl: string; checkout: ReturnType<typeof hostedForm> }
  | { ok: false; error: 'invalid' | 'limits' | 'duplicate' }
  | { ok: false; error: 'unavailable'; productIds: string[] }
  | { ok: false; error: 'price_changed'; total_agorot: number };

/** The amount always comes from store_checkout (SQL, DB prices). The expected total is only compared: the RPC
 *  raises before inserting anything, so a changed price never leaves an unpaid order or a hosted form behind. */
export async function storeCheckout(i: CheckoutInput, baseUrl: string): Promise<CheckoutResult> {
  if (!i.items.length || i.items.length > LIMITS.maxLines || i.items.some(x => x.qty < 1 || x.qty > LIMITS.maxQty)) return { ok: false, error: 'limits' };
  if (new Set(i.items.map(x => x.productId)).size !== i.items.length) return { ok: false, error: 'invalid' };
  if (i.expectedTotalAgorot < 100 || i.expectedTotalAgorot > LIMITS.maxTotalAgorot) return { ok: false, error: 'limits' };
  const reference = newPaymentReference(), token = newOrderToken();
  // Build the form first (for the total the RPC must confirm) so a local config error never strands an order.
  const checkout = hostedForm({ reference, amount: i.expectedTotalAgorot / 100, description: 'Magic Kids Store',
    baseUrl, lang: i.lang === 'en' ? 'EN' : 'HE' });
  const { data, error } = await getSupabaseAdmin().rpc('store_checkout', {
    p_key: i.idempotencyKey, p_items: i.items, p_name: i.name, p_phone: i.phone, p_email: i.email ?? '', p_note: i.note ?? '',
    p_language: i.lang, p_expected: i.expectedTotalAgorot, p_hash: hashOrderToken(token), p_reference: reference,
  });
  if (error) {
    const msg = String(error.message ?? '');
    if ((error as { code?: string }).code === '23505') return { ok: false, error: 'duplicate' };
    if (msg.startsWith('store_unavailable:')) return { ok: false, error: 'unavailable', productIds: msg.slice(18).split(',').filter(Boolean) };
    if (msg.startsWith('store_price_changed:')) return { ok: false, error: 'price_changed', total_agorot: Number(msg.slice(20)) };
    if (msg.startsWith('store_limits')) return { ok: false, error: 'limits' };
    if (msg.startsWith('store_invalid')) return { ok: false, error: 'invalid' };
    throw Error('checkout_failed');
  }
  const d = data as { id: string; number: string; total_agorot: number };
  if (d.total_agorot !== i.expectedTotalAgorot) throw Error('checkout_failed');
  return { ok: true, orderId: d.id, number: d.number, total_agorot: d.total_agorot, token, orderUrl: orderUrl(token, i.lang), checkout };
}
