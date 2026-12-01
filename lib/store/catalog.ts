import { getSupabaseAdmin } from '@/lib/supabase';
import { imageUrls } from './images';
import type { PublicProduct, StoreLang } from './shared';

type S = string | null;
export type ProductRow = {
  id: string; slug: string; legacy_id: S; name_he: string; name_ar: S; name_en: S;
  description_he: string; description_ar: S; description_en: S;
  price_agorot: number | null; suggested_price_agorot: number | null; collection: PublicProduct['collection']; category: S;
  brand: S; model: S; players: S; pieces: number | null; age_months: number | null;
  age_label_he: S; age_label_ar: S; age_label_en: S; manufacturer: S; country_of_origin: S; warranty_he: S;
  under3_warning: boolean; small_parts_warning: boolean; active: boolean; in_stock: boolean; sort: number; image_paths: string[]; demo: boolean;
  ref_cost_agorot: number | null; ref_shop: S; ref_url: S; ref_checked_at: S;
  created_at: string; updated_at: string;
};
/** Never select ref_*, suggested_price_agorot or legacy_id for public use. */
const PUBLIC_COLUMNS = 'id,slug,name_he,name_ar,name_en,description_he,description_ar,description_en,price_agorot,collection,category,brand,model,players,pieces,age_months,age_label_he,age_label_ar,age_label_en,manufacturer,country_of_origin,warranty_he,under3_warning,small_parts_warning,in_stock,image_paths,demo';
type PublicRow = Pick<ProductRow, 'id' | 'slug' | 'name_he' | 'name_ar' | 'name_en' | 'description_he' | 'description_ar' | 'description_en' | 'price_agorot'
  | 'collection' | 'category' | 'brand' | 'model' | 'players' | 'pieces' | 'age_months' | 'age_label_he' | 'age_label_ar' | 'age_label_en'
  | 'manufacturer' | 'country_of_origin' | 'warranty_he' | 'under3_warning' | 'small_parts_warning' | 'in_stock' | 'image_paths' | 'demo'>;
const pick = (r: Record<string, unknown>, base: string, lang: StoreLang) =>
  ((lang !== 'he' && r[`${base}_${lang}`]) || r[`${base}_he`] || null) as string | null;

export function toPublic(r: PublicRow, lang: StoreLang): PublicProduct {
  const x = r as unknown as Record<string, unknown>;
  return {
    id: r.id, slug: r.slug, name: pick(x, 'name', lang) ?? r.name_he, description: pick(x, 'description', lang) ?? '',
    price_agorot: r.price_agorot ?? 0, collection: r.collection, category: r.category, brand: r.brand, model: r.model,
    players: r.players, pieces: r.pieces, age_months: r.age_months, age_label: pick(x, 'age_label', lang),
    manufacturer: r.manufacturer, country_of_origin: r.country_of_origin, warranty: r.warranty_he,
    under3_warning: r.under3_warning, small_parts_warning: r.small_parts_warning, in_stock: r.in_stock, images: imageUrls(r.image_paths ?? []), demo: r.demo,
  };
}
// Active products always have a price (DB check), so price_agorot ?? 0 never shows a zero price.
const active = () => getSupabaseAdmin().from('store_products').select(PUBLIC_COLUMNS).eq('active', true).not('price_agorot', 'is', null);

export async function listPublicProducts(lang: StoreLang): Promise<PublicProduct[]> {
  const { data, error } = await active().order('sort').order('created_at').limit(500);
  if (error) throw Error('db_read');
  return (data ?? []).map(r => toPublic(r as never, lang));
}
export async function getPublicProduct(slug: string, lang: StoreLang): Promise<PublicProduct | null> {
  if (!/^[a-z0-9-]{2,60}$/.test(slug)) return null;
  const { data, error } = await active().eq('slug', slug).maybeSingle();
  if (error) throw Error('db_read');
  return data ? toPublic(data as never, lang) : null;
}
export async function publicProductsByIds(ids: string[], lang: StoreLang): Promise<PublicProduct[]> {
  if (!ids.length) return [];
  const { data, error } = await active().in('id', ids).limit(50);
  if (error) throw Error('db_read');
  return (data ?? []).map(r => toPublic(r as never, lang));
}
