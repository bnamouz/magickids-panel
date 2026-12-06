// Doctor-request update on WhatsApp: the staff member picks the number it leaves from (doctor, clinic or institute).
// Usage: node --test scripts/test-doctor-request-senders.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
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
const { NextRequest } = require('next/server');
const senders = compile('lib/admin/request-senders.ts');

// Stubs: one doctor-request event in the calendar, an in-memory notification store, and the three senders.
const state = { identity: { doctor: 'verified', clinic: 'verified', institute: 'verified' }, sends: [], patches: [], rows: new Map(), logs: [] };
const event = { id: 'abcde12345', status: 'confirmed', description: 'הורה: הורה לדוגמה\nטלפון: +972500000000', extendedProperties: { private: { doctorRequest: '1' } } };
const calendar = { events: { get: async ({ eventId }) => { if (eventId !== event.id) throw new Error('missing'); return { data: event }; }, patch: async (a) => { state.patches.push(a.requestBody.description); return {}; } } };
const db = { from(table) {
  if (table === 'notifications') return { insert: (row) => { state.logs.push(row); return Promise.resolve({ error: null }); } };
  const q = { _id: null, _states: null,
    upsert(row) { if (!state.rows.has(row.id)) state.rows.set(row.id, { state: 'pending' }); return Promise.resolve({ error: null }); },
    update(v) { q._v = v; return q; }, eq(k, v) { if (k === 'id') q._id = v; else q._eq = v; return q; }, in(_k, v) { q._states = v; return q; }, select() { return q; },
    maybeSingle() { const r = state.rows.get(q._id); if (r && q._states.includes(r.state)) { r.state = q._v.state; return Promise.resolve({ data: { id: q._id }, error: null }); } return Promise.resolve({ data: null, error: null }); },
    then(resolve) { const r = state.rows.get(q._id); if (r && (!q._eq || r.state === q._eq)) r.state = q._v.state; resolve({ error: null }); },
  }; return q; } };
const route = compile('app/api/admin/doctor-requests/whatsapp/route.ts', {
  '@/lib/admin/auth': { getCurrentStaff: async () => ({ id: 'staff-1', role: 'admin' }) },
  '@/lib/google-calendar': { getCalendarClient: () => calendar, getCalendarId: () => 'adhd-cal' },
  '@/lib/pediatrics-calendar': { getPediatricsCalendarId: () => 'ped-cal' },
  '@/lib/supabase': { getSupabaseAdmin: () => db },
  '@/lib/whatsapp-clinic': { SENDERS: { clinic: { local: '054-349-6656' }, doctor: { local: '050-995-5137' } },
    senderIdentity: async (kind) => state.identity[kind],
    sendFromSender: async (kind, a) => { state.sends.push({ from: kind, ...a }); return { ok: true, id: 'wa-' + state.sends.length }; } },
  '@/lib/whatsapp-ultramsg': { sendInstituteWhatsAppText: async (a) => { state.sends.push({ from: 'institute', ...a }); return { ok: true, id: 'wa-' + state.sends.length }; } },
  '@/lib/appointments/owner-whatsapp-identity': { ownerWhatsAppIdentity: async () => state.identity.institute },
  '@/lib/booking/schedule': { TIME_ZONE: 'Asia/Jerusalem' },
});
const post = (body) => route.POST(new NextRequest('https://app.test/api/admin/doctor-requests/whatsapp', { method: 'POST', headers: { origin: 'https://app.test', 'content-type': 'application/json' }, body: JSON.stringify(body) }));
const base = { clinic: 'pediatrics', eventId: event.id, phone: '+972500000000' };

test('the list offers the doctor, the clinic and the institute; the doctor stays first and default', () => {
  assert.deepEqual([...senders.REQUEST_SENDERS], ['doctor', 'clinic', 'institute']);
  assert.equal(senders.REQUEST_SENDER_INFO.institute.local, '054-402-0043');
  const page = fs.readFileSync(path.join(root, 'components/admin/RequestWhatsApp.tsx'), 'utf8');
  assert.match(page, /useState<RequestSender>\('doctor'\)/);
  assert.match(page, /REQUEST_SENDERS\.map\(s => <option key=\{s\} value=\{s\}>/);
  assert.ok(!page.includes("'doctor' | 'clinic'"));
});

test('each chosen number sends from itself and is named in the calendar note', async () => {
  for (const [sender, local] of [['institute', '054-402-0043'], ['doctor', '050-995-5137'], ['clinic', '054-349-6656']]) {
    const before = state.sends.length;
    const res = await post({ ...base, text: `הודעת בדיקה מ-${sender}`, sender }), data = await res.json();
    assert.equal(res.status, 200); assert.equal(data.status, 'sent'); assert.equal(data.sender, sender); assert.equal(data.local, local);
    assert.equal(state.sends.length, before + 1); assert.equal(state.sends.at(-1).from, sender); assert.equal(state.sends.at(-1).toPhone, '+972500000000');
    assert.ok(state.patches.at(-1).includes(`עודכן להורה בוואטסאפ מ־${local}`));
    assert.equal(state.logs.at(-1).payload.sender, sender);
  }
});

test('no sender given: the doctor number, as before; an unlisted sender is refused before sending', async () => {
  let before = state.sends.length;
  let res = await post({ ...base, text: 'הודעת בדיקה בלי מספר שולח' }); assert.equal(res.status, 200); assert.equal(state.sends.at(-1).from, 'doctor');
  before = state.sends.length;
  res = await post({ ...base, text: 'הודעת בדיקה ממספר לא מוכר', sender: 'shared' }); assert.equal(res.status, 400); assert.equal(state.sends.length, before);
});

test('an institute number that is not connected is reported and nothing leaves from another number', async () => {
  const before = state.sends.length; state.identity.institute = 'identity_mismatch';
  try {
    const res = await post({ ...base, text: 'הודעת בדיקה כשמספר המכון מנותק', sender: 'institute' }), data = await res.json();
    assert.equal(res.status, 503); assert.equal(data.status, 'sender_unavailable'); assert.ok(data.message.includes('054-402-0043') && data.message.includes('לא נשלח'));
    assert.equal(state.sends.length, before);
  } finally { state.identity.institute = 'verified'; }
});

test('the same text for the same request is sent once, whichever number is chosen next', async () => {
  const text = 'הודעת בדיקה זהה';
  assert.equal((await post({ ...base, text, sender: 'institute' })).status, 200);
  const before = state.sends.length;
  const again = await post({ ...base, text, sender: 'doctor' }), data = await again.json();
  assert.equal(data.status, 'duplicate'); assert.equal(state.sends.length, before);
});
