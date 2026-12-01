#!/usr/bin/env node
/**
 * Import the legacy MKS catalog (products-import.json + images/) into store_products.
 *
 * NOT RUN against any real environment. Owner approval is required first (migration, bucket, image rights).
 * Default mode is a dry run that only prints the plan. Writing requires BOTH --apply and --owner-approved,
 * plus SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in the environment.
 *
 * Safety model:
 *  - Every product is imported as a draft: active=false, in_stock=false, price_agorot=null.
 *    The legacy price (lowest retailer price + ₪20, never verified) is stored only as suggested_price_agorot.
 *    Activation is blocked by the DB until staff enter a price and confirm stock.
 *  - Idempotent by legacy_id: new legacy_ids are inserted; existing rows only get suggested_price_agorot
 *    and the internal ref_* fields refreshed. Staff edits (names, price, stock, active, images) are never overwritten.
 *  - Images are uploaded with upsert=false (an existing object is kept).
 *
 * Usage: node scripts/import-mks-catalog.mjs [--dir ../mks-store/catalog] [--apply --owner-approved]
 */
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * "Not intended for children under 3" for age 3+ (age_months >= 36); the database derives the same value
 * (store_product_guard), this mirror only makes the dry-run report accurate. No small parts / choking claim is made:
 * small_parts_warning stays false until staff confirm it per product. Products without an age stay drafts
 * (activation needs an age).
 */
export const under3For = ageMonths => ageMonths != null && ageMonths >= 36;

const ID_RE = /^[a-z0-9-]{2,60}$/;
const COLLECTIONS = new Set(['adhd', 'games', 'baby']);
const clean = (v, max) => {
  if (v == null) return null;
  const s = String(v).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};
const agorot = nis => (typeof nis === 'number' && Number.isFinite(nis) && nis > 0 ? Math.round(nis * 100) : null);

/** Pure: one legacy record → a store_products row (or throws with the reason). */
export function buildRow(p, opts = {}) {
  const id = String(p.legacy_id ?? '');
  if (!ID_RE.test(id)) throw Error(`bad legacy_id: ${id}`);
  if (!COLLECTIONS.has(p.collection)) throw Error(`bad collection for ${id}`);
  const name = clean(p.name_he, 100);
  if (!name || name.length < 2) throw Error(`missing name for ${id}`);
  const age = Number.isInteger(p.age_months) && p.age_months >= 0 && p.age_months <= 216 ? p.age_months : null;
  const suggested = agorot(p.legacy_price_nis);
  const ref = typeof p.ref_url === 'string' && /^https:\/\//.test(p.ref_url) && p.ref_url.length <= 500 ? p.ref_url : null;
  const img = typeof p.image_file === 'string' && p.image_file === `${id}.jpg` && (!opts.hasImage || opts.hasImage(p.image_file));
  return {
    slug: id, legacy_id: id, name_he: name, description_he: clean(p.description_he, 4000) ?? '',
    price_agorot: null, suggested_price_agorot: suggested != null && suggested <= 500000 ? suggested : null,
    collection: p.collection, category: clean(p.category, 60), brand: clean(p.brand, 100), model: clean(p.model, 60),
    players: clean(p.players, 40), pieces: Number.isInteger(p.pieces) && p.pieces >= 1 && p.pieces <= 100000 ? p.pieces : null,
    age_months: age, age_label_he: clean(p.age_label_he, 40),
    manufacturer: null, country_of_origin: null, warranty_he: null,
    under3_warning: under3For(age), small_parts_warning: false,
    active: false, in_stock: false, demo: false, sort: 0,
    image_paths: img ? [`products/${id}.jpg`] : [],
    ref_cost_agorot: agorot(p.ref_cost_nis), ref_shop: clean(p.ref_shop, 60), ref_url: ref,
    ref_checked_at: /^\d{4}-\d{2}-\d{2}$/.test(p.ref_checked_at ?? '') ? p.ref_checked_at : null,
  };
}
const norm = v => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? ''));
/** Fields an existing (already imported) row may receive on a re-run. */
export const REFRESH_FIELDS = ['suggested_price_agorot', 'ref_cost_agorot', 'ref_shop', 'ref_url', 'ref_checked_at'];

/** Pure: plan inserts and refreshes against the legacy rows that already exist (Map legacy_id → row). */
export function planImport(records, existing, opts = {}) {
  const insert = [], refresh = [], errors = [], seen = new Set();
  for (const p of records) {
    let row;
    try { row = buildRow(p, opts); } catch (e) { errors.push(e.message); continue; }
    if (seen.has(row.legacy_id)) { errors.push(`duplicate legacy_id: ${row.legacy_id}`); continue; }
    seen.add(row.legacy_id);
    const cur = existing.get(row.legacy_id);
    if (!cur) { insert.push(row); continue; }
    const patch = Object.fromEntries(REFRESH_FIELDS.filter(k => norm(cur[k]) !== norm(row[k])).map(k => [k, row[k]]));
    if (Object.keys(patch).length) refresh.push({ legacy_id: row.legacy_id, patch });
  }
  return { insert, refresh, errors };
}

