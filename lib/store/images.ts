import { getSupabaseAdmin } from '@/lib/supabase';

/** Product images live in the `store-products` bucket (public read). The bucket is not created by the code or the
 *  migration; until the owner approves and creates it, uploads fail with 'storage_unavailable'. URLs are built
 *  from the path only, so nothing at build time depends on the bucket existing. */
export const STORE_BUCKET = process.env.STORE_PRODUCTS_BUCKET?.trim() || 'store-products';
export const IMAGE_PATH_RE = /^products\/[a-z0-9-]{2,80}\.(jpg|png|webp)$/;
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

export function imageUrl(path: string) {
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(/\/+$/, '');
  return IMAGE_PATH_RE.test(path) && base ? `${base}/storage/v1/object/public/${STORE_BUCKET}/${path}` : null;
}
export const imageUrls = (paths: string[]) => paths.map(imageUrl).filter((u): u is string => !!u);

/** Sniffs the real type from magic bytes; the declared Content-Type is not trusted. */
export function sniffImage(b: Uint8Array): 'jpg' | 'png' | 'webp' | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'webp';
  return null;
}
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const;

export async function storageConfigured() {
  const r = await getSupabaseAdmin().storage.getBucket(STORE_BUCKET).catch(() => ({ data: null, error: true }));
  return !r.error && !!r.data;
}

/** `name` is a slug-like stem (e.g. `<legacy_id>` or `<slug>-<random>`); upsert=false never overwrites a file. */
export async function uploadProductImage(bytes: Uint8Array, name: string) {
  if (!/^[a-z0-9-]{2,80}$/.test(name)) throw Error('invalid_image');
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) throw Error('invalid_image');
  const kind = sniffImage(bytes);
  if (!kind) throw Error('invalid_image');
  const path = `products/${name}.${kind}`;
  const r = await getSupabaseAdmin().storage.from(STORE_BUCKET).upload(path, bytes, { contentType: MIME[kind], upsert: false, cacheControl: '31536000' })
    .catch(() => ({ error: true }));
  if (r.error) throw Error('storage_unavailable');
  return { path, url: imageUrl(path) };
}

/** Compensation for an upload whose audit row could not be written. Best effort; reports whether it was removed. */
export async function removeProductImage(path: string) {
  if (!IMAGE_PATH_RE.test(path)) return false;
  const r = await getSupabaseAdmin().storage.from(STORE_BUCKET).remove([path]).catch(() => ({ error: true }));
  return !r.error;
}
