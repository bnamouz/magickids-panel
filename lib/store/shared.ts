// MKS store: client-safe constants and types (no server imports). Amounts are integer agorot, VAT included.
export const STORE_LANGS = ['he', 'ar', 'en'] as const;
export type StoreLang = typeof STORE_LANGS[number];
export const storeLang = (v: unknown): StoreLang => (v === 'ar' || v === 'en' ? v : 'he');

/** Collections from the legacy MKS catalog; `category` is free Hebrew text inside a collection (filter by value). */
export const STORE_COLLECTIONS = ['adhd', 'games', 'baby'] as const;
export type StoreCollection = typeof STORE_COLLECTIONS[number];

export const ORDER_STATUSES = ['awaiting_payment', 'paid', 'review', 'cancelled', 'ready', 'collected', 'expired'] as const;
export type OrderStatus = typeof ORDER_STATUSES[number];
export type OrderPayment = 'pending' | 'paid' | 'failed' | 'review' | null;

export const LIMITS = { maxQty: 10, maxLines: 20, maxTotalAgorot: 500_000 } as const;
export const ORDER_NUMBER_RE = /^MKS-\d{6}$/;
export const PICKUP = 'institute_shefaram' as const;

export type PublicProduct = {
  id: string; slug: string; name: string; description: string;      // localized, fallback he
  price_agorot: number; collection: StoreCollection; category: string | null;   // category is Hebrew text
  brand: string | null; model: string | null; players: string | null; pieces: number | null;
  age_months: number | null; age_label: string | null;               // localized, fallback he
  manufacturer: string | null; country_of_origin: string | null; warranty: string | null;  // null = not entered
  /** "Not intended for children under 3" (age 3+). */ under3_warning: boolean;
  /** Staff confirmed small parts: show the choking-hazard line. */ small_parts_warning: boolean; in_stock: boolean; images: string[]; demo: boolean;
};
/** Business/pickup details from lib/store/business.ts. A value with todo=true is a placeholder (TODO-OWNER). */
export type BusinessField = { value: string; todo: boolean };
/** A business detail shown in the page language. */
export type LocalizedBusinessField = { he: BusinessField; ar: BusinessField; en: BusinessField };
export type StoreBusiness = {
  name: BusinessField; legal_name: BusinessField; business_number: BusinessField; address: LocalizedBusinessField;
  phone: BusinessField; whatsapp: BusinessField; email: BusinessField;
  pickup: LocalizedBusinessField; pickup_hours: LocalizedBusinessField;
  /** Who issues the receipt/tax invoice. */
  receipt: LocalizedBusinessField;
  /** Owner approved the terms and cancellation policy texts (value is a version/date). */
  terms_approved: BusinessField;
};
export type OrderItemView = {
  name: string; qty: number; unit_agorot: number; line_agorot: number;
  brand: string | null; model: string | null; manufacturer: string | null; country_of_origin: string | null; warranty: string | null;
  age_months: number | null; under3_warning: boolean; small_parts_warning: boolean;
};
/** Status page = order details document (s.14ג(ב)): business, items with details, price incl. VAT, terms links. */
export type OrderView = {
  number: string; status: OrderStatus; payment: OrderPayment; items: OrderItemView[];
  total_agorot: number; created_at: string; paid_at: string | null; pickup: typeof PICKUP;
  business: StoreBusiness; terms_url: string; cancel_url: string;
  /** Server decision: a new order may be offered only when this attempt is known not to have charged
   *  (payment failed, or expired and a lookup after expiry found no transaction / a decline). Never for
   *  pending, unknown or review. */
  can_start_again: boolean;
};

export function formatPrice(agorot: number, lang: StoreLang = 'he') {
  const n = new Intl.NumberFormat(lang === 'en' ? 'en-IL' : lang === 'ar' ? 'ar-IL-u-nu-latn' : 'he-IL',
    { minimumFractionDigits: agorot % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(agorot / 100);
  return `₪${n}`;
}
