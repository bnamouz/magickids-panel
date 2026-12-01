import { getSupabaseAdmin } from '@/lib/supabase';
import { notifyOnce } from '@/lib/moxo/notification';
import { storeWhatsAppEnabled } from './flags';
import { formatPrice } from './shared';

/** DRAFT wording — requires owner approval before STORE_ORDER_WHATSAPP_ENABLED is turned on. */
export function storePaidMessage(o: { number: string; total_agorot: number; language: 'he' | 'ar' | 'en' }) {
  const total = formatPrice(o.total_agorot, o.language);
  if (o.language === 'ar') return `شكرًا! وصلنا الدفع للطلب ${o.number} (${total} شامل ض.ق.م). رح نبعتلكم رسالة لما يكون الطلب جاهز للاستلام من المعهد في شفاعمرو.`;
  if (o.language === 'en') return `Thank you. We received the payment for order ${o.number} (${total} incl. VAT). We will message you when it is ready for pickup at the institute in Shefa-'Amr.`;
  return `תודה! התשלום על הזמנה ${o.number} (${total} כולל מע״מ) התקבל. נעדכן בהודעה כשההזמנה תהיה מוכנה לאיסוף מהמכון בשפרעם.`;
}

/** Off by default. One send per order (notifyOnce key + notified_at). Only for paid/ready orders; never for review/cancelled. */
export async function notifyStorePaid(orderId: string) {
  if (!storeWhatsAppEnabled()) return 'disabled';
  const db = getSupabaseAdmin();
  const { data: o, error } = await db.from('store_orders').select('id,number,total_agorot,language,phone,status,notified_at').eq('id', orderId).maybeSingle();
  if (error || !o || !['paid', 'ready'].includes(o.status) || o.notified_at || !o.phone) return 'skipped';
  const r = await notifyOnce(`store-paid:${o.id}`, o.phone, storePaidMessage(o), { sender: 'institute' });
  // 'unknown'/'sending' are never retried automatically (notifyOnce contract); 'failed' may retry via reconcile.
  if (r === 'accepted' || r === 'unknown' || r === 'sending') await db.from('store_orders').update({ notified_at: new Date().toISOString() }).eq('id', o.id).is('notified_at', null);
  return r;
}