/**
 * Run with an adapter: { existing(): Promise<Map>, insert(rows), update(legacyId, patch), upload(path, bytes) → 'created'|'exists' }.
 * Images are uploaded before the rows that reference them.
 */
export { restAdapter };
export async function runImport(records, adapter, { readImage } = {}) {
  const existing = await adapter.existing();
  const plan = planImport(records, existing, { hasImage: readImage ? f => readImage(f, true) : undefined });
  if (plan.errors.length) return { ...count(plan), uploaded: 0, aborted: true };
  let uploaded = 0;
  if (readImage) for (const r of plan.insert) for (const p of r.image_paths) {
    const bytes = await readImage(p.slice('products/'.length));
    if (!(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) || bytes.length > 3 * 1024 * 1024) throw Error(`bad image ${p}`);
    if (await adapter.upload(p, bytes) === 'created') uploaded++;
  }
  for (let i = 0; i < plan.insert.length; i += 50) await adapter.insert(plan.insert.slice(i, i + 50));
  for (const r of plan.refresh) await adapter.update(r.legacy_id, r.patch);
  return { ...count(plan), uploaded, aborted: false };
}
const count = p => ({ inserted: p.insert.length, refreshed: p.refresh.length, errors: p.errors });

/** Supabase REST adapter (service role). Used only by the CLI with --apply --owner-approved. */
function restAdapter(url, key, bucket) {
  const h = { apikey: key, Authorization: `Bearer ${key}` };
  // Only a storage upload may answer 409 (object exists, kept as is); any other non-2xx aborts the run.
  const call = async (p, init = {}, allow409 = false) => {
    const r = await fetch(`${url}${p}`, { ...init, headers: { ...h, ...(init.headers ?? {}) } });
    if (!r.ok && !(allow409 && r.status === 409)) throw Error(`${init.method ?? 'GET'} ${p.split('?')[0]} → ${r.status}`);
    return r;
  };
  return {
    async existing() {
      const r = await call(`/rest/v1/store_products?select=legacy_id,${REFRESH_FIELDS.join(',')}&legacy_id=not.is.null&limit=5000`);
      return new Map((await r.json()).map(x => [x.legacy_id, x]));
    },
    async insert(rows) {
      await call('/rest/v1/store_products', { method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify(rows) });
    },
    async update(id, patch) {
      await call(`/rest/v1/store_products?legacy_id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify(patch) });
    },
    async upload(p, bytes) {
      const r = await call(`/storage/v1/object/${bucket}/${p}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg', 'x-upsert': 'false' }, body: bytes }, true);
      return r.status === 409 ? 'exists' : 'created';
    },
  };
}

async function main(argv) {
  const arg = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const dir = path.resolve(arg('--dir') ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '../../mks-store/catalog'));
  const records = JSON.parse(await readFile(path.join(dir, 'products-import.json'), 'utf8'));
  const readImage = async (f, probe) => (probe ? existsSync(path.join(dir, 'images', f)) : new Uint8Array(await readFile(path.join(dir, 'images', f))));
  const probeSync = f => existsSync(path.join(dir, 'images', f));
  if (!argv.includes('--apply')) {
    const plan = planImport(records, new Map(), { hasImage: probeSync });
    const under3 = plan.insert.filter(r => r.under3_warning).length;
    console.log(JSON.stringify({ mode: 'dry-run', would_insert: plan.insert.length, with_image: plan.insert.filter(r => r.image_paths.length).length, under3_warning: under3, without_age: plan.insert.filter(r => r.age_months == null).length, errors: plan.errors }, null, 2));
    return plan.errors.length ? 1 : 0;
  }
  if (!argv.includes('--owner-approved')) { console.error('Refusing: --apply also needs --owner-approved (see header).'); return 2; }
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) { console.error('Refusing: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.'); return 2; }
  const bucket = process.env.STORE_PRODUCTS_BUCKET?.trim() || 'store-products';
  const out = await runImport(records, restAdapter(url.replace(/\/$/, ''), key, bucket), {
    readImage: (f, probe) => (probe ? probeSync(f) : readImage(f)),
  });
  console.log(JSON.stringify(out, null, 2));
  return out.aborted ? 1 : 0;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(c => process.exit(c), e => { console.error(e.message); process.exit(1); });
}
