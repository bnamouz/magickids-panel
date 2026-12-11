// Offline: the WhatsApp answer to whoever paid on a payment link. No provider or database is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const compile = (path, overrides) => {
  const m = { exports: {} };
  new Function('require', 'module', 'exports', ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(n => overrides[n] ?? require(n), m, m.exports);
  return m.exports;
};

// A tiny in-memory stand-in for the service-role client: only what notifyPayer reads.
const tables = { payment_links: [], upay_payments: [], treatment_plan_links: [], moxo_requests: [] };
let failTable = null;
const from = (table) => {
  const filters = [];
  const run = () => failTable === table ? { data: null, error: { message: 'down' } } : { data: tables[table].filter(r => filters.every(f => f(r))), error: null };
  const q = {
    select: () => q, order: () => q, limit: () => q,
    eq: (k, v) => (filters.push(r => r[k] === v), q),
    in: (k, v) => (filters.push(r => v.includes(r[k])), q),
    maybeSingle: async () => { const r = run(); return r.error ? r : { data: r.data[0] ?? null, error: null }; },
    then: (ok, bad) => Promise.resolve(run()).then(ok, bad),
  };
  return q;
};
const sent = [];
const outbox = new Map();
const notifyOnce = async (id, phone, text, opts) => {
  if (outbox.has(id)) return outbox.get(id);
  outbox.set(id, 'accepted'); sent.push({ id, phone, text, opts });
  return 'accepted';
};
const closedDates = compile('lib/moxo/closed-dates.ts', {});
const R = compile('lib/payments/payer-receipt.ts', {
  '@/lib/moxo/closed-dates': closedDates,
  '@/lib/supabase': { getSupabaseAdmin: () => ({ from }) },
  '@/lib/moxo/notification': { notifyOnce },
});

const NOW = new Date('2026-12-11T09:17:00Z');
const ago = (min) => new Date(NOW.getTime() - min * 60_000).toISOString();
const link = (o = {}) => ({ id: 'L1', category: 'clinic_moxo_first', prescription_id: null, name: 'דנה דוגמה', child_name: 'דנה דוגמה', phone: '+972500000001',
  language: 'he', amount_agorot: 47_200, upay_payment_id: 'P1', paid_at: ago(1), review_reason: null, redacted_at: null, ...o });
const pay = (o = {}) => ({ id: 'P1', reference: 'MK-ABCDEFGHJK', purpose: 'payment_link', target_id: 'L1', status: 'paid', created_at: ago(2), paid_at: ago(1), raw_ipn: null, raw_return: null, ...o });
const reset = (l = link(), p = pay(), extra = {}) => {
  tables.payment_links = [l]; tables.upay_payments = [p]; tables.treatment_plan_links = extra.plan ?? []; tables.moxo_requests = extra.moxo ?? [];
  sent.length = 0; outbox.clear(); failTable = null;
};
const withFlag = async (value, fn) => {
  const before = process.env.UPAY_PAYER_WHATSAPP_ENABLED;
  if (value === undefined) delete process.env.UPAY_PAYER_WHATSAPP_ENABLED; else process.env.UPAY_PAYER_WHATSAPP_ENABLED = value;
  try { return await fn(); } finally { if (before === undefined) delete process.env.UPAY_PAYER_WHATSAPP_ENABLED; else process.env.UPAY_PAYER_WHATSAPP_ENABLED = before; }
};

test('which message a payment calls for: paid, review, declined only after 30 quiet minutes, otherwise none', () => {
  assert.equal(R.receiptKind(link(), pay(), NOW), 'paid');
  assert.equal(R.receiptKind(link({ paid_at: ago(7 * 60) }), pay({ paid_at: ago(7 * 60), created_at: ago(7 * 60 + 2) }), NOW), null, 'an old payment is never announced');
  assert.equal(R.receiptKind(link({ paid_at: ago(1), review_reason: 'duplicate' }), pay(), NOW), 'paid', 'a later duplicate flag does not change the accepted payment');
  assert.equal(R.receiptKind(link({ phone: null }), pay(), NOW), null);
  assert.equal(R.receiptKind(link({ redacted_at: ago(1) }), pay(), NOW), null);
  assert.equal(R.receiptKind(link({ prescription_id: 'rx', category: 'prescription' }), pay({ purpose: 'prescription_renewal' }), NOW), null);
  assert.equal(R.receiptKind(link({ upay_payment_id: 'other' }), pay(), NOW), null, 'only the payment bound to the link');
  assert.equal(R.receiptKind(link({ paid_at: null, review_reason: 'late' }), pay(), NOW), 'review');
  assert.equal(R.receiptKind(link({ paid_at: null }), pay({ status: 'mismatch', paid_at: null }), NOW), 'review');
  assert.equal(R.receiptKind(link({ paid_at: null }), pay({ status: 'created', paid_at: null, created_at: ago(90) }), NOW), null, 'an abandoned checkout gets no message');
  const failed = (o) => pay({ status: 'failed', paid_at: null, ...o });
  assert.equal(R.receiptKind(link({ paid_at: null }), failed({ created_at: ago(10) }), NOW), null);
  assert.equal(R.receiptKind(link({ paid_at: null }), failed({ created_at: ago(31) }), NOW), 'declined');
  assert.equal(R.receiptKind(link({ paid_at: null }), failed({ created_at: ago(90), raw_ipn: { received_at: ago(5) } }), NOW), null, 'a fresh callback restarts the wait');
  assert.equal(R.receiptKind(link({ paid_at: null }), failed({ created_at: ago(90), raw_return: { received_at: ago(45) } }), NOW), 'declined');
  assert.equal(R.receiptKind(link({ paid_at: null }), failed({ created_at: ago(25 * 60) }), NOW), null);
});

