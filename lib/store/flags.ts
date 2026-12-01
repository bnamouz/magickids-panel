import { upayConfig } from '@/lib/payments/upay';
import { storeBusinessReady } from './business';

// All MKS flags default OFF. Nothing here is set by the build; the owner enables them in an approved release.
const secret = () => { const s = process.env.BOOKING_HASH_SECRET ?? ''; return s.length >= 32 ? s : null; };
export const storeSecret = secret;
/** Public store pages and checkout. Off → public pages notFound(), public API 404. Admin pages work regardless.
 *  Hard guard: stays off while any business/pickup detail in lib/store/business.ts is still TODO-OWNER
 *  (identity disclosure s.14ג, receipt, and owner-approved terms), even if UPAY_STORE_ENABLED=1. */
export const storeEnabled = () => process.env.UPAY_STORE_ENABLED === '1' && !!upayConfig() && !!secret() && storeBusinessReady();
/** Customer WhatsApp after a verified payment (text needs owner approval). */
export const storeWhatsAppEnabled = () => process.env.STORE_ORDER_WHATSAPP_ENABLED === '1';
export const STORE_HEADERS = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' };
