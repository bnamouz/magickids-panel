// MKS store: client-safe constants and types (no server imports). Amounts are integer agorot, VAT included.
export const STORE_LANGS = ['he', 'ar', 'en'] as const;
export type StoreLang = typeof STORE_LANGS[number];
export const storeLang = (v: unknown): StoreLang => (v === 'ar' || v === 'en' ? v : 'he');

export const STORE_CATEGORIES = ['educational', 'sensory', 'fine_motor', 'books', 'games', 'other'] as const;
export type StoreCategory = typeof STORE_CATEGORIES[number];

export const ORDER_STATUSES = ['awaiting_payment', 'paid', 'review', 'cancelled', 'ready', 'collected', 'expired'] as const;
export type OrderStatus = typeof ORDER_STATUSES[number];
export type OrderPayment = 'pending' | 'paid' | 'failed' | 'review' | null;

export const LIMITS = { maxQty: 10, maxLines: 20, maxTotalAgorot: 500_000 } as const;
export const ORDER_NUMBER_RE = /^MKS-\d{6}$/;
export const PICKUP = 'institute_shefaram' as const;

export type PublicProduct = {
  id: string; slug: string; name: string; description: string;
  price_agorot: number; category: StoreCategory; age_label: string | null;
  under3_warning: boolean; in_stock: boolean; images: string[]; demo: boolean;
};
export type OrderView = {
  number: string; status: OrderStatus; payment: OrderPayment;
  items: { name: string; qty: number; unit_agorot: number; line_agorot: number }[];
  total_agorot: number; created_at: string; pickup: typeof PICKUP;
};

export function formatPrice(agorot: number, lang: StoreLang = 'he') {
  const n = new Intl.NumberFormat(lang === 'en' ? 'en-IL' : lang === 'ar' ? 'ar-IL-u-nu-latn' : 'he-IL',
    { minimumFractionDigits: agorot % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(agorot / 100);
  return `₪${n}`;
}