test('MOXO appointment state of the payer: approved time, requested time, or none when it passed', () => {
  const row = (o) => ({ status: 'pending', scheduled_at: null, preferred_start: null, preferred_date: null, created_at: ago(60), ...o });
  assert.deepEqual(R.moxoSlot([], NOW), { state: 'none' });
  // A request whose day passed and a newer one that is still ahead: the newer one is quoted.
  assert.deepEqual(R.moxoSlot([row({ preferred_start: '2026-12-01T10:00:00Z', preferred_date: '2026-12-01', created_at: ago(30_000) }),
    row({ preferred_start: '2027-01-07T07:00:00Z', preferred_date: '2027-01-07' })], NOW), { state: 'requested', at: '2027-01-07T07:00:00Z', date: null });
  assert.deepEqual(R.moxoSlot([row({ preferred_start: '2026-12-01T10:00:00Z', preferred_date: '2026-12-01' })], NOW), { state: 'none' });
  assert.deepEqual(R.moxoSlot([row({ preferred_date: '2026-12-15' })], NOW), { state: 'requested', at: null, date: '2026-12-15' });
  assert.deepEqual(R.moxoSlot([row({ preferred_date: '2026-12-11' })], NOW), { state: 'none' }, 'today without an hour is not quoted');
  assert.deepEqual(R.moxoSlot([row({ preferred_start: '2027-01-07T07:00:00Z' }), row({ status: 'approved', scheduled_at: '2026-12-17T08:00:00Z' })], NOW),
    { state: 'approved', at: '2026-12-17T08:00:00Z', date: null });
  assert.deepEqual(R.moxoSlot([row({ status: 'approved', scheduled_at: '2026-12-08T08:00:00Z' })], NOW), { state: 'none' });
  // A day without MOXO tests is never quoted back; an older request on an open day does not stand in for it.
  assert.deepEqual(R.moxoSlot([row({ preferred_start: '2026-12-31T07:00:00Z', preferred_date: '2026-12-31' })], NOW), { state: 'closed' });
  assert.deepEqual(R.moxoSlot([row({ preferred_date: '2026-12-24' }), row({ preferred_start: '2026-12-22T07:00:00Z', created_at: ago(900) })], NOW), { state: 'closed' });
  assert.deepEqual(R.moxoSlot([row({ preferred_start: '2026-12-29T07:00:00Z' })], NOW).state, 'requested');
  assert.equal(R.slotText({ state: 'requested', at: '2027-01-07T07:00:00Z', date: null }, 'he'), 'יום חמישי, 07.01.2027 בשעה 09:00');
  assert.equal(R.slotText({ state: 'requested', at: null, date: '2026-12-15' }, 'en'), 'Tuesday, 15.12.2026');
  assert.match(R.slotText({ state: 'approved', at: '2026-07-02T06:00:00Z', date: null }, 'ar'), /02\.07\.2026 الساعة 09:00$/, 'summer time and Latin digits');
});

