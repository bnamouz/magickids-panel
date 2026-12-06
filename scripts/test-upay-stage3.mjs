// Offline with the real Stage 3 migration. Provider calls are not made.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';
import ts from 'typescript';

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
await pg.exec(sql('20261123120000_prescription_renewals'));
await pg.exec(sql('20261129120000_upay_payments'));
await pg.exec(sql('20261130090000_adhd_card_payments'));
await pg.exec(sql('20261130150000_upay_stage3'));
await pg.exec(sql('20261205200000_clinic_moxo_payment'));
await pg.exec(sql('20261206120000_clinic_moxo_first_stage'));

const query = (text, args = []) => pg.query(text, args);
const one = async (text, args) => (await query(text, args)).rows[0];
const actor = randomUUID();
const hash = (n) => n.toString(16).padStart(64, '0');
const ref = (n) => `MK-ABCDEFGHJ${n}`;
const staff = (n, key = randomUUID()) => one(`insert into payment_links
  (category, amount_agorot, token_hash, name, phone, note, language, created_by, idempotency_key)
  values('home_moxo',94400,$1,'Demo Parent','+972500000000','Demo','he',$2,$3) returning *`, [hash(n), actor, key]);
const rx = (patient = '123456782', extra = {}) => one(`insert into prescription_renewal_requests
  (id,months,amount_ils,payment_method,patient_name,patient_id,birth_date,contact_name,phone,fund,medication,recognition,summary_paths,ip_hash)
  values ($1,1,354,'card','Demo Child',$2,'2015-03-04','Demo Parent','+972500000000','clalit','Demo','${extra.unknown ? 'unknown' : 'diagnosed'}','{}','demo') returning *`,
  [randomUUID(), patient]);
const rxLink = (id, n) => one(`insert into payment_links (category, amount_agorot, token_hash, language, prescription_id)
  values('prescription',35400,$1,'ar',$2) returning *`, [hash(n), id]);
const checkout = (link, n, reference = n) => one('select stage3_checkout($1,$2,$3) as state', [link.id, hash(n), ref(reference)]);
const linkRow = (id) => one('select * from payment_links where id=$1', [id]);
const payRow = (id) => one('select * from upay_payments where target_id=$1', [id]);
const rxRow = (id) => one('select * from prescription_renewal_requests where id=$1', [id]);
const credit = (id, cashier) => one(`update upay_payments set status='paid',paid_at=now(),upay_cashierid=$2
  where target_id=$1 returning *`, [id, cashier]);
const settle = (p) => one('select stage3_settle($1) as settled', [p.id]);

test('only service role can reach the ledger or charge-binding RPC', async () => {
  for (const role of ['anon', 'authenticated']) {
    const row = await one(`select has_table_privilege($1,'public.payment_links','SELECT') as ledger,
      has_function_privilege($1,'public.stage3_checkout(uuid,text,text)','EXECUTE') as checkout,
      has_function_privilege($1,'public.stage3_settle(uuid)','EXECUTE') as settle`, [role]);
    assert.deepEqual(row, { ledger: false, checkout: false, settle: false });
  }
});

test('staff creation is audited atomically, idempotency rejects duplicate action, and rotation invalidates old token', async () => {
  const key = randomUUID(), l = await staff(1, key);
  await assert.rejects(staff(11, key), /duplicate key/);
  assert.deepEqual(await one('select action,metadata from audit_log where entity_id=$1', [l.id]),
    { action: 'payment_link_created', metadata: {} });
  assert.equal((await one(`select stage3_change_link($1,$2,'rotate',$3) as changed`, [l.id, actor, hash(2)])).changed, true);
  assert.equal((await linkRow(l.id)).generation, 2);
  assert.equal((await checkout(l, 1, 'A')).state, 'closed');
  const concurrent = await Promise.all([checkout(l, 2, 'A'), checkout(l, 2, 'B')]);
  assert.deepEqual(concurrent.map(x => x.state).sort(), ['closed', 'started']);
  assert.equal((await one(`select stage3_change_link($1,$2,'rotate',$3) as changed`, [l.id, actor, hash(3)])).changed, false);
  assert.equal((await payRow(l.id)).expected_amount, '944.00');
  assert.equal((await one(`select stage3_change_link($1,$2,'revoke') as changed`, [l.id, actor])).changed, true);
  const p = await credit(l.id, '101');
  assert.equal((await settle(p)).settled, true);
  assert.equal((await linkRow(l.id)).review_reason, 'late');
  assert.equal((await linkRow(l.id)).paid_at, null);
});

