// Staff update on WhatsApp to whoever asked for a MOXO test: the ready replies, the endpoint, and the Maccabi Sheli question that feeds them.
// Usage: node --test scripts/test-moxo-update.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
function compile(relative, overrides = {}) {
  const source = fs.readFileSync(path.join(root, relative), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  const local = name => name.startsWith('@/') ? name.slice(2) : name.startsWith('./') || name.startsWith('../') ? path.relative(root, path.resolve(root, path.dirname(relative), name)) : null;
  const load = name => { const rel = local(name); if (!rel) return require(name); const file = ['.ts', '.tsx'].map(ext => rel + ext).find(f => fs.existsSync(path.join(root, f))); return file ? compile(file, overrides) : require(name); };
  new Function('require', 'module', 'exports', js)(name => name in overrides ? overrides[name] : load(name), module, module.exports);
  return module.exports;
}
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const { NextRequest } = require('next/server');
const templates = compile('lib/moxo/update-templates.ts');
const { MOXO_UPDATE_KEYS, MOXO_UPDATE_LABELS, moxoUpdateText, moxoPayLink } = templates;
const names = { contact: 'Synthetic parent', patient: 'Synthetic child' };

test('every ready reply exists in three languages, names the family and fits one message', () => {
  assert.deepEqual([...MOXO_UPDATE_KEYS], ['not_eligible', 'need_referral', 'referral_invalid', 'eligible', 'in_review', 'paid', 'free']);
  for (const key of MOXO_UPDATE_KEYS) {
    assert.ok(MOXO_UPDATE_LABELS[key].length > 5, key);
    for (const language of ['he', 'ar', 'en']) {
      const text = moxoUpdateText(key, language, names);
      assert.ok(text.includes('Synthetic parent') && text.includes('Synthetic child'), `${key}/${language}`);
      assert.ok(text.includes('MOXO'));
      // The staff dialog and the endpoint take up to 1000 characters.
      assert.ok(text.trim().length >= 2 && text.length <= 900, `${key}/${language} length ${text.length}`);
      assert.ok(!/undefined|\{|\}/.test(text), `${key}/${language}`);
      // Written without hyphens, as in the appointment confirmation: a hyphenated number is reordered inside Arabic text.
      if (key !== 'free') assert.ok(text.endsWith(' 0544020043.'), `${key}/${language}`);
    }
  }
});

test('the "no Maccabi Sheli" reply explains the two stages, states both prices and leads to the matching payment page in the family language', () => {
  assert.equal(moxoPayLink('he'), 'https://app.magickidsinstitute.com/pay?service=clinic_moxo');
  assert.equal(moxoPayLink('ar'), 'https://app.magickidsinstitute.com/pay?service=clinic_moxo&lang=ar');
  assert.equal(moxoPayLink('he', 'first'), 'https://app.magickidsinstitute.com/pay?service=clinic_moxo_first');
  assert.equal(moxoPayLink('en', 'first'), 'https://app.magickidsinstitute.com/pay?service=clinic_moxo_first&lang=en');
  const he = moxoUpdateText('not_eligible', 'he', names), ar = moxoUpdateText('not_eligible', 'ar', names), en = moxoUpdateText('not_eligible', 'en', names);
  assert.ok(he.includes('לפי מערכות מכבי אין זכאות') && he.includes('מכבי שלי') && he.includes('המבדק בתשלום מלא'));
  assert.ok(he.includes('1. שלב ראשון: מבדק ללא תרופה.\n2. שלב שני: מבדק עם תרופה.'));
  assert.ok(he.includes('- שני השלבים: 944 ₪ (800 ₪ + מע״מ).\n- שלב ראשון בלבד, ללא תרופה: 472 ₪ (400 ₪ + מע״מ).'));
  assert.ok(ar.includes('مكابي شيلي') && ar.includes('- المرحلتان معًا: 944 ₪') && ar.includes('- المرحلة الأولى فقط، بدون دواء: 472 ₪'));
  assert.ok(en.includes('Maccabi Sheli') && en.includes('- Both stages: ₪944') && en.includes('- Stage one only, without medication: ₪472'));
  for (const [language, text] of [['he', he], ['ar', ar], ['en', en]]) {
    // The link stands on its own line, so no punctuation ever becomes part of the address.
    assert.ok(text.includes(`\n${moxoPayLink(language)}\n`), language);
    assert.ok(text.includes(`\n${moxoPayLink(language, 'first')}\n`), language);
    assert.ok(!/[?&](name|phone|id)=/.test(text), 'no personal details in the link');
  }
  // The prices in the message are the prices the payment page charges.
  const fixed = compile('lib/payments/stage3.ts', { '@/lib/supabase': {}, 'next/server': {} }).FIXED_AGOROT;
  assert.equal(fixed.clinic_moxo, 94400); assert.equal(fixed.clinic_moxo_first, 47200);
});

function harness({ state = 'accepted', phone = '+972500000123' } = {}) {
  const audit = [], sent = [], id = randomUUID(); let staff = null;
  const db = { from: table => {
    let inserted = null; const filters = {};
    const q = { select() { return q; }, insert(v) { inserted = v; return q; }, eq(k, v) { filters[k] = v; return q; }, maybeSingle() { return q; },
      then(ok, bad) { return (async () => {
        if (inserted) { assert.equal(table, 'audit_log'); audit.push(inserted); return { data: null, error: null }; }
        assert.equal(table, 'moxo_requests');
        return { data: filters.id === id ? { id, phone } : null, error: null };
      })().then(ok, bad); } };
    return q; } };
  const route = compile('app/api/admin/moxo/route.ts', { '@/lib/supabase': { getSupabaseAdmin: () => db }, '@/lib/admin/auth': { getCurrentStaff: async () => staff },
    '@/lib/moxo/notification': { notifyOnce: async (...args) => { sent.push(args); return typeof state === 'function' ? state() : state; } },
    '@/lib/google-calendar': { getCalendarId: () => 'institute' }, '@/lib/moxo/calendar': { syncMoxoCalendar: async () => 'synced' } });
  const origin = 'https://app.test';
  const post = (body, from = origin) => route.POST(new NextRequest(`${origin}/api/admin/moxo`, { method: 'POST', headers: { origin: from, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  return { id, audit, sent, post, signIn: () => { staff = { id: randomUUID(), role: 'assistant' }; return staff; } };
}
const message = (id, over = {}) => ({ id, action: 'message', text: 'Synthetic update', template: 'in_review', request_id: randomUUID(), ...over });

test('only signed-in staff on the same origin can send an update, and only a valid one', async () => {
  const h = harness();
  assert.equal((await h.post(message(h.id))).status, 403);
  const staff = h.signIn();
  assert.equal((await h.post(message(h.id), 'https://elsewhere.test')).status, 403);
  for (const bad of [{ text: ' ' }, { text: 'x'.repeat(1001) }, { template: 'made_up' }, { request_id: 'nope' }, { phone: '+972500000999' }]) assert.equal((await h.post(message(h.id, bad))).status, 400);
  assert.equal((await h.post(message(randomUUID()))).status, 404);
  assert.equal(h.sent.length, 0); assert.equal(h.audit.length, 0);
  const body = message(h.id), res = await h.post(body);
  assert.equal(res.status, 200); assert.deepEqual(await res.json(), { sent: true });
  // One message, to the number saved with the request, from the institute WhatsApp, under the caller's one-time id.
  assert.deepEqual(h.sent, [[`moxo-msg:${body.request_id}`, '+972500000123', 'Synthetic update', { sender: 'institute' }]]);
  assert.deepEqual(h.audit, [{ actor_id: staff.id, actor_type: 'user', action: 'moxo_whatsapp_update', entity_type: 'moxo_request', entity_id: h.id, metadata: { template: 'in_review', length: 16, state: 'accepted' } }]);
  // The record keeps which reply was used and how long it was, never the text itself.
  assert.ok(!JSON.stringify(h.audit).includes('Synthetic update'));
});

test('an unclear send is reported as unclear and recorded; a refused one is not recorded; a non-mobile number is never contacted', async () => {
  for (const state of ['unknown', 'sending', () => { throw new Error('network'); }]) {
    const h = harness({ state }); h.signIn();
    const res = await h.post(message(h.id));
    assert.equal(res.status, 502); assert.deepEqual(await res.json(), { error: 'send_uncertain' });
    assert.equal(h.audit.length, state === 'sending' ? 0 : 1);
    if (h.audit.length) assert.equal(h.audit[0].metadata.state, 'unknown');
  }
  for (const [state, error] of [['failed', 'send_failed'], ['not_configured', 'not_configured'], ['unavailable', 'send_failed']]) {
    const h = harness({ state }); h.signIn();
    const res = await h.post(message(h.id));
    assert.equal(res.status, 502); assert.deepEqual(await res.json(), { error }); assert.equal(h.audit.length, 0);
  }
  const landline = harness({ phone: '+97243767285' }); landline.signIn();
  const res = await landline.post(message(landline.id));
  assert.equal(res.status, 400); assert.deepEqual(await res.json(), { error: 'not_mobile' }); assert.equal(landline.sent.length, 0);
});

test('the staff dialog sends one message per click and never repeats an unclear one', () => {
  const dialog = read('components/moxo/RequestUpdate.tsx');
  assert.ok(dialog.includes("action: 'message', text, template: key, request_id: requestId"));
  assert.ok(dialog.includes("if (data.error === 'send_uncertain') setLocked(true);"));
  assert.ok(dialog.includes('{!locked && <button'));
  assert.ok(dialog.includes('054-402-0043'));
  assert.equal(dialog.split('crypto.randomUUID()').length - 1, 1, 'one id per opened dialog, kept across retries');
  const page = read('app/admin/moxo/page.tsx');
  assert.ok(page.includes('await requireStaff()'));
  assert.ok(page.includes("in('category',['clinic_moxo','clinic_moxo_first']).not('paid_at','is',null)"));
  assert.ok(page.includes("row.stages==='first'") && page.includes("payment.category==='clinic_moxo_first'"));
  assert.ok(page.includes("suggested={row.via_maccabi?(row.referral_path?'in_review':'need_referral'):paidFor(row)?'paid':'not_eligible'}"));
});

test('the request form asks about Maccabi Sheli and the stages in three languages and sends a paid request on to the matching payment page', () => {
  const form = read('components/moxo/RequestForm.tsx');
  for (const price of ['944 ₪ (800 ₪ + מע״מ)', '944 ₪ (800 ₪ + ضريبة القيمة المضافة)', '₪944 (₪800 + VAT)']) assert.ok(form.includes(price), price);
  for (const price of ['472 ₪ (400 ₪ + מע״מ)', '472 ₪ (400 ₪ + ضريبة القيمة المضافة)', '₪472 (₪400 + VAT)']) assert.ok(form.includes(price), price);
  for (const key of [',stagesQuestion:', ',stagesWhy:', ',stagesBoth:', ',stagesFirst:', ',payNoteBoth:', ',payNoteFirst:']) assert.equal(form.split(key).length - 1, 3, key);
  // The stages are asked only of a paying family, and the answer travels with the request.
  assert.match(form, /sheli==='no'&&<fieldset[^>]*data-stages>/);
  assert.match(form, /name="stages" type="radio" required value=\{option\}/);
  assert.ok(form.includes("if(sheli==='no'&&stages)data.set('stages',stages);"));
  assert.ok(form.includes("if(sheli==='no'){"));
  assert.ok(form.includes('saveMoxoPayPrefill('));
  assert.ok(form.includes('location.assign(payUrl)'));
  const pay = read('components/payments/ParentCheckout.tsx');
  assert.ok(pay.includes("const categories = ['home_moxo', 'clinic_moxo', 'clinic_moxo_first', 'therapy',"));
  assert.ok(pay.includes("category === 'home_moxo' || category === 'clinic_moxo' || category === 'clinic_moxo_first'"));
  assert.ok(pay.includes("if (initialService && fromMoxoRequest(initialService)) setPrefill(readMoxoPayPrefill());"));
  assert.ok(pay.includes("category === 'clinic_moxo_first' ? t.moxoFirstAmount : t.moxoAmount"));
  const copy = read('components/payments/parent-checkout-copy.ts');
  assert.equal(copy.split('clinic_moxo:').length - 1, 3);
  assert.equal(copy.split('clinic_moxo_first:').length - 1, 3);
  assert.equal(copy.split('moxoFirstAmount:').length - 1, 3);
});
