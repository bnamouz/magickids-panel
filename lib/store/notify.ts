import { getSupabaseAdmin } from '@/lib/supabase';
import { notifyOnce } from '@/lib/moxo/notification';
import { storeWhatsAppEnabled } from './flags';
import { formatPrice } from './shared';
import { STORE_BUSINESS } from './business';

/** DRAFT wording — requires owner approval before STORE_ORDER_WHATSAPP_ENABLED is turned on. */
export function storePaidMessage(o: { number: string; total_agorot: number; language: 'he' | 'ar' | 'en' }) {
  const n = o.number;
  const total = formatPrice(o.total_agorot, o.language);
  const phone = STORE_BUSINESS.phone.value;
  // Delivery only: no promised date (the delivery time is an owner detail shown in the order document).
  if (o.language === 'ar') return `مرحبًا، تم التحقق من دفع الطلب ${n} بمبلغ ${total}، شاملًا ضريبة القيمة المضافة ورسوم التوصيل. سيُرسَل الطلب إلى العنوان الذي أدخلتموه. لإلغاء المعاملة: ${phone} أو نموذج إلغاء المعاملة في الموقع.`;
  if (o.language === 'en') return `Hello, payment for order ${n} of ${total}, including VAT and the delivery fee, has been verified. The order will be sent to the address you entered. To cancel the purchase: ${phone} or the cancellation form on the site.`;
  return `שלום, התשלום על הזמנה ${n} בסך ${total}, כולל מע״מ ודמי משלוח, אומת. ההזמנה תישלח לכתובת שמסרתם. לביטול עסקה: ${phone} או טופס ביטול עסקה באתר.`;
}

/**
 * Off by default. One send per order (notifyOnce key + notified_at). Only for paid/shipped orders; never for
 * review/cancelled, never once the queue closed it (notify_skipped) or after 5 attempts. Every call claims an
 * attempt (compare-and-set on notify_attempts) unless the caller already did (`claimed`), so the direct path after
 * settlement (IPN/return, also on replays) shares the same counter and 15 min x attempts backoff as the cron retry.
 */
export async function notifyStorePaid(orderId: string, opts: { claimed?: boolean; now?: Date } = {}) {
  if (!storeWhatsAppEnabled()) return 'disabled';
  const db = getSupabaseAdmin(), now = opts.now ?? new Date();
  const { data: o, error } = await db.from('store_orders')
    .select('id,number,total_agorot,language,phone,status,notified_at,notify_skipped,notify_attempts,notify_last_at').eq('id', orderId).maybeSingle();
  if (error || !o || !['paid', 'shipped'].includes(o.status) || o.notified_at || o.notify_skipped || !o.phone) return 'skipped';
  if (!opts.claimed) {
    if (o.notify_attempts >= NOTIFY_MAX) return 'skipped';
    if (o.notify_last_at && Date.parse(o.notify_last_at) > now.getTime() - NOTIFY_BACKOFF_MS * o.notify_attempts) return 'skipped';
    const claim = await db.from('store_orders').update({ notify_attempts: o.notify_attempts + 1, notify_last_at: now.toISOString() })
      .eq('id', o.id).eq('notify_attempts', o.notify_attempts).is('notified_at', null).is('notify_skipped', null).select('id');
    if (claim.error || !claim.data?.length) return 'skipped';
  }
  const r = await notifyOnce(`store-paid:${o.id}`, o.phone, storePaidMessage(o), { sender: 'institute' });
  // 'unknown'/'sending' are never retried automatically (notifyOnce contract); 'failed' may retry via reconcile.
  if (r === 'accepted' || r === 'unknown' || r === 'sending') await db.from('store_orders').update({ notified_at: new Date().toISOString() }).eq('id', o.id).is('notified_at', null);
  return r;
}
export const NOTIFY_MAX = 5, NOTIFY_BACKOFF_MS = 15 * 60_000;