test('Rx requires a summary when unknown, blocks overlapping applications, and payment does not issue the prescription', async () => {
  await assert.rejects(rx('111111111', { unknown: true }), /prescription_summary_required/);
  const r = await rx(), l = await rxLink(r.id, 4);
  await assert.rejects(rx(), /prescription_payment_in_progress/);
  assert.equal((await checkout(l, 4, 'C')).state, 'started');
  assert.equal((await rxRow(r.id)).status, 'awaiting_card');
  assert.equal((await rxRow(r.id)).proof_path, null);
  const p = await credit(l.id, '102');
  assert.equal((await settle(p)).settled, true);
  assert.equal((await rxRow(r.id)).status, 'pending');
  const original = (await linkRow(l.id)).paid_at;
  await query(`select stage3_flag_duplicate($1,array['102','103','104','not-a-cashier'])`, [p.id]);
  assert.equal((await settle(p)).settled, true);
  const updated = await linkRow(l.id);
  assert.equal(updated.review_reason, 'duplicate');
  assert.deepEqual(updated.extra_cashiers, ['103', '104']);
  assert.deepEqual(updated.paid_at, original);
  assert.equal((await payRow(l.id)).upay_cashierid, '102');
  assert.equal((await rxRow(r.id)).status, 'pending');
});

test('stale expiry cannot override an already verified payment; genuinely late capture goes to clinical review', async () => {
  const a = await rx('000000018'), good = await rxLink(a.id, 5);
  await checkout(good, 5, 'D');
  const accepted = await credit(good.id, '105');
  await query(`update payment_links set expires_at=$2::timestamptz + interval '1 millisecond' where id=$1`,
    [good.id, accepted.paid_at]);
  const b = await rx('000000026'), late = await rxLink(b.id, 6);
  await checkout(late, 6, 'E');
  await query(`update payment_links set expires_at=now() - interval '1 second' where id=$1`, [late.id]);
  await query(`select stage3_redact_links('{}', now())`);
  assert.equal((await rxRow(a.id)).status, 'awaiting_card');
  assert.equal((await rxRow(b.id)).status, 'card_expired');
  await settle(accepted);
  assert.equal((await rxRow(a.id)).status, 'pending');
  await settle(await credit(late.id, '106'));
  assert.equal((await rxRow(b.id)).status, 'card_review');
  assert.equal((await linkRow(late.id)).review_reason, 'late');
  await assert.rejects(rx('000000026'), /prescription_payment_in_progress/);
  assert.equal((await one('select stage3_close_rx_review($1,$2) as closed', [b.id, actor])).closed, true);
  assert.equal((await one('select stage3_close_rx_review($1,$2) as closed', [b.id, actor])).closed, false);
  assert.equal((await rxRow(b.id)).status, 'card_closed');
  assert.equal((await linkRow(late.id)).review_reason, 'late');
  assert.equal((await one(`select count(*)::int as n from audit_log where entity_id=$1 and action='prescription_payment_review_closed'`, [b.id])).n, 1);
  assert.equal((await rx('000000026')).status, 'uploading');
});

test('abandoned personal data clears only after retention and fresh negative lookup if attempted', async () => {
  const untouched = await staff(7), attempted = await staff(8);
  await checkout(attempted, 8, 'F');
  const p = await payRow(attempted.id);
  await query(`update payment_links set created_at=now()-interval '31 days', expires_at=now()-interval '17 days'
    where id in ($1,$2)`, [untouched.id, attempted.id]);
  await query('select stage3_redact_links(array[$1::uuid],now())', [p.id]);
  assert.equal((await linkRow(untouched.id)).name, null);
  assert.equal((await linkRow(attempted.id)).name, 'Demo Parent');
  await query(`update upay_payments set last_verify_at=now(),raw_lookup='{"decision":{"reason":"no_transaction"}}'
    where id=$1`, [p.id]);
  await query(`select stage3_redact_links(array[$1::uuid],now()-interval '1 minute')`, [p.id]);
  assert.equal((await linkRow(attempted.id)).phone, null);
  assert.equal((await linkRow(attempted.id)).note, null);
});