test('the paid message: amount, service, reference, and where the MOXO appointment stands', () => {
  const base = { language: 'he', name: 'דנה דוגמה', childName: 'דנה דוגמה', category: 'clinic_moxo_first', amountAgorot: 47_200, reference: 'MK-ABCDEFGHJK' };
  const requested = R.payerReceiptText('paid', { ...base, slot: { state: 'requested', at: '2027-01-07T07:00:00Z', date: null } });
  assert.equal(requested, [
    'שלום דנה דוגמה, כאן מכון ילדי הקסם.\nהתשלום התקבל ואומת, תודה.',
    'סכום: 472 ₪\nעבור: מבדק MOXO במכון, שלב ראשון בלבד\nאסמכתה: MK-ABCDEFGHJK',
    'המועד שביקשתם: יום חמישי, 07.01.2027 בשעה 09:00. המועד עדיין ממתין לאישור המכון, והודעת אישור תישלח בנפרד.\nאם המועד כבר אינו מתאים, אפשר לבחור מועד אחר כאן:\nhttps://app.magickidsinstitute.com/moxo?lang=he&paid=1&stages=first\nאין צורך לשלם שוב. המועד ייקבע רק לאחר אישור המכון בהודעה נפרדת.',
    'לבירורים: 054-402-0043.',
  ].join('\n\n'));
  const none = R.payerReceiptText('paid', { ...base, category: 'clinic_moxo', amountAgorot: 94_400, childName: 'יוסי דוגמה', slot: { state: 'none' } });
  assert.match(none, /סכום: 944 ₪\nעבור: מבדק MOXO במכון, שני השלבים\nשם הילד\/ה: יוסי דוגמה\n/);
  assert.match(none, /עדיין לא נבחר מועד למבדק\. לבחירת יום ושעה מועדפים:\nhttps:\/\/app\.magickidsinstitute\.com\/moxo\?lang=he&paid=1&stages=both\n/);
  const approved = R.payerReceiptText('paid', { ...base, slot: { state: 'approved', at: '2026-12-17T08:00:00Z', date: null } });
  const closed = R.payerReceiptText('paid', { ...base, slot: { state: 'closed' } });
  assert.match(closed, /במועד שביקשתם לא מתקיימים מבדקים במכון\. אפשר לבחור כל יום ושעה אחרים כאן:\nhttps:\/\/app\.magickidsinstitute\.com\/moxo\?lang=he&paid=1&stages=first\n/);
  assert.ok(!/\d{2}\.\d{2}\.\d{4}/.test(closed), 'no date is quoted');
  assert.match(approved, /מועד המבדק שנקבע: יום חמישי, 17\.12\.2026 בשעה 10:00\./);
  assert.ok(!approved.includes('/moxo'), 'an approved time needs no link');
  const therapy = R.payerReceiptText('paid', { ...base, category: 'therapy', amountAgorot: 2710, slot: null });
  assert.match(therapy, /סכום: 27\.10 ₪\nעבור: טיפול\n/);
  assert.ok(!therapy.includes('http'), 'no link for payments without a time to choose');
  for (const language of ['he', 'ar', 'en']) for (const kind of ['paid', 'declined', 'review']) {
    const text = R.payerReceiptText(kind, { ...base, language, slot: { state: 'none' } });
    assert.ok(!/[!]|מומח|מבטיח/.test(text), `${language}/${kind}: plain wording`);
    assert.ok(text.includes('MK-ABCDEFGHJK') && text.includes('054-402-0043') && text.length < 900);
    assert.equal(text.includes('472'), kind !== 'review', 'a payment under review does not quote an amount');
    assert.equal(text.includes('/moxo?'), kind === 'paid');
  }
  assert.match(R.payerReceiptText('paid', { ...base, language: 'ar', slot: { state: 'none' } }), /moxo\?lang=ar&paid=1&stages=first/);
  assert.match(R.payerReceiptText('declined', base), /התשלום בכרטיס לא הושלם, ולא נרשם אצלנו תשלום\./);
  assert.match(R.payerReceiptText('review', base), /אין לשלם שוב\./);
  assert.match(R.payerReceiptText('paid', { ...base, name: null, category: 'other', slot: null }), /^שלום, כאן מכון ילדי הקסם\./);
});

