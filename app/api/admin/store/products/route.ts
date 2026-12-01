import { NextRequest } from 'next/server';
import { z } from 'zod';
import { listAdminProducts, saveProduct } from '@/lib/store/admin';
import { adminReply, storeAdmin } from '@/lib/store/admin-http';
import { storeEnabled } from '@/lib/store/flags';
import { IMAGE_PATH_RE, storageConfigured } from '@/lib/store/images';
import { BIDI, readStoreJson } from '@/lib/store/input';
import { STORE_COLLECTIONS } from '@/lib/store/shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const txt = (max: number) => z.string().trim().max(max).refine(v => !BIDI.test(v.replace(/[\n\r\t]/g, ' ')));
const opt = (max: number) => txt(max).nullable().optional().transform(v => (v === '' ? null : v));
const product = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,60}$/),
  name_he: txt(100).pipe(z.string().min(2)), name_ar: opt(100), name_en: opt(100),
  description_he: txt(4000), description_ar: opt(4000), description_en: opt(4000),
  price_agorot: z.number().int().min(100).max(500_000).nullable(),
  collection: z.enum(STORE_COLLECTIONS), category: opt(60), brand: opt(100), model: opt(60), players: opt(40),
  pieces: z.number().int().min(1).max(100_000).nullable().optional(), age_months: z.number().int().min(0).max(216).nullable().optional(),
  age_label_he: opt(40), age_label_ar: opt(40), age_label_en: opt(40),
  manufacturer: opt(100), country_of_origin: opt(60), warranty_he: opt(300),
  small_parts_warning: z.boolean().default(false), active: z.boolean(), in_stock: z.boolean(), sort: z.number().int().min(-100000).max(100000),
  image_paths: z.array(z.string().regex(IMAGE_PATH_RE)).max(6), demo: z.boolean(),
}).strict();
const body = z.object({ id: z.string().uuid().optional(), product: product.partial() }).strict()
  .refine(b => !!b.id || product.safeParse(b.product).success);

export async function GET(req: NextRequest) {
  const a = await storeAdmin(req);
  if ('res' in a) return a.res;
  try {
    const [products, configured] = await Promise.all([listAdminProducts(), storageConfigured().catch(() => false)]);
    return adminReply({ products, storeEnabled: storeEnabled(), storage: { configured } });
  } catch { return adminReply({ error: 'unavailable' }, 503); }
}
/** Create (no id, full product) or partial update (id). The audit row comes from the table trigger. */
export async function POST(req: NextRequest) {
  const a = await storeAdmin(req, true);
  if ('res' in a) return a.res;
  let parsed: ReturnType<typeof body.safeParse>;
  try { parsed = body.safeParse(await readStoreJson(req, 40_000)); } catch { return adminReply({ error: 'invalid' }, 400); }
  if (!parsed.success) return adminReply({ error: 'invalid' }, 400);
  try {
    const r = await saveProduct(a.actor, parsed.data.product, parsed.data.id);
    if ('error' in r) return adminReply(r, r.error === 'invalid' ? 400 : r.error === 'not_found' ? 404 : 409);
    return adminReply(r);
  } catch { return adminReply({ error: 'unavailable' }, 503); }
}