test('first ambiguous lookup retains only matching successful cashier IDs, without credit', async () => {
  const l = await staff(9);
  await checkout(l, 9, 'G');
  const lookup = {
    decision: { reason: 'multiple_paid' },
    transactions: [
      { cashierid: '107', transferstatus: 'S', productdescription: `${ref('G')} Demo` },
      { cashierid: '108', transferstatus: 'S', productdescription: `${ref('G')} Demo` },
      { cashierid: '109', transferstatus: 'S', productdescription: `${ref('H')} Other` },
      { cashierid: '110', transferstatus: 'R', productdescription: `${ref('G')} Declined` },
    ],
  };
  const p = await one(`update upay_payments set status='mismatch',raw_lookup=$2::jsonb where target_id=$1 returning *`, [l.id, lookup]);
  assert.equal((await settle(p)).settled, true);
  const ledger = await linkRow(l.id);
  assert.equal(ledger.review_reason, 'duplicate');
  assert.deepEqual(ledger.extra_cashiers.sort(), ['107', '108']);
  assert.equal(ledger.paid_at, null);
});

test('parent checkout commits source and attempt together, sets fixed price, and cannot replay its key or rebind to Rx', async () => {
  const key = randomUUID();
  const parent = (k, category, amount, n) => one(`select stage3_parent_checkout($1,$2,'Demo Payer','Demo Child',
    '+972500000000','ar',$3,$4,$5) as id`, [k, category, amount, hash(n), ref(String.fromCharCode(63 + n))]);
  const result = await parent(key, 'home_moxo', 100, 17); // The fixed price is enforced in SQL too.
  const l = await linkRow(result.id), p = await payRow(result.id);
  assert.equal(l.source, 'parent');
  assert.equal(l.child_name, 'Demo Child');
  assert.equal(l.amount_agorot, 94400);
  assert.equal(p.purpose, 'payment_link');
  assert.equal(p.expected_amount, '944.00');
  await assert.rejects(parent(key, 'therapy', 12345, 18), /payment_links_parent_intent/);
  await assert.rejects(parent(randomUUID(), 'therapy', 500001, 18), /check constraint/);
  await assert.rejects(parent(randomUUID(), 'prescription', 50000, 18), /check constraint/);
  const abroad = await parent(randomUUID(), 'abroad', 55555, 18);
  const consultation = await parent(randomUUID(), 'home_visit_phone', 100, 19);
  assert.equal((await payRow(abroad.id)).expected_amount, '555.55');
  assert.equal((await payRow(consultation.id)).expected_amount, '1.00');
  assert.equal((await one(`select count(*)::int as n from payment_links where source='parent'`)).n, 3);
  assert.equal((await one(`select stage3_change_link($1,$2,'rotate',$3) as rotated`,
    [l.id, actor, hash(19)])).rotated, false);
  await query(`update payment_links set created_at=now()-interval '31 days',expires_at=now()-interval '17 days' where id=$1`, [l.id]);
  await query(`update upay_payments set last_verify_at=now(),raw_lookup='{"decision":{"reason":"no_transaction"}}' where id=$1`, [p.id]);
  await query(`select stage3_redact_links(array[$1::uuid],now()-interval '1 minute')`, [p.id]);
  const redacted = await linkRow(l.id);
  assert.equal(redacted.child_name, null);
  assert.equal(redacted.name, null);
  assert.equal(redacted.phone, null);
});

test.after(() => pg.close());