test('sending: off by default, once per payment and outcome, from the institute number', async () => {
  const moxo = [{ phone: '+972500000001', status: 'pending', scheduled_at: null, preferred_start: '2027-01-07T07:00:00Z', preferred_date: '2026-12-24', created_at: ago(600) },
    { phone: '+972500000002', status: 'approved', scheduled_at: '2026-12-15T08:00:00Z', preferred_start: null, preferred_date: null, created_at: ago(5) }];
  reset(link(), pay(), { moxo });
  assert.equal(await withFlag(undefined, () => R.notifyPayer(pay(), { now: NOW })), 'disabled');
  assert.equal(sent.length, 0);
  await withFlag('1', async () => {
    assert.equal(await R.notifyPayer(pay(), { now: NOW }), 'accepted');
    assert.equal(await R.notifyPayer(pay(), { now: NOW }), 'accepted', 'IPN and browser return both call it');
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0].id, sent[0].phone, sent[0].opts], ['pay-receipt:P1:paid', '+972500000001', { sender: 'institute' }]);
    assert.match(sent[0].text, /המועד שביקשתם: יום חמישי, 07\.01\.2027 בשעה 09:00/, "matched by the payer's own number only");
    // The requests cannot be read: the receipt still leaves, with the link.
    reset(link(), pay(), { moxo }); failTable = 'moxo_requests';
    assert.equal(await R.notifyPayer(pay(), { now: NOW }), 'accepted');
    assert.match(sent[0].text, /עדיין לא נבחר מועד למבדק/);
    // A treatment-plan card attempt keeps its own confirmation.
    reset(link(), pay(), { plan: [{ link_id: 'L1' }] });
    assert.equal(await R.notifyPayer(pay(), { now: NOW }), 'skipped');
    // Nothing is guessed when the binding cannot be read, and other purposes are ignored.
    reset(); failTable = 'treatment_plan_links';
    assert.equal(await R.notifyPayer(pay(), { now: NOW }), 'skipped');
    reset();
    assert.equal(await R.notifyPayer({ ...pay(), purpose: 'store_order' }, { now: NOW }), 'skipped');
    assert.equal(await R.notifyPayer(null), 'skipped');
    assert.equal(sent.length, 0);
    // Declined and review use their own keys, so a later success is still announced.
    reset(link({ paid_at: null }), pay({ status: 'failed', paid_at: null, created_at: ago(40) }));
    assert.equal(await R.notifyPayer(pay(), { now: NOW }), 'accepted');
    assert.equal(sent[0].id, 'pay-receipt:P1:declined');
    tables.payment_links = [link()]; tables.upay_payments = [pay()];
    assert.equal(await R.notifyPayer(pay(), { now: NOW }), 'accepted');
    assert.deepEqual(sent.map(s => s.id), ['pay-receipt:P1:declined', 'pay-receipt:P1:paid']);
  });
});

test('days without MOXO tests: not offered to families or staff, refused by the server', () => {
  assert.deepEqual([...closedDates.MOXO_CLOSED_DATES], ['2026-12-24', '2026-12-25', '2026-12-30', '2026-12-31']);
  assert.ok(closedDates.moxoClosedAt('2026-12-30T22:30:00Z'), 'half past midnight on the 31st in Israel');
  assert.ok(!closedDates.moxoClosedAt('2026-12-29T07:00:00Z') && !closedDates.moxoClosedDate(null) && !closedDates.moxoClosedAt('x'));
  const schedule = compile('lib/moxo/schedule.ts', { '@/lib/booking/schedule': compile('lib/booking/schedule.ts', {}), './closed-dates': closedDates });
  const dates = schedule.moxoDates(NOW);
  assert.deepEqual(dates.slice(0, 7), ['2026-12-15', '2026-12-17', '2026-12-22', '2026-12-29', '2027-01-05', '2027-01-07', '2027-01-12']);
  assert.match(readFileSync('components/moxo/ApproveRequest.tsx', 'utf8'), /const dates=moxoDates\(\)/, 'the staff choose from the same list');
  const { moxoSchema } = compile('lib/moxo/schema.ts', { '@/lib/shared/national-id': compile('lib/shared/national-id.ts', {}), './closed-dates': closedDates });
  const ok = { id: '00000000-0000-4000-8000-000000000001', patient_name: 'ילד דמה', contact_name: 'הורה דמה', national_id: '000000018', phone: '+972500000001', language: 'he', consent: true };
  assert.ok(moxoSchema.safeParse({ ...ok, preferred_date: '2026-12-29', preferred_start: '2026-12-29T07:00:00.000Z' }).success);
  assert.ok(moxoSchema.safeParse(ok).success);
  assert.ok(!moxoSchema.safeParse({ ...ok, preferred_date: '2026-12-24' }).success);
  assert.ok(!moxoSchema.safeParse({ ...ok, preferred_date: '2026-12-29', preferred_start: '2026-12-31T07:00:00.000Z' }).success);
});

test('wiring: settlement and the reconcile run call the payer message; the paid MOXO form has no payment step', () => {
  const stage3 = readFileSync('lib/payments/stage3.ts', 'utf8');
  const settle = stage3.slice(stage3.indexOf('export async function settleStage3'), stage3.indexOf('export async function auditPaidStage3'));
  assert.match(settle, /stage3_settle[\s\S]*notifyPayer\(payment\)/, 'only after the settlement succeeded');
  assert.match(stage3, /checked\.row\.status === 'failed'\) await import\('\.\/payer-receipt'\)/);
  assert.match(stage3, /if \(receipts\) \{/);
  const form = readFileSync('components/moxo/RequestForm.tsx', 'utf8');
  assert.match(form, /if\(sheli==='no'&&!paid\)\{/);
  assert.match(form, /useState<''\|'yes'\|'no'>\(paid\?'no':''\)/);
  assert.match(readFileSync('app/moxo/page.tsx', 'utf8'), /paid=\{searchParams\.paid==='1'\}/);
  // A payer came to choose a time, so the day and hour are mandatory there and optional in the ordinary form.
  assert.match(form, /name="preferred_date" required=\{paid\}/);
  assert.match(form, /name="preferred_time" required=\{paid\}/);
});
