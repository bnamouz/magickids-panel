import { randomBytes } from 'node:crypto';
import { NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { adminReply, storeAdmin } from '@/lib/store/admin-http';
import { MAX_IMAGE_BYTES, removeProductImage, uploadProductImage } from '@/lib/store/images';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** multipart: file (JPEG/PNG/WebP ≤ 3 MB, type sniffed from bytes), productId (uuid). Returns the path to put in image_paths. */
export async function POST(req: NextRequest) {
  const a = await storeAdmin(req, true);
  if ('res' in a) return a.res;
  if (Number(req.headers.get('content-length') ?? 0) > MAX_IMAGE_BYTES + 64_000) return adminReply({ error: 'too_large' }, 413);
  // Read at most the cap ourselves (Content-Length is not trusted), then parse the bounded copy.
  let form: FormData;
  try {
    const cap = MAX_IMAGE_BYTES + 64_000, chunks: Uint8Array[] = [];
    let size = 0;
    const reader = req.body?.getReader();
    if (!reader) return adminReply({ error: 'invalid' }, 400);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > cap) { await reader.cancel().catch(() => null); return adminReply({ error: 'too_large' }, 413); }
      chunks.push(value);
    }
    form = await new Response(new Blob(chunks as BlobPart[]), { headers: { 'content-type': req.headers.get('content-type') ?? '' } }).formData();
  } catch { return adminReply({ error: 'invalid' }, 400); }
  const file = form.get('file'), productId = String(form.get('productId') ?? '');
  if (!(file instanceof Blob) || !/^[0-9a-f-]{36}$/.test(productId)) return adminReply({ error: 'invalid' }, 400);
  if (file.size > MAX_IMAGE_BYTES) return adminReply({ error: 'too_large' }, 413);
  try {
    const p = await getSupabaseAdmin().from('store_products').select('slug').eq('id', productId).maybeSingle();
    if (p.error) throw Error('db_read');
    if (!p.data) return adminReply({ error: 'not_found' }, 404);
    const stem = `${(p.data.slug as string).slice(0, 60)}-${randomBytes(4).toString('hex')}`;
    const r = await uploadProductImage(new Uint8Array(await file.arrayBuffer()), stem);
    const audit = await getSupabaseAdmin().from('audit_log').insert({ actor_id: a.actor, actor_type: 'user', action: 'store_product_image_uploaded',
      entity_type: 'store_product', entity_id: productId, metadata: { path: r.path } });
    // Fail closed: without the audit row the path is not returned, so it cannot be attached to a product.
    if (audit.error) {
      // Compensate: remove the unaudited object so no orphan stays behind (best effort; reported if it fails).
      const removed = await removeProductImage(r.path);
      return adminReply({ error: 'unavailable', ...(removed ? {} : { orphan: r.path }) }, 503);
    }
    return adminReply(r);
  } catch (e) {
    const m = (e as Error).message;
    if (m === 'invalid_image') return adminReply({ error: 'invalid_image' }, 400);
    if (m === 'storage_unavailable') return adminReply({ error: 'storage_unavailable' }, 503);
    return adminReply({ error: 'unavailable' }, 503);
  }
}