const compile = (path, overrides) => {
  const m = { exports: {} };
  new Function('require', 'module', 'exports', ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(n => overrides[n] ?? require(n), m, m.exports);
  return m.exports;
};
const stage3 = compile('lib/payments/stage3.ts', {
  './upay': {},
  './upay-service': {},
  '@/lib/supabase': { getSupabaseAdmin: () => ({ async rpc(fn, params) {
    try { return { data: (await one(`select ${fn}($1,$2,$3) as value`, Object.values(params))).value, error: null }; }
    catch (error) { return { data: null, error }; }
  } }) },
});
const { NextRequest, NextResponse } = require('next/server');

test('public budgets meet real Stage 2 bucket constraint, and sessions are signed, scoped, secure and never sourced from ref', async () => {
  const before = process.env.BOOKING_HASH_SECRET;
  process.env.BOOKING_HASH_SECRET = 'fixture-only-'.repeat(4);
  try {
    const req = new NextRequest('https://pay.example.test/api/payment-links/status?ref=MK-ABCDEFGHJA');
    assert.equal(stage3.paymentSession(req), null);
    assert.equal(await stage3.budgetStage3(req, 'status'), true);
    assert.equal(await stage3.budgetAdminPaymentLinks(actor), true);
    for (let i = 0; i < 5; i++) assert.equal(await stage3.budgetParentPay(req, '+972500000000'), true);
    assert.equal(await stage3.budgetParentPay(req, '+972500000000'), false);
    assert.equal(await stage3.budgetParentPay(req, '+972500000001'), true);
    const id = randomUUID(), response = NextResponse.json({});
    stage3.setPaymentSession(response, { id, generation: 2 });
    const cookie = response.headers.get('set-cookie');
    assert.match(cookie, /__Host-mk_payment_status=.+; Path=\/;.*Secure; HttpOnly; SameSite=lax/i);
    const credentials = cookie.split(';')[0];
    const withCookie = (value) => new NextRequest(req.url, { headers: { cookie: value } });
    assert.deepEqual(stage3.paymentSession(withCookie(credentials)), { id, generation: 2 });
    assert.equal(stage3.paymentSession(withCookie(credentials.replace('.2.', '.3.'))), null);
    assert.equal(stage3.parseStage3Amount('944.01'), 94401);
    assert.equal(stage3.parseStage3Amount('0'), null);
    assert.equal(stage3.parseStage3Amount('944.001'), null);
  } finally {
    if (before === undefined) delete process.env.BOOKING_HASH_SECRET;
    else process.env.BOOKING_HASH_SECRET = before;
  }
});

test('MOXO at the institute is a second fixed-price parent payment, enforced in SQL', async () => {
  const parent = (category, amount, n) => one(`select stage3_parent_checkout($1,$2,'Demo Payer','Demo Child',
    '+972500000000','he',$3,$4,$5) as id`, [randomUUID(), category, amount, hash(n), `MK-CLNCMXABC${String.fromCharCode(65 + n % 26)}`]);
  const result = await parent('clinic_moxo', 100, 901);
  const l = await linkRow(result.id), p = await payRow(result.id);
  assert.equal(l.source, 'parent');
  assert.equal(l.category, 'clinic_moxo');
  assert.equal(l.amount_agorot, 94400);
  assert.equal(p.expected_amount, '944.00');
  // A row written around the function is held to the same price; the home test keeps its rule.
  const direct = (category, amount, n) => query(`insert into payment_links(idempotency_key,category,name,child_name,phone,language,amount_agorot,token_hash)
    values($1,$2,'Demo Payer','Demo Child','+972500000000','he',$3,$4)`, [randomUUID(), category, amount, hash(n)]);
  await assert.rejects(direct('clinic_moxo', 80000, 902), /payment_links_parent_rule/);
  await assert.rejects(direct('home_moxo', 80000, 903), /payment_links_parent_rule/);
  await assert.rejects(direct('unknown_type', 94400, 904), /payment_links_category_check/);
  // The first stage alone is a third fixed price: ₪472, whatever amount is sent.
  const first = await parent('clinic_moxo_first', 94400, 906);
  const fl = await linkRow(first.id), fp = await payRow(first.id);
  assert.equal(fl.category, 'clinic_moxo_first');
  assert.equal(fl.amount_agorot, 47200);
  assert.equal(fp.expected_amount, '472.00');
  await assert.rejects(direct('clinic_moxo_first', 94400, 907), /payment_links_parent_rule/);
  await assert.rejects(direct('clinic_moxo', 47200, 908), /payment_links_parent_rule/);
  await direct('therapy', 25000, 905);
  // The old unnamed rule is gone rather than left beside the new one.
  const rules = await query(`select conname from pg_constraint where conrelid='public.payment_links'::regclass
    and contype='c' and pg_get_constraintdef(oid) like '%94400%'`);
  assert.deepEqual(rules.rows.map(r => r.conname), ['payment_links_parent_rule']);
});

test('parent API rejects wrong origin, free text and fixed-price tampering, and grants a session only on a fresh claim', async () => {
  const before = process.env.BOOKING_HASH_SECRET;
  process.env.BOOKING_HASH_SECRET = 'fixture-only-'.repeat(4);
  try {
    const calls = [], used = new Set(), origin = 'https://payments.example.test';
    const route = compile('app/api/payment-links/parent/route.ts', { '@/lib/payments/stage3': {
      ...stage3, parentPayEnabled: () => true, budgetParentPay: async () => true,
      parentCheckout: async (input) => {
        calls.push(input);
        if (used.has(input.idempotencyKey)) return null;
        used.add(input.idempotencyKey);
        return { link: { id: randomUUID(), generation: 1 }, checkout: { action: `${origin}/fake-provider`, fields: {} } };
      },
    } });
    const fields = { idempotencyKey: randomUUID(), category: 'home_moxo', name: 'Demo Payer',
      childName: 'Demo Child', phone: '٠٥٠٥٥٥٥٥٥٥', language: 'ar', consent: true, website: '' };
    const post = (body, requester = origin) => route.POST(new NextRequest(`${origin}/api/payment-links/parent`, {
      method: 'POST', headers: { origin: requester, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }));
    assert.equal((await post(fields, 'https://different.example.test')).status, 403);
    for (const patch of [{ website: 'bot' }, { note: 'clinical text' }, { category: 'prescription' }, { amount: '1' },
      { consent: false }, { category: 'therapy', amount: '5000.01' }, { category: 'therapy', amount: '0.99' }]) {
      assert.equal((await post({ ...fields, ...patch })).status, 400);
    }
    assert.equal(calls.length, 0);
    const first = await post(fields);
    assert.equal(first.status, 201);
    assert.ok(first.headers.get('set-cookie'));
    assert.equal(calls[0].amountAgorot, 94400);
    assert.equal(calls[0].phone, '+972505555555');
    const firstText = await first.text();
    for (const secret of [fields.name, fields.childName, calls[0].phone, fields.idempotencyKey]) assert.ok(!firstText.includes(secret));
    const replay = await post({ ...fields, category: 'therapy', amount: '250.77' });
    assert.equal(replay.status, 409);
    assert.equal(replay.headers.get('set-cookie'), null);
    assert.deepEqual(await replay.json(), { error: 'already_started' });
    assert.equal((await post({ ...fields, idempotencyKey: randomUUID(), category: 'class', amount: '٢٥٠٫٧٧' })).status, 201);
    assert.equal(calls.at(-1).amountAgorot, 25077);
    for (const category of ['abroad', 'home_visit_phone']) {
      assert.equal((await post({ ...fields, idempotencyKey: randomUUID(), category, amount: '150.50' })).status, 201);
      assert.equal(calls.at(-1).amountAgorot, 15050);
    }
    // MOXO at the institute without Maccabi Sheli: the server sets the price, and a stated amount is refused.
    const n = calls.length;
    assert.equal((await post({ ...fields, idempotencyKey: randomUUID(), category: 'clinic_moxo', amount: '100' })).status, 400);
    assert.equal(calls.length, n);
    assert.equal((await post({ ...fields, idempotencyKey: randomUUID(), category: 'clinic_moxo' })).status, 201);
    assert.equal(calls.at(-1).amountAgorot, 94400);
    assert.equal(calls.at(-1).category, 'clinic_moxo');
    assert.equal((await post({ ...fields, idempotencyKey: randomUUID(), category: 'clinic_moxo_first', amount: '472' })).status, 400);
    assert.equal((await post({ ...fields, idempotencyKey: randomUUID(), category: 'clinic_moxo_first' })).status, 201);
    assert.equal(calls.at(-1).amountAgorot, 47200);
    assert.equal(calls.at(-1).category, 'clinic_moxo_first');
  } finally {
    if (before === undefined) delete process.env.BOOKING_HASH_SECRET;
    else process.env.BOOKING_HASH_SECRET = before;
  }
});

test('parent attempt survives a reload, fails closed without storage, matches before clearing, and has a TTL', () => {
  const { readParentAttempt, startParentAttempt, markParentHandoff, clearParentAttempt } =
    compile('components/payments/parent-checkout-attempt.ts', {});
  const map = new Map(), storage = () => ({
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: key => map.delete(key),
  });
  const unavailable = () => { throw Error('storage disabled'); };
  assert.equal(readParentAttempt(unavailable), 'unavailable');
  assert.equal(startParentAttempt(randomUUID(), unavailable), null);
  assert.equal(startParentAttempt(randomUUID(), () => ({ ...storage(), setItem() {} })), null);
  const key = randomUUID(), attempt = startParentAttempt(key, storage);
  assert.deepEqual(readParentAttempt(storage), attempt);
  assert.deepEqual(Object.keys(JSON.parse([...map.values()][0])), ['key', 'expires', 'handoff']);
  const stale = randomUUID();
  assert.equal(startParentAttempt(stale, storage), null);
  assert.equal(clearParentAttempt(stale, storage), false);
  assert.equal(markParentHandoff(stale, storage), false);
  assert.equal(markParentHandoff(key, storage), true);
  assert.equal(readParentAttempt(storage).handoff, true);
  assert.equal(clearParentAttempt(key, storage), true);
  const next = startParentAttempt(stale, storage, 1000);
  assert.equal(readParentAttempt(storage, next.expires - 1).key, stale);
  assert.equal(readParentAttempt(storage, next.expires), null);
  assert.equal(map.size, 0);
});

test('only an authenticated parent session for the same operation can confirm the browser correlation', async () => {
  const before = process.env.BOOKING_HASH_SECRET;
  process.env.BOOKING_HASH_SECRET = 'fixture-only-'.repeat(4);
  try {
    const key = randomUUID(), id = randomUUID(), other = randomUUID(), current = { id, generation: 1 };
    const res = NextResponse.json({});
    stage3.setPaymentSession(res, current);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const records = new Map([[id, { ...current, source: 'parent', idempotency_key: key, language: 'en',
      paid_at: new Date().toISOString(), upay_payment_id: randomUUID() }]]);
    const status = compile('app/api/payment-links/status/route.ts', { '@/lib/payments/stage3': {
      ...stage3, budgetStage3: async () => true, linkedStatus: async () => ({ status: 'paid' }),
      paymentLinkForSession: async s => records.get(s.id) ?? null,
    } });
    const get = (header, authenticated = true) => status.GET(new NextRequest('https://payments.example.test/api/payment-links/status', {
      headers: { ...(authenticated ? { cookie } : {}), ...(header ? { 'x-mk-parent-checkout': header } : {}) },
    }));
    assert.equal((await get(key, false)).status, 404);
    const body = await (await get(key)).json();
    assert.deepEqual(body, { status: 'paid', kind: 'parent', language: 'en', matchesParentCheckout: true });
    assert.ok(!JSON.stringify(body).includes(key));
    for (const header of [null, other]) assert.equal((await (await get(header)).json()).matchesParentCheckout, undefined);
    for (const source of ['staff', 'prescription']) {
      records.get(id).source = source;
      assert.equal((await (await get(key)).json()).matchesParentCheckout, undefined);
    }
  } finally {
    if (before === undefined) delete process.env.BOOKING_HASH_SECRET;
    else process.env.BOOKING_HASH_SECRET = before;
  }
});

test('treatment price comes from uniquely matched server catalog; reminder link needs both flags, omits personal/price data', () => {
  let parentEnabled = false;
  const therapy = compile('lib/therapists/therapist-time.ts', {
    '@/lib/supabase': {}, '@/lib/moxo/notification': {}, '@/lib/payments/stage3': { parentPayEnabled: () => parentEnabled },
    './parent-booking': {}, './workflow': {},
    '@/lib/booking/cancel-tokens': {}, '@/lib/booking/cancel-copy': {},
    './payment-step-core': compile('lib/therapists/payment-step-core.ts', {}),
  });
  const prices = therapy.parsePricing([
    { key: 'regular', label: 'Demo treatment', price: 99, duration: 45 },
    { key: 'extended', label: 'Demo treatment expanded', price: 135, duration: 45 },
  ]);
  assert.equal(therapy.serviceFor(prices, { duration_minutes: 45 }), undefined);
  assert.equal(therapy.serviceFor(prices, { availability: 'סוג טיפול: Demo treatment expanded · 0 ₪', duration_minutes: 45 }).price, 135);
  const old = process.env.UPAY_TREATMENT_CONFIRMATION_LINK_ENABLED;
  try {
    delete process.env.UPAY_TREATMENT_CONFIRMATION_LINK_ENABLED;
    assert.equal(therapy.treatmentConfirmationPaymentLine(), '');
    process.env.UPAY_TREATMENT_CONFIRMATION_LINK_ENABLED = '1';
    assert.equal(therapy.treatmentConfirmationPaymentLine(), '');
    parentEnabled = true;
    assert.equal(therapy.treatmentConfirmationPaymentLine(),
      'לתשלום בכרטיס אשראי: https://app.magickidsinstitute.com/pay?service=therapy&lang=he');
  } finally {
    if (old === undefined) delete process.env.UPAY_TREATMENT_CONFIRMATION_LINK_ENABLED;
    else process.env.UPAY_TREATMENT_CONFIRMATION_LINK_ENABLED = old;
  }
});

test('public API keeps bearer out of responses, claims checkout only on deliberate POST, and scopes status to the signed generation', async () => {
  const before = process.env.BOOKING_HASH_SECRET;
  process.env.BOOKING_HASH_SECRET = 'fixture-only-'.repeat(4);
  try {
    const bearer = stage3.newLinkToken(), id = randomUUID();
    const link = { id, generation: 1, prescription_id: null, amount_agorot: 94401, language: 'ar',
      paid_at: null, revoked_at: null, expires_at: new Date(Date.now() + 864e5).toISOString(),
      name: 'Demo Parent', note: 'Demo internal note', phone: '+972500000000', upay_payment_id: null };
    const origin = 'https://payments.example.test';
    let claims = 0;
    const overrides = { '@/lib/payments/stage3': {
      ...stage3, paymentLinksEnabled: () => true, budgetStage3: async () => true,
      paymentBase: (base) => base, paymentLinkByToken: async (token) => token === bearer ? { ...link } : null,
      linkedStatus: async () => link.upay_payment_id ? { status: 'created' } : null,
      paymentLinkForSession: async (session) => session.id === link.id && session.generation === link.generation ? { ...link } : null,
      linkCheckout: async () => {
        ++claims;
        link.upay_payment_id = randomUUID();
        return { action: `${origin}/fake-provider`, fields: {} };
      },
    } };
    const publicRoute = compile('app/api/payment-links/public/route.ts', overrides);
    const statusRoute = compile('app/api/payment-links/status/route.ts', overrides);
    const submit = (action, requester = origin) => publicRoute.POST(new NextRequest(`${origin}/api/payment-links/public`, {
      method: 'POST', headers: { origin: requester, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, token: bearer }),
    }));
    const status = (headers = {}) => statusRoute.GET(new NextRequest(`${origin}/api/payment-links/status?ref=MK-ABCDEFGHJA`, { headers }));
    assert.equal((await submit('checkout', 'https://different.example.test')).status, 403);
    assert.equal((await status()).status, 404);
    const viewed = await submit('view');
    assert.deepEqual(await viewed.json(), { amount: 944.01, language: 'ar', status: 'open', statusAvailable: false });
    assert.equal(viewed.headers.get('set-cookie'), null);
    assert.equal(claims, 0);
    const first = await submit('checkout');
    assert.equal(first.status, 200);
    const firstText = await first.text();
    for (const secret of [bearer, link.note, link.phone, link.name]) assert.ok(!firstText.includes(secret));
    const cookie = first.headers.get('set-cookie').split(';')[0];
    assert.deepEqual(await (await status({ cookie })).json(), { status: 'pending', kind: 'link', language: 'ar' });
    const repeat = await submit('checkout');
    assert.equal((await repeat.json()).checkout, undefined);
    assert.equal(claims, 1);
    ++link.generation;
    assert.equal((await status({ cookie })).status, 404);
  } finally {
    if (before === undefined) delete process.env.BOOKING_HASH_SECRET;
    else process.env.BOOKING_HASH_SECRET = before;
  }
});
