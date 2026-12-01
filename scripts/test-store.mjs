// MKS store: offline with the real migrations in PGlite. No provider, storage or WhatsApp calls are made.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';
import ts from 'typescript';
import { buildRow, planImport, restAdapter, runImport, under3For } from './import-mks-catalog.mjs';

const require = createRequire(import.meta.url);
const pg = new PGlite();
const sql = (name) => readFileSync(`supabase/migrations/${name}.sql`, 'utf8');
await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
  create table public.audit_log(actor_id uuid, actor_type text, action text, entity_type text, entity_id uuid, metadata jsonb);
  grant insert on public.audit_log to service_role;
  create table public.adhd_payment_requests(
    id uuid primary key, proof_path text not null, proof_type text not null, payment_method text not null,
    status text not null, child_name text, child_id text, parent_name text, phone text, booking_token_hash text,
    amount_ils integer, updated_at timestamptz, created_at timestamptz
  );`);
for (const n of ['20261123120000_prescription_renewals', '20261129120000_upay_payments', '20261130090000_adhd_card_payments',
  '20261130150000_upay_stage3', '20261202090000_mks_store']) await pg.exec(sql(n));

const query = (text, args = []) => pg.query(text, args);
const one = async (text, args) => (await query(text, args)).rows[0];
const actor = randomUUID();
let seq = 0;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ref = () => { let n = ++seq, s = ''; for (let i = 0; i < 10; i++) { s = B32[n % 32] + s; n = Math.floor(n / 32); } return `MK-${s}`; };
const hash = () => (++seq).toString(16).padStart(64, '0');
const product = async (o = {}) => {
  const slug = o.slug ?? `p-${++seq}`;
  const r = await one(`insert into store_products(slug,name_he,price_agorot,in_stock,active,demo,updated_by,age_months,small_parts_warning)
    values($1,$2,$3,$4,false,true,$5,$6,$7) returning *`,
    [slug, o.name ?? 'מוצר דמה', o.price ?? 4990, o.in_stock ?? true, actor, o.age ?? 48, o.smallParts ?? false]);
  if (o.active ?? true) await query('update store_products set active=true where id=$1', [r.id]);
  return one('select * from store_products where id=$1', [r.id]);
};
const checkout = (items, expected, o = {}) => one(`select store_checkout($1,$2::jsonb,'הורה דמה','+972501234567',null,null,'he',$3,$4,$5) as r`,
  [o.key ?? randomUUID(), JSON.stringify(items), expected, o.hash ?? hash(), o.ref ?? ref()]).then(x => x.r);
const order = (id) => one('select * from store_orders where id=$1', [id]);
const pay = (orderId) => one('select * from upay_payments where target_id=$1', [orderId]);
const credit = (orderId, cashier, extra = '') => one(`update upay_payments set status='paid', paid_at=now(), upay_cashierid=$2 ${extra}
  where target_id=$1 returning *`, [orderId, cashier]);
const settle = (p) => one('select store_settle($1) as ok', [p.id]).then(x => x.ok);
const count = (t, w = 'true', a = []) => one(`select count(*)::int as n from ${t} where ${w}`, a).then(x => x.n);

// TypeScript modules under test, transpiled with their server-only imports replaced.
const load = (path, overrides = {}) => {
  const m = { exports: {} };
  new Function('require', 'module', 'exports', ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(n => overrides[n] ?? require(n), m, m.exports);
  return m.exports;
};
let secret = 'x'.repeat(48);
const pii = load('lib/store/pii.ts', { './flags': { storeSecret: () => secret } });
const shared = load('lib/store/shared.ts');

test('only service role can reach store tables and RPCs', async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const t of ['store_products', 'store_orders', 'store_order_items', 'store_cancel_requests'])
      assert.equal((await one(`select has_table_privilege($1,$2,'SELECT') as ok`, [role, `public.${t}`])).ok, false, `${role} ${t}`);
    for (const f of ['store_checkout(uuid,jsonb,text,text,text,text,text,integer,text,text)', 'store_settle(uuid)', 'store_redact_orders(uuid[],timestamptz)',
      'store_set_status(uuid,uuid,text)', 'store_resolve_cancel(uuid,uuid,text)', 'store_flag_duplicate(uuid,text[])'])
      assert.equal((await one(`select has_function_privilege($1,$2,'EXECUTE') as ok`, [role, `public.${f}`])).ok, false, `${role} ${f}`);
  }
  for (const t of ['store_products', 'store_orders', 'store_order_items', 'store_cancel_requests'])
    assert.equal((await one(`select relrowsecurity as ok from pg_class where relname=$1`, [t])).ok, true);
  assert.equal((await one(`select count(*)::int as n from upay_cron_leases where name='upay-store'`)).n, 1);
});

test('activation needs price, age and confirmed stock; under-3 follows the age; catalog writes are audited', async () => {
  const draft = await one(`insert into store_products(slug,name_he,price_agorot,in_stock) values('draft-1','טיוטה',null,false) returning *`);
  const blocked = (id) => query('update store_products set active=true where id=$1', [id]).then(() => 'activated', e => e.message);
  assert.equal(await blocked(draft.id), 'store_activation_blocked:price,stock,age');
  await query('update store_products set price_agorot=5900 where id=$1', [draft.id]);
  assert.equal(await blocked(draft.id), 'store_activation_blocked:stock,age');
  await query('update store_products set in_stock=true where id=$1', [draft.id]);
  assert.equal(await blocked(draft.id), 'store_activation_blocked:age');
  await assert.rejects(query(`insert into store_products(slug,name_he,price_agorot,in_stock,active,age_months) values('draft-2','טיוטה',5900,false,true,48)`),
    /store_activation_blocked:stock/);
  // Age 0 is a real age (from birth); under3_warning is derived and cannot be set by hand.
  await query('update store_products set age_months=0, under3_warning=true, updated_by=$2 where id=$1', [draft.id, actor]);
  assert.equal((await one('select under3_warning from store_products where id=$1', [draft.id])).under3_warning, false);
  assert.equal(await blocked(draft.id), 'activated');
  await query('update store_products set age_months=36 where id=$1', [draft.id]);
  const p = await one('select * from store_products where id=$1', [draft.id]);
  assert.deepEqual([p.under3_warning, p.small_parts_warning], [true, false], 'no small-parts claim unless staff set it');
  await query('update store_products set age_months=35 where id=$1', [draft.id]);
  assert.equal((await one('select under3_warning from store_products where id=$1', [draft.id])).under3_warning, false);
  // Stock may run out later: product stays active but is not purchasable. Price and age cannot be removed while active.
  await query('update store_products set in_stock=false where id=$1', [draft.id]);
  await assert.rejects(query('update store_products set price_agorot=null where id=$1', [draft.id]), /check constraint/);
  await assert.rejects(query('update store_products set age_months=null where id=$1', [draft.id]), /check constraint/);
  const audits = (await query(`select action,actor_type from audit_log where entity_id=$1 order by action`, [draft.id])).rows;
  assert.ok(audits.some(a => a.action === 'store_product_created' && a.actor_type === 'system'));
  assert.ok(audits.some(a => a.action === 'store_product_updated' && a.actor_type === 'user'));
});

test('order items snapshot age and warnings as they were at purchase', async () => {
  const p = await product({ age: 48, smallParts: true });
  const r = await checkout([{ productId: p.id, qty: 1 }], 4990);
  await query('update store_products set small_parts_warning=false, age_months=24 where id=$1', [p.id]);
  assert.deepEqual(await one('select age_months,under3_warning,small_parts_warning from store_order_items where order_id=$1', [r.id]),
    { age_months: 48, under3_warning: true, small_parts_warning: true });
});

test('server prices win: tampered expected total is refused and nothing is written', async () => {
  const p = await product({ price: 4990 });
  const before = await count('store_orders');
  await assert.rejects(checkout([{ productId: p.id, qty: 2 }], 100), /store_price_changed:9980/);
  assert.equal(await count('store_orders'), before);
  assert.equal(await count('upay_payments', `purpose='store_order' and expected_amount=99.80`), 0);
  const r = await checkout([{ productId: p.id, qty: 2 }], 9980);
  assert.equal(r.total_agorot, 9980);
  assert.match(r.number, /^MKS-\d{6}$/);
  const items = (await query('select * from store_order_items where order_id=$1', [r.id])).rows;
  assert.deepEqual(items.map(i => [i.qty, i.unit_agorot, i.line_agorot]), [[2, 4990, 9980]]);
  assert.equal((await pay(r.id)).expected_amount, '99.80');
  assert.equal((await pay(r.id)).purpose, 'store_order');
});

test('inactive, out-of-stock and unpriced products are refused with their ids', async () => {
  const ok = await product(), off = await product({ active: false }), out = await product();
  await query('update store_products set in_stock=false where id=$1', [out.id]);
  const err = await checkout([{ productId: ok.id, qty: 1 }, { productId: off.id, qty: 1 }, { productId: out.id, qty: 1 }], 1).catch(e => e);
  assert.match(err.message, /^store_unavailable:/);
  assert.deepEqual(err.message.split(':')[1].split(',').sort(), [off.id, out.id].sort());
  await assert.rejects(checkout([{ productId: randomUUID(), qty: 1 }], 1), /store_unavailable/);
});

test('limits: qty 1-10, at most 20 lines, no duplicates, total at most 5,000 NIS', async () => {
  const p = await product({ price: 100 });
  for (const items of [[{ productId: p.id, qty: 0 }], [{ productId: p.id, qty: 11 }], [{ productId: p.id, qty: 1.5 }],
    [{ productId: p.id, qty: '1' }], [], [{ productId: p.id, qty: 1 }, { productId: p.id, qty: 1 }], [{ productId: 'x', qty: 1 }]])
    await assert.rejects(checkout(items, 100), /store_invalid/, JSON.stringify(items));
  const many = await Promise.all(Array.from({ length: 21 }, () => product({ price: 100 })));
  await assert.rejects(checkout(many.map(m => ({ productId: m.id, qty: 1 })), 2100), /store_invalid/);
  assert.equal((await checkout(many.slice(0, 20).map(m => ({ productId: m.id, qty: 1 })), 2000)).total_agorot, 2000);
  const big = await product({ price: 260000 });
  await assert.rejects(checkout([{ productId: big.id, qty: 2 }], 520000), /store_limits/);
  assert.equal((await checkout([{ productId: (await product({ price: 250000 })).id, qty: 2 }], 500000)).total_agorot, 500000);
});

test('idempotency key and token hash cannot be reused', async () => {
  const p = await product(), key = randomUUID();
  await checkout([{ productId: p.id, qty: 1 }], 4990, { key });
  const before = await count('store_orders');
  await assert.rejects(checkout([{ productId: p.id, qty: 1 }], 4990, { key }), e => e.code === '23505');
  assert.equal(await count('store_orders'), before);
  assert.equal(await count('upay_payments', `purpose='store_order'`), await count('store_orders'));
});

test('settlement: paid, idempotent, amount binding, mismatch, duplicate and late go to review', async () => {
  const p = await product();
  const a = await checkout([{ productId: p.id, qty: 1 }], 4990);
  assert.equal(await settle(await pay(a.id)), false, 'created payment is not settled');
  const paid = await credit(a.id, '9001');
  assert.equal(await settle(paid), true);
  assert.equal(await settle(paid), true, 'second settle is a no-op');
  let o = await order(a.id);
  assert.equal(o.status, 'paid'); assert.ok(o.paid_at); assert.equal(o.review_reason, null);

  const b = await checkout([{ productId: p.id, qty: 1 }], 4990);
  await query(`update upay_payments set expected_amount=10 where target_id=$1`, [b.id]);
  assert.equal(await settle(await credit(b.id, '9002')), true);
  o = await order(b.id); assert.deepEqual([o.status, o.review_reason, o.paid_at], ['review', 'binding', null]);

  const c = await checkout([{ productId: p.id, qty: 1 }], 4990);
  await query(`update upay_payments set status='mismatch', raw_lookup='{"decision":{"reason":"amount"}}' where target_id=$1`, [c.id]);
  assert.equal(await settle(await pay(c.id)), true);
  o = await order(c.id); assert.deepEqual([o.status, o.review_reason], ['review', 'mismatch']);

  const d = await checkout([{ productId: p.id, qty: 1 }], 4990);
  const dp = await pay(d.id);
  await query(`update upay_payments set status='mismatch', raw_lookup=$2 where id=$1`, [dp.id, JSON.stringify({ decision: { reason: 'multiple_paid' },
    transactions: [{ transferstatus: 'S', cashierid: '77', productdescription: `MKS ${dp.reference}` }, { transferstatus: 'S', cashierid: '78', productdescription: `x ${dp.reference}` },
      { transferstatus: 'S', cashierid: '79', productdescription: 'other order' }] })]);
  assert.equal(await settle(await pay(d.id)), true);
  o = await order(d.id); assert.deepEqual([o.status, o.review_reason, o.extra_cashiers], ['review', 'duplicate', ['77', '78']]);

  // A fresh lookup after payment finds another capture → paid order back to review.
  await query(`select store_flag_duplicate($1, array['9001','555'])`, [paid.id]);
  o = await order(a.id); assert.deepEqual([o.status, o.review_reason, o.extra_cashiers], ['review', 'duplicate', ['555']]);

  const e = await checkout([{ productId: p.id, qty: 1 }], 4990);
  await query(`update store_orders set expires_at=now()-interval '1 minute' where id=$1`, [e.id]);
  assert.equal(await settle(await credit(e.id, '9003')), true);
  o = await order(e.id); assert.deepEqual([o.status, o.review_reason, o.paid_at], ['review', 'late', null]);

  const f = await checkout([{ productId: p.id, qty: 1 }], 4990);
  assert.equal(await one(`select store_set_status($1,$2,'cancelled') as r`, [f.id, actor]).then(x => x.r), 'ok');
  assert.equal(await settle(await credit(f.id, '9004')), true);
  o = await order(f.id); assert.deepEqual([o.status, o.review_reason], ['cancelled', 'late']);
});

test('staff status transitions are enforced and audited', async () => {
  const p = await product();
  const a = await checkout([{ productId: p.id, qty: 1 }], 4990);
  const st = (s) => one(`select store_set_status($1,$2,$3) as r`, [a.id, actor, s]).then(x => x.r);
  assert.equal(await st('ready'), 'bad_transition');
  assert.equal(await st('collected'), 'bad_transition');
  await settle(await credit(a.id, '9100'));
  assert.equal(await st('collected'), 'bad_transition');
  assert.equal(await st('ready'), 'ok');
  assert.equal(await st('collected'), 'ok');
  assert.equal(await st('cancelled'), 'bad_transition');
  assert.equal(await st('paid'), 'bad_transition');
  assert.equal(await one(`select store_set_status($1,$2,'ready') as r`, [randomUUID(), actor]).then(x => x.r), 'not_found');
  const o = await order(a.id); assert.ok(o.ready_at && o.collected_at);
  assert.deepEqual((await query(`select action, metadata->>'from' as f from audit_log where entity_id=$1 order by action desc`, [a.id])).rows,
    [{ action: 'store_order_ready', f: 'paid' }, { action: 'store_order_collected', f: 'ready' }]);
});

test('redaction: abandoned orders only after a recent no-payment lookup; paid and review orders kept', async () => {
  const p = await product();
  const mk = async () => { const r = await checkout([{ productId: p.id, qty: 1 }], 4990); await query(`update store_orders set created_at=now()-interval '31 days' where id=$1`, [r.id]); return r; };
  const looked = await mk(), notLooked = await mk(), recent = await checkout([{ productId: p.id, qty: 1 }], 4990), paidOld = await mk();
  for (const r of [looked, recent]) await query(`update upay_payments set last_verify_at=now(), raw_lookup='{"decision":{"reason":"no_transaction"}}' where target_id=$1`, [r.id]);
  await settle(await credit(paidOld.id, '9200'));
  const ids = await Promise.all([looked, notLooked, recent, paidOld].map(async r => (await pay(r.id)).id));
  const n = await one(`select store_redact_orders($1::uuid[], now()-interval '1 hour') as n`, [ids]).then(x => x.n);
  assert.equal(n, 1);
  const l = await order(looked.id);
  assert.deepEqual([l.name, l.phone, l.email, l.note], [null, null, null, null]); assert.ok(l.redacted_at);
  for (const r of [notLooked, recent, paidOld]) assert.ok((await order(r.id)).phone, 'kept');
  // A redacted order that is then paid is never fulfilled.
  assert.equal(await settle(await credit(looked.id, '9201')), true);
  assert.equal((await order(looked.id)).review_reason, 'late');
});

test('cancel request: ID checksum, encryption, staff resolve erases it, retention', async () => {
  assert.equal(pii.israeliId('000000018'), '000000018');
  assert.equal(pii.israeliId('18'), null);
  assert.equal(pii.israeliId('12345'), null);
  assert.equal(pii.israeliId('123456782'), '123456782');
  assert.equal(pii.israeliId('123-456-782'), '123456782');
  assert.equal(pii.israeliId('123456789'), null);
  assert.equal(pii.israeliId('000000000'), null);
  const sealed = pii.sealIdNumber('123456782');
  assert.match(sealed, /^v1\./); assert.ok(!sealed.includes('123456782'));
  assert.notEqual(pii.sealIdNumber('123456782'), sealed, 'random IV');
  assert.equal(pii.openIdNumber(sealed), '123456782');
  assert.equal(pii.openIdNumber(sealed.slice(0, -2) + (sealed.endsWith('AA') ? 'BB' : 'AA')), null, 'tampered tag');
  secret = 'y'.repeat(48); assert.equal(pii.openIdNumber(sealed), null, 'other key'); secret = 'x'.repeat(48);
  assert.throws(() => { secret = ''; try { pii.sealIdNumber('123456782'); } finally { secret = 'x'.repeat(48); } }, /unavailable/);

  const p = await product();
  const a = await checkout([{ productId: p.id, qty: 1 }], 4990);
  const number = (await order(a.id)).number;
  const req = await one(`insert into store_cancel_requests(order_number,name,id_number_enc,phone,reason,matched_order_id)
    values($1,'הורה דמה',$2,'+972501234567','שינוי דעה',$3) returning *`, [number, sealed, a.id]);
  await assert.rejects(query(`insert into store_cancel_requests(order_number,id_number_enc) values($1,'123456782')`, [number]), /check constraint/);
  assert.equal(await one(`select store_resolve_cancel($1,$2,'הוחזר') as ok`, [req.id, actor]).then(x => x.ok), true);
  assert.equal(await one(`select store_resolve_cancel($1,$2,'') as ok`, [req.id, actor]).then(x => x.ok), false);
  const r = await one('select * from store_cancel_requests where id=$1', [req.id]);
  assert.equal(r.id_number_enc, null); assert.equal(r.name, 'הורה דמה'); assert.equal(r.resolved_note, 'הוחזר');
  assert.equal(await count('audit_log', `entity_id=$1 and action='store_cancel_request_resolved'`, [req.id]), 1);
  assert.equal((await order(a.id)).status, 'awaiting_payment', 'a request never changes the order');

  const old = await one(`insert into store_cancel_requests(order_number,name,id_number_enc,phone,created_at) values($1,'הורה',$2,'+972501234567',now()-interval '31 days') returning id`, [number, sealed]);
  const doneOld = await one(`insert into store_cancel_requests(order_number,name,phone,reason,resolved_at) values($1,'הורה','+972501234567','x',now()-interval '366 days') returning id`, [number]);
  await query(`select store_redact_orders('{}'::uuid[], now())`);
  assert.equal((await one('select id_number_enc from store_cancel_requests where id=$1', [old.id])).id_number_enc, null);
  assert.deepEqual(await one('select name,phone,reason from store_cancel_requests where id=$1', [doneOld.id]), { name: null, phone: null, reason: null });
});

test('order number and contract constants agree with the database', async () => {
  const p = await product();
  const r = await checkout([{ productId: p.id, qty: 1 }], 4990);
  assert.match(r.number, shared.ORDER_NUMBER_RE);
  assert.equal(shared.LIMITS.maxQty, 10); assert.equal(shared.LIMITS.maxLines, 20); assert.equal(shared.LIMITS.maxTotalAgorot, 500000);
  assert.deepEqual([...shared.STORE_COLLECTIONS].sort(), ['adhd', 'baby', 'games']);
  await assert.rejects(query(`update store_orders set phone='+972401234567' where id=$1`, [r.id]), /check constraint/);
});

// Import of the legacy catalog (200 products) through a PGlite adapter.
const catalog = JSON.parse(readFileSync(new URL('../../mks-store/catalog/products-import.json', import.meta.url), 'utf8'));
const pgAdapter = (uploads) => ({
  async existing() { return new Map((await query('select * from store_products where legacy_id is not null')).rows.map(r => [r.legacy_id, r])); },
  async insert(rows) {
    for (const r of rows) {
      const k = Object.keys(r);
      await query(`insert into store_products(${k.join(',')}) values(${k.map((_, i) => `$${i + 1}`).join(',')})`, k.map(x => r[x]));
    }
  },
  async update(id, patch) {
    const k = Object.keys(patch);
    await query(`update store_products set ${k.map((x, i) => `${x}=$${i + 2}`).join(',')} where legacy_id=$1`, [id, ...k.map(x => patch[x])]);
  },
  async upload(path) { if (uploads.has(path)) return 'exists'; uploads.add(path); return 'created'; },
});
const jpg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

test('legacy import: 200 drafts, idempotent, never overwrites staff edits', async () => {
  assert.equal(catalog.length, 200);
  const uploads = new Set();
  const first = await runImport(catalog, pgAdapter(uploads), { readImage: (f, probe) => (probe ? true : jpg()) });
  assert.deepEqual([first.inserted, first.refreshed, first.uploaded, first.aborted, first.errors], [200, 0, 200, false, []]);
  const rows = (await query('select * from store_products where legacy_id is not null')).rows;
  assert.equal(rows.length, 200);
  assert.ok(rows.every(r => !r.active && !r.in_stock && r.price_agorot === null && r.suggested_price_agorot > 0 && !r.demo && !r.small_parts_warning));
  assert.equal(rows.filter(r => r.age_months === null).length, catalog.filter(x => x.age_months == null).length);
  assert.ok(rows.every(r => r.image_paths.length === 1 && r.image_paths[0] === `products/${r.legacy_id}.jpg`));
  assert.ok(rows.every(r => r.manufacturer === null && r.country_of_origin === null && r.warranty_he === null));
  const src = catalog.find(x => x.legacy_id === rows[0].legacy_id);
  assert.equal(rows[0].suggested_price_agorot, Math.round(src.legacy_price_nis * 100));
  assert.equal(rows.filter(r => r.under3_warning).length, catalog.filter(x => x.age_months != null && x.age_months >= 36).length);
  assert.equal(await count('audit_log', `action='store_product_created' and actor_type='system'`) >= 200, true);
  // Drafts are invisible to checkout.
  await assert.rejects(checkout([{ productId: rows[0].id, qty: 1 }], 1), /store_unavailable/);

  // Staff price and activate one product, edit a name; then the catalog is re-imported with a new reference price.
  const target = rows[1];
  await query(`update store_products set price_agorot=6900, in_stock=true, age_months=coalesce(age_months,60), name_he='שם שעודכן', updated_by=$2 where id=$1`, [target.id, actor]);
  await query(`update store_products set active=true where id=$1`, [target.id]);
  const changed = catalog.map(x => (x.legacy_id === target.legacy_id ? { ...x, legacy_price_nis: 99.9, ref_cost_nis: 79.9 } : x));
  const second = await runImport(changed, pgAdapter(uploads), { readImage: (f, probe) => (probe ? true : jpg()) });
  assert.deepEqual([second.inserted, second.refreshed, second.uploaded], [0, 1, 0]);
  const t = await one('select * from store_products where id=$1', [target.id]);
  assert.deepEqual([t.price_agorot, t.active, t.in_stock, t.name_he, t.suggested_price_agorot, t.ref_cost_agorot], [6900, true, true, 'שם שעודכן', 9990, 7990]);
  const third = await runImport(changed, pgAdapter(uploads), { readImage: (f, probe) => (probe ? true : jpg()) });
  assert.deepEqual([third.inserted, third.refreshed, third.uploaded], [0, 0, 0]);
  assert.equal(await count('store_products', 'legacy_id is not null'), 200);
});

test('import validation: bad records abort the whole run; under-3 mirror matches the database', async () => {
  const plan = planImport([{ ...catalog[0], legacy_id: 'BAD ID' }, catalog[0], catalog[0]], new Map());
  assert.equal(plan.errors.length, 2);
  const out = await runImport([{ ...catalog[0], legacy_id: 'mks-new-1', collection: 'toys' }], pgAdapter(new Set()));
  assert.equal(out.aborted, true);
  assert.equal(await count('store_products', `legacy_id='mks-new-1'`), 0);
  assert.deepEqual([under3For(null), under3For(12), under3For(35), under3For(36), under3For(96)], [false, false, false, true, true]);
  // An imported product without an age can never be activated, even with a price and stock.
  const noAge = await one(`select id from store_products where legacy_id is not null and age_months is null limit 1`);
  await query('update store_products set price_agorot=5000, in_stock=true where id=$1', [noAge.id]);
  await assert.rejects(query('update store_products set active=true where id=$1', [noAge.id]), /store_activation_blocked:age/);
  const row = buildRow({ ...catalog[0], players: '', model: '  ', ref_url: 'http://x', name_he: 'א\u202eב' });
  assert.deepEqual([row.players, row.model, row.ref_url, row.name_he], [null, null, null, 'א ב']);
  assert.equal(buildRow({ ...catalog[0], image_file: '../x.jpg' }).image_paths.length, 0);
});

test('store cannot be enabled while business or pickup details are TODO-OWNER', () => {
  const business = load('lib/store/business.ts');
  const missing = business.missingBusinessFields();
  // Owner supplied identity, address, email, receipt and pickup hours; only the terms approval still gates opening.
  assert.deepEqual(missing, ['terms_approved']);
  for (const l of ['he', 'ar', 'en']) assert.match(business.STORE_BUSINESS.pickup_hours[l].value, /09:00.*12:00.*16:00.*20:00/);
  assert.match(business.STORE_BUSINESS.business_number.value, /^\d{9}$/);
  assert.equal(business.storeBusinessReady(), false);
  assert.doesNotMatch(business.STORE_BUSINESS.name.value, /[\u0590-\u05ff\u0600-\u06ff]/, 'brand name is script-neutral');
  const env = { ...process.env };
  try {
    Object.assign(process.env, { UPAY_STORE_ENABLED: '1', BOOKING_HASH_SECRET: 's'.repeat(40) });
    const flags = (b) => load('lib/store/flags.ts', { '@/lib/payments/upay': { upayConfig: () => ({ ok: true }) }, './business': { storeBusinessReady: () => b.missingBusinessFields().length === 0 } });
    assert.equal(flags(business).storeEnabled(), false);
    assert.equal(flags({ missingBusinessFields: () => [] }).storeEnabled(), true);
    process.env.UPAY_STORE_ENABLED = '0';
    assert.equal(flags({ missingBusinessFields: () => [] }).storeEnabled(), false);
  } finally { process.env = env; }
  const filled = Object.fromEntries(Object.entries(business.STORE_BUSINESS).map(([k, v]) => [k, 'todo' in v ? { value: 'x', todo: false }
    : Object.fromEntries(Object.keys(v).map(l => [l, { value: 'x', todo: false }]))]));
  assert.deepEqual(business.missingBusinessFields(filled), []);
  assert.deepEqual(business.missingBusinessFields({ ...filled, legal_name: { value: 'TODO-OWNER: x', todo: false }, email: { value: ' ', todo: false } }), ['legal_name', 'email']);
});

test('customer-facing copy has no literal TODO-OWNER (placeholders only come from lib/store/business.ts)', () => {
  for (const f of ['components/store/store-copy.ts', 'components/store/store-terms-copy.ts'])
    assert.doesNotMatch(readFileSync(f, 'utf8'), /TODO-OWNER/, f);
});

test('import REST adapter: 409 is accepted only for an existing image, never for product writes', async () => {
  const real = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response('{}', { status: 409 });
    const a = restAdapter('https://db.example.test', 'k', 'store-products');
    assert.equal(await a.upload('products/x.jpg', jpg()), 'exists');
    await assert.rejects(a.insert([{ slug: 'x' }]), /409/);
    await assert.rejects(a.update('x', { ref_shop: 'y' }), /409/);
    globalThis.fetch = async () => new Response('{}', { status: 500 });
    await assert.rejects(a.upload('products/x.jpg', jpg()), /500/);
  } finally { globalThis.fetch = real; }
});

test('UPAY return sends a store order to the cookie-based page only when the cookie is for that order', () => {
  const src = readFileSync('app/api/payments/upay/return/route.ts', 'utf8');
  assert.match(src, /storeMatch = !!storeOrder && orderSession\(req\) === storeOrder\.id && storeOrder\.upay_payment_id === r\.row\?\.id;/);
  assert.match(src, /storeMatch \? '' : '&session=other'/);
  const cancel = readFileSync('app/api/store/cancel-request/route.ts', 'utf8');
  assert.match(cancel, /storeServiceOpen\(\)/); assert.doesNotMatch(cancel, /storeEnabled/);
});

test('confirmation attempts are capped in the DB; sensitive store pages are untracked and no-store', async () => {
  const p = await product();
  const r = await checkout([{ productId: p.id, qty: 1 }], 4990);
  await assert.rejects(query('update store_orders set notify_attempts=6 where id=$1', [r.id]), /check constraint/);
  await assert.rejects(query(`update store_orders set notify_skipped='other' where id=$1`, [r.id]), /check constraint/);
  const cfg = readFileSync('next.config.mjs', 'utf8');
  for (const s of ['/store/cart', '/store/checkout', '/store/order', '/store/cancel']) assert.ok(cfg.includes(`'${s}'`), s);
  assert.match(readFileSync('app/api/track/route.ts', 'utf8'), /store\\\/\(\?:cart\|checkout\|order\|cancel\)/);
  const img = readFileSync('app/api/admin/store/products/image/route.ts', 'utf8');
  assert.match(img, /if \(size > cap\)/);
  assert.match(img, /if \(audit\.error\) \{\s+\/\/ Compensate[^\n]*\n\s+const removed = await removeProductImage\(r\.path\)/);
  const adm = readFileSync('lib/store/admin.ts', 'utf8');
  assert.ok(adm.indexOf("action: 'store_order_rechecked'") < adm.indexOf('verifyPayment(pay', adm.indexOf('export async function adminRecheck')), 'recheck audit is written before any effect');
});

test('start-again is offered only when this attempt is known not to have charged', () => {
  const orders = load('lib/store/orders.ts', { '@/lib/supabase': { getSupabaseAdmin: () => null }, './business': {}, './session': {}, './shared': shared });
  const now = Date.parse('2026-12-02T12:00:00Z'), expired = '2026-12-02T10:00:00Z', open = '2026-12-02T20:00:00Z';
  const o = (x = {}) => ({ status: 'awaiting_payment', expires_at: expired, review_reason: null, paid_at: null, ...x });
  const p = (x = {}) => ({ status: 'created', raw_lookup: null, last_verify_at: null, ...x });
  const after = '2026-12-02T11:00:00Z', before = '2026-12-02T09:00:00Z';
  assert.equal(orders.canStartAgain(o({ expires_at: open }), p({ status: 'failed' }), now), true);
  assert.equal(orders.canStartAgain(o(), p(), now), false, 'expired + pending (never looked up) is not terminal');
  assert.equal(orders.canStartAgain(o(), p({ last_verify_at: before, raw_lookup: { decision: { reason: 'no_transaction' } } }), now), false, 'lookup before expiry');
  assert.equal(orders.canStartAgain(o(), p({ last_verify_at: after, raw_lookup: { decision: { reason: 'no_transaction' } } }), now), true);
  assert.equal(orders.canStartAgain(o(), p({ last_verify_at: after, raw_lookup: { decision: { reason: 'lookup_error' } } }), now), false, 'unknown outcome');
  assert.equal(orders.canStartAgain(o({ expires_at: open }), p({ last_verify_at: after, raw_lookup: { decision: { reason: 'no_transaction' } } }), now), false, 'not expired yet');
  assert.equal(orders.canStartAgain(o({ review_reason: 'late' }), p({ status: 'failed' }), now), false);
  assert.equal(orders.canStartAgain(o(), p({ status: 'mismatch' }), now), false);
  assert.equal(orders.canStartAgain(o(), p({ status: 'paid' }), now), false);
  assert.equal(orders.canStartAgain(o({ status: 'cancelled' }), p({ status: 'failed' }), now), false);
  assert.equal(orders.canStartAgain(o(), null, now), false);
});

// Minimal in-memory stand-in for the supabase-js calls used by retryConfirmations.
function fakeDb(tables) {
  return { from(name) {
    const rows = tables[name];
    let mode = 'select', patch = null, filters = [], sorts = [], lim = Infinity;
    const q = {
      select() { return q; }, limit(n) { lim = n; return q; },
      not(c, op, v) { filters.push(r => r[c] !== null); return q; },
      is(c, v) { filters.push(r => r[c] === v); return q; },
      eq(c, v) { filters.push(r => r[c] === v); return q; },
      order(c, o = {}) { sorts.push([c, o]); return q; },
      update(p) { mode = 'update'; patch = p; return q; },
      insert(r) { rows.push(r); return Promise.resolve({ error: null }); },
      then(res, rej) {
        let hit = rows.filter(r => filters.every(f => f(r)));
        if (mode === 'update') { hit.forEach(r => Object.assign(r, patch)); return Promise.resolve({ data: hit.map(r => ({ id: r.id })), error: null }).then(res, rej); }
        hit = [...hit].sort((a, b) => { for (const [c, o] of sorts) { const x = a[c], y = b[c]; if (x === y) continue;
          if (x === null) return o.nullsFirst ? -1 : 1; if (y === null) return o.nullsFirst ? 1 : -1; return x < y ? -1 : 1; } return 0; });
        return Promise.resolve({ data: hit.slice(0, lim), error: null }).then(res, rej);
      },
    };
    return q;
  } };
}

test('confirmation retries: fair rotation with backoff, cap, ready still served, terminal statuses closed with audit', async () => {
  const t0 = Date.parse('2026-12-02T12:00:00Z');
  const mk = (i, x = {}) => ({ id: `o${i}`, status: 'paid', paid_at: new Date(t0 - 3600_000 + i).toISOString(), notified_at: null, notify_skipped: null,
    notify_attempts: 0, notify_last_at: null, ...x });
  const tables = { store_orders: [1, 2, 3, 4, 5, 6].map(i => mk(i)), audit_log: [] };
  tables.store_orders.push(mk(7, { status: 'ready' }), mk(8, { status: 'cancelled' }), mk(9, { paid_at: new Date(t0 - 3 * 86400_000).toISOString() }));
  const db = fakeDb(tables);
  const rec = load('lib/store/reconcile.ts', { '@/lib/supabase': { getSupabaseAdmin: () => db }, '@/lib/payments/upay': {}, '@/lib/payments/upay-service': {},
    './settle': {}, './notify': { NOTIFY_MAX: 5, NOTIFY_BACKOFF_MS: 15 * 60_000 }, './flags': {} });
  const tried = [];
  const failing = async (id, opts) => { assert.equal(opts.claimed, true); tried.push(id); return 'failed'; };
  const run = (ms) => rec.retryConfirmations({ errors: 0 }, new Date(t0 + ms), failing);
  await run(0);
  assert.deepEqual(tried.splice(0), ['o1', 'o2', 'o3', 'o4', 'o5'], 'five per run, oldest first');
  const by = id => tables.store_orders.find(o => o.id === id);
  assert.deepEqual([by('o8').notify_skipped, by('o9').notify_skipped], ['status', 'window']);
  assert.deepEqual(tables.audit_log.map(a => [a.entity_id, a.action, a.metadata.reason]).sort(),
    [['o8', 'store_paid_confirmation_skipped', 'status'], ['o9', 'store_paid_confirmation_skipped', 'window']]);
  await run(60_000);
  assert.deepEqual(tried.splice(0), ['o6', 'o7'], 'never-tried rows go first; the failing five are in backoff; ready is served');
  for (let k = 1; k <= 6; k++) await run(k * 24 * 3600_000 / 24);
  assert.ok(tables.store_orders.filter(o => o.id <= 'o7' && o.id !== 'o8').every(o => o.notify_attempts <= 5));
  await run(30 * 3600_000);
  assert.ok(['o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7'].every(id => by(id).notify_skipped), 'every row ends sent or explicitly skipped');
  const before = tried.length; await run(40 * 3600_000); assert.equal(tried.length, before, 'closed rows are not retried');
});

test('direct confirmation after settlement shares the cap, backoff and closure with the cron retry', async () => {
  const t0 = Date.parse('2026-12-02T12:00:00Z');
  const row = { id: 'd1', number: 'MKS-100001', total_agorot: 4990, language: 'he', phone: '+972501234567', status: 'paid', notified_at: null,
    notify_skipped: null, notify_attempts: 0, notify_last_at: null, paid_at: new Date(t0).toISOString() };
  const db = fakeDb({ store_orders: [row] });
  db.from = ((orig) => (n) => { const q = orig(n); q.maybeSingle = () => q.then(r => ({ data: r.data?.[0] ?? null, error: r.error })); return q; })(db.from);
  const sends = [];
  const notify = load('lib/store/notify.ts', { '@/lib/supabase': { getSupabaseAdmin: () => db }, '@/lib/moxo/notification': { notifyOnce: async () => { sends.push(1); return 'failed'; } },
    './flags': { storeWhatsAppEnabled: () => true }, './shared': shared });
  const at = (ms) => notify.notifyStorePaid('d1', { now: new Date(t0 + ms) });
  assert.equal(await at(0), 'failed'); assert.equal(row.notify_attempts, 1);
  assert.equal(await at(60_000), 'skipped', 'replayed IPN inside the backoff does not send');
  assert.equal(await at(16 * 60_000), 'failed'); assert.equal(row.notify_attempts, 2);
  row.notify_attempts = 5; row.notify_last_at = null;
  assert.equal(await at(10 * 3600_000), 'skipped', 'cap applies to the direct path');
  row.notify_attempts = 1; row.notify_skipped = 'status';
  assert.equal(await at(20 * 3600_000), 'skipped', 'closed rows are never sent');
  assert.equal(sends.length, 2);
});
