// Treatment payment step: rooms, hold until the parent chooses cash or card (full / 20% deposit),
// confirmation into the calendar, session completion, balance request and follow-up sessions.
// PGlite with the real migration; WhatsApp, email, Google Calendar and UPAY are mocks. Nothing is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
const require = createRequire(import.meta.url);
process.env.BOOKING_HASH_SECRET = 'test-only-secret-0123456789abcdef0123456789';
process.env.GOOGLE_SERVICE_ACCOUNT_JSON = '{}'; process.env.TREATMENT_CALENDAR_ID = 'treat-cal'; process.env.GOOGLE_CALENDAR_ID = 'main-cal';
process.env.TREATMENT_PAYMENT_STEP_ENABLED = '1';

const cache = {};
const SHARED = { '@/lib/booking/cancel-copy': 'lib/booking/cancel-copy.ts', './cancel-copy': 'lib/booking/cancel-copy.ts', '@/lib/booking/cancel-tokens': 'lib/booking/cancel-tokens.ts',
  './payment-step-core': 'lib/therapists/payment-step-core.ts' };
function compile(file, overrides = {}) {
  const m = { exports: {} };
  new Function('require', 'module', 'exports', ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(
    n => overrides[n] ?? (SHARED[n] ? (cache[SHARED[n]] ??= compile(SHARED[n])) : require(n)), m, m.exports);
  return m.exports;
}

// ---- Minimal PostgREST-like client over PGlite (only what these modules use) ----
const pg = new PGlite();
const RPC = { open_treatment_plan: ['p_id', 'p_therapist', 'p_price', 'p_hold'], confirm_treatment_plan: ['p_id', 'p_method', 'p_share', 'p_staff'],
  release_treatment_hold: ['p_id', 'p_change', 'p_reason'], complete_treatment_session: ['p_id', 'p_therapist', 'p_cash'],
  schedule_treatment_request: ['p_id', 'p_start', 'p_duration', 'p_therapist', 'p_staff'],
  mark_treatment_cash_received: ['p_id'], bind_treatment_plan_link: ['p_id', 'p_link', 'p_kind', 'p_version'] };
function orSql(expr, param) {
  return expr.split(',').map(t => {
    const [col, o, ...v] = t.split('.'); const val = v.join('.');
    if (o === 'is' && val === 'null') return `${col} is null`;
    return `${col} ${{ eq: '=', lt: '<', gt: '>', lte: '<=', gte: '>=', neq: '<>' }[o]} ${param(val)}`;
  }).join(' or ');
}
const db = {
  async rpc(name, args) {
    try { const keys = RPC[name]; const r = await pg.query(`select public.${name}(${keys.map((_, i) => '$' + (i + 1)).join(',')}) as v`, keys.map(k => args[k])); return { data: r.rows[0].v, error: null }; }
    catch (error) { return { data: null, error }; }
  },
  from(table) {
    let columns = '*', action = 'select', values, limit, single = false, order = null, returning = false;
    const where = [], params = [];
    const param = v => { params.push(v); return '$' + params.length; };
    const q = {
      select(c = '*') { columns = c; if (action !== 'select') returning = true; return q; },
      insert(v) { action = 'insert'; values = v; return q; }, update(v) { action = 'update'; values = v; return q; }, delete() { action = 'delete'; return q; },
      eq(k, v) { where.push(`${k} = ${param(v)}`); return q; }, neq(k, v) { where.push(`${k} is distinct from ${param(v)}`); return q; },
      in(k, v) { where.push(`${k}::text = any(${param(v.map(String))}::text[])`); return q; }, is(k, v) { where.push(v === null ? `${k} is null` : `${k} = ${param(v)}`); return q; },
      gt(k, v) { where.push(`${k} > ${param(v)}`); return q; }, lt(k, v) { where.push(`${k} < ${param(v)}`); return q; }, gte(k, v) { where.push(`${k} >= ${param(v)}`); return q; },
      not(k, op, v) { where.push(op === 'is' && v === null ? `${k} is not null` : `not ${k} = ${param(v)}`); return q; },
      or(expr) { where.push('(' + orSql(expr, param) + ')'); return q; },
      order(k, o) { order = `${k} ${o?.ascending === false ? 'desc' : 'asc'}`; return q; }, limit(n) { limit = n; return q; },
      maybeSingle() { single = true; return q; }, single() { single = true; return q; },
      then(res, rej) {
        return (async () => {
          let sql; const w = where.length ? ' where ' + where.join(' and ') : '';
          const cols = columns.replace(/\s+/g, '');
          const key = table === 'treatment_payment_plans' ? 'request_id' : table === 'treatment_plan_links' ? 'link_id' : table === 'institute_rooms' ? 'key' : 'id';
          if (action === 'select') sql = `select ${cols} from ${table}${w}${order ? ' order by ' + order : ''}${limit ? ' limit ' + limit : ''}`;
          if (action === 'update') { const set = Object.entries(values).map(([k, v]) => `${k}=${param(v)}`).join(','); sql = `update ${table} set ${set}${w} returning ${returning ? cols : key}`; }
          if (action === 'insert') sql = `insert into ${table}(${Object.keys(values).join(',')}) values(${Object.values(values).map(v => param(v && typeof v === 'object' ? JSON.stringify(v) : v)).join(',')}) returning ${returning ? cols : key}`;
          if (action === 'delete') sql = `delete from ${table}${w}`;
          try {
            const r = await pg.query(sql, params);
            const rows = r.rows.map(row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v])));
            return { data: single ? rows[0] ?? null : rows, error: null };
          } catch (error) { return { data: null, error }; }
        })().then(res, rej);
      },
    };
    return q;
  },
};
const supa = { '@/lib/supabase': { getSupabaseAdmin: () => db } };
const one = async (sql, p = []) => (await pg.query(sql, p)).rows[0];
const iso = v => v instanceof Date ? v.toISOString() : v;

// ---- Mocks: Google Calendar, WhatsApp, email, UPAY ----
const events = new Map(); const patches = [];
const calendarClient = { events: {
  async get({ calendarId, eventId }) { const e = events.get(calendarId + '/' + eventId); if (!e) throw Object.assign(new Error('nf'), { code: 404 }); return { data: e }; },
  async delete({ calendarId, eventId }) { if (!events.delete(calendarId + '/' + eventId)) throw Object.assign(new Error('gone'), { code: 410 }); return {}; },
  async patch({ calendarId, eventId, requestBody }) { const e = events.get(calendarId + '/' + eventId); Object.assign(e, requestBody); patches.push(requestBody); return { data: e }; },
} };
const gcal = { '@/lib/google-calendar': { getCalendarClient: () => calendarClient, getCalendarId: () => 'main-cal' } };
const calendar = compile('lib/therapists/calendar.ts', { ...supa, ...gcal,
  '@/lib/calendar-consistency': { ensureCalendarEvent: async (_c, calendarId, eventId, event) => { events.set(calendarId + '/' + eventId, { ...event, status: 'confirmed' }); } } });
const sent = []; let whatsapp = 'accepted';
const notification = { '@/lib/moxo/notification': { notifyOnce: async (key, phone, text, opts) => {
  const prior = sent.find(s => s.key === key && s.state === 'accepted'); if (prior) return 'accepted';
  sent.push({ key, phone, text, sender: opts?.sender, state: whatsapp }); return whatsapp; } } };
const mails = [];
let card = true;
const THERAPIST = randomUUID(), OTHER = randomUUID();
const PRICING = [{ key: 'regular', label: 'טיפול רגיל', price: 300, duration: 45 }, { key: 'cogfun', label: 'COGFUN', price: 350, duration: 60 }];
class BookingError extends Error { constructor(code, status = 409) { super(code); this.status = status; } }
let slots = [];
const parentBooking = { './parent-booking': { BookingError, bookingHash: () => 'h', treatmentLabels: () => ({ he: 'ריפוי בעיסוק' }),
  slugForTherapist: async id => id === THERAPIST ? 'rana' : 'other',
  bookingProfile: async slug => ({ therapist_id: slug === 'other' ? OTHER : THERAPIST, booking_mode: 'therapist_time', calendar_id: 'treat-cal', pricing: PRICING,
    therapist: { name: slug === 'other' ? 'דנה לוי' : 'רנא כהן', treatments: [] } }),
  publicBookingSlots: async () => ({ slots }) } };
const stage3 = { '@/lib/payments/stage3': {
  parentPayEnabled: () => card, newLinkToken: () => randomUUID(), hashLinkToken: () => randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', ''),
  // Starts the hosted checkout: one UPAY payment row per link (as stage3_checkout does).
  linkCheckout: async link => { const id = randomUUID(); await pg.query("insert into upay_payments(id,status,purpose,target_id) values($1,'created','payment_link',$2)", [id, link.id]);
    await pg.query('update payment_links set upay_payment_id=$1 where id=$2', [id, link.id]); return { action: 'https://upay.test', fields: { amount: String(link.amount_agorot / 100) } }; },
  // As stage3_settle: a capture on a revoked or expired link goes to review ('late') instead of being counted.
  settleStage3: async pay => { if (pay.status !== 'paid') return;
    await pg.query("update payment_links set paid_at=case when revoked_at is null and expires_at>now() then now() end, review_reason=case when revoked_at is not null or expires_at<=now() then 'late' end where upay_payment_id=$1 and paid_at is null and review_reason is null", [pay.id]); } } };
const upay = { '@/lib/payments/upay-service': { verifyPayment: async row => ({ row: await one('select * from upay_payments where id=$1', [row.id]) }) } };
const core = cache['lib/therapists/payment-step-core.ts'] = compile('lib/therapists/payment-step-core.ts');
const therapistTime = compile('lib/therapists/therapist-time.ts', { ...supa, ...notification, ...parentBooking, ...stage3, './workflow': { notifyAssignment: async () => null } });
const ps = compile('lib/therapists/payment-step.ts', { ...supa, ...notification, ...parentBooking, ...stage3, ...upay, './calendar': calendar, './therapist-time': therapistTime,
  './mail': { emailOnce: async (id, to, subject, body) => { mails.push({ id, to, subject, body }); return 'sent'; } },
  './portal-link': { therapistPortalLink: async () => 'https://portal.test/rana' } });
const referral = compile('lib/therapists/referral-booking.ts', { ...supa, ...parentBooking, './calendar': calendar, './payment-step': ps });

const future = (h = 48) => new Date(Math.ceil((Date.now() + h * 3600e3) / 60000) * 60000).toISOString();
let seq = 0;
async function request(extra = {}) {
  const id = randomUUID();
  await pg.query(`insert into treatment_requests(id,patient_name,contact_name,phone,ip_hash,treatment,language,availability,status,therapist,therapist_id,duration_minutes,scheduled_at,room,calendar_sync,reminder_consent)
    values($1,$2,'דנה ישראלי','+972500000000','x','occupational','he',$3,$4,$5,$6,$7,$8,$9,$10,true)`,
  [id, extra.patient ?? `נועם ישראלי ${++seq}`, extra.availability ?? 'סוג טיפול: טיפול רגיל\nימי שני', extra.status ?? 'contacted', extra.therapist ?? 'רנא כהן', extra.therapist_id ?? THERAPIST,
    extra.duration ?? 45, extra.scheduled_at ?? null, extra.room ?? null, extra.calendar_sync ?? 'none']);
  return id;
}
/** A scheduled request whose plan waits for the parent (as after the therapist set a time). */
async function held(extra = {}) {
  const start = extra.start ?? future(72 + (++seq) * 2), id = await request({ ...extra, status: 'scheduled', scheduled_at: start, calendar_sync: 'held' });
  assert.equal(await ps.openPlan(id, extra.therapist_id ?? THERAPIST, extra.price ?? 30000, start), 'opened');
  const plan = await one('select * from treatment_payment_plans where request_id=$1', [id]);
  return { id, start, token: core.planToken(id, plan.token_version) };
}
const plan = id => one('select * from treatment_payment_plans where request_id=$1', [id]);
const row = id => one('select * from treatment_requests where id=$1', [id]);
const links = async id => (await pg.query('select l.*,pl.kind from treatment_plan_links pl join payment_links l on l.id=pl.link_id where pl.request_id=$1 order by pl.created_at', [id])).rows;
/** UPAY captured the newest checkout of the plan; the settlement hook runs as in production. */
async function capture(id) {
  const l = (await links(id)).at(-1);
  await pg.query("update upay_payments set status='paid' where id=$1", [l.upay_payment_id]);
  await stage3['@/lib/payments/stage3'].settleStage3({ id: l.upay_payment_id, status: 'paid' });
  await ps.onPaymentLinkSettled(l.id);
  return l;
}

test('setup: production-like tables, then the migration as written', async () => {
  await pg.exec(`create role anon; create role authenticated; create role service_role;
    create table therapists(id uuid primary key, name text, email text, active boolean default true);
    create table treatment_requests(id uuid primary key, patient_name text not null, contact_name text not null, phone text not null, ip_hash text not null, treatment text not null,
      language text not null, availability text, status text not null default 'pending', therapist text, therapist_id uuid, duration_minutes int, scheduled_at timestamptz,
      reminder_consent boolean not null default false, national_id text, calendar_sync text not null default 'none', calendar_sync_started_at timestamptz, calendar_event_id text,
      calendar_id text, calendar_synced_at timestamptz, parent_hash text, updated_by uuid, updated_at timestamptz default now(), created_at timestamptz default now());
    create table therapist_booking_profiles(therapist_id uuid primary key, calendar_id text);
    create table upay_payments(id uuid primary key, status text not null, purpose text, target_id uuid, reference text);
    create table clinic_notifications(id text primary key, state text not null default 'pending');
    create table audit_log(id uuid primary key default gen_random_uuid(), actor_id uuid, actor_type text, action text, entity_type text, entity_id uuid, metadata jsonb, created_at timestamptz default now());`);
  const stage = fs.readFileSync('supabase/migrations/20261130150000_upay_stage3.sql', 'utf8');
  const from = stage.indexOf('create table public.payment_links');
  await pg.exec(stage.slice(from, stage.indexOf(');', from) + 2));
  const orig = fs.readFileSync('supabase/migrations/20261127090000_treatment_request_changes.sql', 'utf8');
  await pg.exec(orig.slice(orig.indexOf('create table public.treatment_request_changes'), orig.indexOf('-- Move a scheduled appointment')));
  const cancel = fs.readFileSync('supabase/migrations/20261201090000_parent_cancel_treatment.sql', 'utf8');
  await pg.exec(cancel.slice(cancel.indexOf('do $$'), cancel.indexOf('-- Same transaction as cancel_treatment_appointment')));
  const self = fs.readFileSync('supabase/migrations/20260912062810_clinic_self_service.sql', 'utf8');
  const fn = self.indexOf('create function public.schedule_treatment_request');
  await pg.exec(self.slice(fn, self.indexOf('end $$;', fn) + 7));
  await pg.query('insert into therapists(id,name,email) values($1,$2,$3),($4,$5,$6)', [THERAPIST, 'רנא כהן', 'rana@example.test', OTHER, 'דנה לוי', 'dana@example.test']);
  await pg.query("insert into therapist_booking_profiles values($1,'treat-cal'),($2,'other-cal')", [THERAPIST, OTHER]);
  await pg.exec(fs.readFileSync('supabase/migrations/20261202150000_treatment_payment_step.sql', 'utf8'));
  const rooms = (await pg.query('select key,label_he from institute_rooms order by sort')).rows;
  assert.deepEqual(rooms.map(r => r.key), ['doctor', 'treatment', 'psychologist', 'workshop', 'classroom']);
  for (const f of ['open_treatment_plan(uuid,uuid,integer,timestamptz)', 'confirm_treatment_plan(uuid,text,text,uuid)', 'release_treatment_hold(uuid,uuid,text)', 'complete_treatment_session(uuid,uuid,boolean)']) {
    assert.equal((await one(`select has_function_privilege('anon','public.${f}','EXECUTE') a`)).a, false, f);
    assert.equal((await one(`select has_function_privilege('authenticated','public.${f}','EXECUTE') a`)).a, false, f);
  }
  for (const t of ['institute_rooms', 'treatment_payment_plans', 'treatment_plan_links'])
    assert.equal((await one(`select has_table_privilege('anon','public.${t}','SELECT') a, relrowsecurity r from pg_class where relname='${t}'`)).a, false, t);
});

test('amounts, hold deadline, personal link and wording (no Bit anywhere)', () => {
  assert.equal(core.depositFor(30000), 6000); assert.equal(core.depositFor(35000), 7000); assert.equal(core.depositFor(25500), 5100);
  assert.equal(core.depositFor(100), 100); assert.equal(core.depositFor(200), 100);
  assert.equal(core.parsePriceShekels('300'), 30000); assert.equal(core.parsePriceShekels(' 45 '), 4500);
  for (const bad of ['0', '5001', '12.5', '-3', 'abc', '', null, 12.5]) assert.equal(core.parsePriceShekels(bad), null, String(bad));
  const now = Date.parse('2026-12-02T08:00:00Z');
  assert.equal(core.holdDeadline(now, now + 2 * 3600e3), null, 'too close: no payment step');
  assert.equal(core.holdDeadline(now, now + 72 * 3600e3).getTime(), now + 48 * 3600e3, '48 hours from the moment the therapist set the time');
  assert.equal(core.holdDeadline(now, now + 30 * 3600e3).getTime(), now + 29 * 3600e3, 'a session inside the 48 hours: an hour before it');
  assert.equal(core.holdDeadline(now, now + 10 * 3600e3).getTime(), now + 9 * 3600e3, 'never later than an hour before the start');
  const id = randomUUID(), v = randomUUID(), token = core.planToken(id, v);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(core.planUrl(id, v, 'ar'), `https://app.magickidsinstitute.com/treatment-payment?lang=ar#id=${id}&token=${token}`);
  assert.equal(core.validPlanToken(id, v, token), true);
  assert.equal(core.validPlanToken(id, randomUUID(), token), false, 'a reopened plan invalidates the old link');
  assert.equal(core.validPlanToken(randomUUID(), v, token), false); assert.equal(core.validPlanToken(id, v, 'zz'), false);
  const base = { contactName: 'דנה', patientName: 'נועם', therapistFirst: 'רנא', label: 'ריפוי בעיסוק', scheduledAt: '2099-10-21T13:00:00Z', duration: 45 };
  const step = core.paymentStepMessage({ ...base, price: 300, deadline: '2099-10-20T13:00:00Z', link: 'LINK', card: true });
  assert.ok(step.includes('עלות המפגש: 300 ₪.') && step.includes('מזומן או כרטיס אשראי') && step.split('\n').includes('LINK') && step.includes('המועד ישוחרר'));
  const cashOnly = core.paymentStepMessage({ ...base, price: 300, deadline: '2099-10-20T13:00:00Z', link: 'LINK', card: false });
  assert.ok(!cashOnly.includes('אשראי'));
  const dep = core.confirmedMessage({ ...base, plan: { method: 'card', share: 'deposit', price: 300, paid: 60, balance: 240, manual: false }, address: 'A', map: 'M', cancelBlock: 'CANCEL' });
  assert.ok(dep.includes('התקבלה מקדמה של 60 ₪') && dep.includes('היתרה, 240 ₪') && dep.includes('CANCEL'));
  const cash = core.confirmedMessage({ ...base, plan: { method: 'cash', share: null, price: 300, paid: 0, balance: 300, manual: false }, address: 'A', map: 'M', cancelBlock: null });
  assert.ok(cash.includes('התשלום: 300 ₪ במזומן במפגש.') && cash.includes('לשינוי או ביטול'));
  const manual = core.confirmedMessage({ ...base, plan: { method: 'cash', share: null, price: 300, paid: 0, balance: 300, manual: true }, address: 'A', map: 'M', cancelBlock: null });
  assert.ok(manual.includes('אמצעי התשלום סוכם מול צוות המכון.') && !manual.includes('במזומן'));
  const bal = core.balanceMessage({ ...base, balance: 240, link: 'LINK' });
  assert.ok(bal.includes('יתרת התשלום: 240 ₪'));
  for (const text of [step, cashOnly, dep, cash, manual, bal]) assert.ok(!/(^|[^א-ת])ביט([^א-ת]|$)|\bbit\b/i.test(text));
});

test('rooms: one scheduled treatment per room at a time; other rooms, adjacent times and finished sessions do not block', async () => {
  const start = future(200);
  await request({ status: 'scheduled', scheduled_at: start, room: 'treatment' });
  await assert.rejects(request({ status: 'scheduled', scheduled_at: new Date(Date.parse(start) + 30 * 60000).toISOString(), room: 'treatment', therapist_id: OTHER, therapist: 'דנה לוי' }),
    e => /room_taken/.test(e.message) && e.code === '23P01');
  await request({ status: 'scheduled', scheduled_at: start, room: 'psychologist', therapist_id: OTHER, therapist: 'דנה לוי' });
  await request({ status: 'scheduled', scheduled_at: new Date(Date.parse(start) + 45 * 60000).toISOString(), room: 'treatment', therapist_id: OTHER, therapist: 'דנה לוי' });
  const waiting = await request({ room: 'treatment' });
  await assert.rejects(pg.query("update treatment_requests set status='scheduled',scheduled_at=$2 where id=$1", [waiting, start]), /room_taken/);
  await pg.query("update treatment_requests set status='closed' where scheduled_at=$1 and room='treatment'", [start]);
  await pg.query("update treatment_requests set status='scheduled',scheduled_at=$2 where id=$1", [waiting, start]);
  await assert.rejects(pg.query("update treatment_requests set room='nowhere' where id=$1", [waiting]), /foreign key/);
  await pg.query("update treatment_requests set status='closed'");
});

test('plan: opened once with a 20% deposit; kept while waiting; wrong therapist, price or hold are refused', async () => {
  const start = future(96), id = await request({ status: 'scheduled', scheduled_at: start });
  const hold = new Date(Date.now() + 24 * 3600e3).toISOString();
  const open = (price, h = hold, t = THERAPIST) => db.rpc('open_treatment_plan', { p_id: id, p_therapist: t, p_price: price, p_hold: h }).then(r => r.data);
  assert.equal(await open(30000, hold, OTHER), 'not_assigned');
  assert.equal(await open(50), 'invalid_request'); assert.equal(await open(30000, start), 'invalid_request');
  assert.equal(await open(30000, new Date(Date.now() - 1000).toISOString()), 'invalid_request');
  assert.equal(await open(35000), 'opened');
  let p = await plan(id);
  assert.equal(p.price_agorot, 35000); assert.equal(p.deposit_agorot, 7000); assert.equal(p.status, 'awaiting'); assert.equal(p.method, null);
  const version = p.token_version;
  assert.equal(await open(30000), 'kept');
  p = await plan(id); assert.equal(p.price_agorot, 35000); assert.equal(p.token_version, version);
  assert.equal(await open(30000, hold), 'kept');
  const idle = await request();
  assert.equal((await db.rpc('open_treatment_plan', { p_id: idle, p_therapist: THERAPIST, p_price: 30000, p_hold: hold })).data, 'invalid_state');
  await pg.query("update treatment_requests set status='closed' where id=$1", [id]);
  assert.equal((await plan(id)).status, 'void', 'an appointment that stops being scheduled voids its plan');
});

test('the held time is not written to the calendar and cannot be completed', async () => {
  const h = await held();
  await pg.query("update treatment_requests set calendar_sync='pending' where id=$1", [h.id]);
  assert.equal(await calendar.syncTreatment(h.id), 'held');
  assert.equal((await row(h.id)).calendar_sync, 'held'); assert.equal(events.size, 0);
  await pg.query("update treatment_requests set scheduled_at=now()-interval '1 hour' where id=$1", [h.id]);
  assert.equal((await ps.completeSession(h.id, THERAPIST, false)).status, 'awaiting_payment');
  await pg.query("update treatment_requests set status='closed' where id=$1", [h.id]);
});

test('payment message: sent once from the institute number with the personal link and the deadline', async () => {
  sent.length = 0;
  const h = await held();
  assert.equal(await ps.notifyPaymentStep(h.id), 'accepted');
  const m = sent.at(-1), p = await plan(h.id);
  assert.equal(m.sender, 'institute'); assert.equal(m.phone, '+972500000000');
  assert.equal(m.key, `therapy-pay-step:${h.id}:${p.token_version}`);
  assert.ok(m.text.includes(`https://app.magickidsinstitute.com/treatment-payment?lang=he#id=${h.id}&token=${h.token}`));
  assert.ok(m.text.includes('עלות המפגש: 300 ₪.') && m.text.includes('ריפוי בעיסוק') || m.text.includes('טיפול רגיל'));
  await ps.notifyPaymentStep(h.id);
  assert.equal(sent.length, 1, 'no second message for the same held time');
  card = false; sent.length = 0;
  const cashOnly = await held();
  await ps.notifyPaymentStep(cashOnly.id);
  assert.ok(!sent.at(-1).text.includes('אשראי'), 'card is offered only while card payments are available');
  card = true;
});

test('parent page: the link is the credential; the view shows first name only', async () => {
  const h = await held({ patient: 'נועם ישראלי' });
  assert.equal(await ps.parentView(h.id, 'f'.repeat(64)), null);
  assert.equal(await ps.parentView(randomUUID(), h.token), null);
  assert.equal(await ps.parentAct(h.id, 'f'.repeat(64), { action: 'cash' }, 'https://app.test'), null);
  const v = await ps.parentView(h.id, h.token);
  assert.equal(v.state, 'choose'); assert.equal(v.patient, 'נועם'); assert.equal(v.therapist, 'רנא');
  assert.equal(v.price, 300); assert.equal(v.deposit, 60); assert.equal(v.card, true);
  assert.ok(!JSON.stringify(v).includes('ישראלי') && !JSON.stringify(v).includes('+972'));
  assert.equal((await plan(h.id)).status, 'awaiting');
});

test('cash: confirmed at once, written to the calendar, confirmation with the cancel link; a second choice is closed', async () => {
  sent.length = 0; events.clear();
  const h = await held();
  const done = await ps.parentAct(h.id, h.token, { action: 'cash' }, 'https://app.test');
  assert.equal(done.error, null); assert.equal(done.view.state, 'confirmed'); assert.equal(done.view.method, 'cash');
  const r = await row(h.id), p = await plan(h.id);
  assert.equal(p.status, 'confirmed'); assert.equal(p.method, 'cash'); assert.equal(p.share, null); assert.equal(p.confirmed_by, null);
  assert.equal(r.calendar_sync, 'synced'); assert.ok(events.has('treat-cal/' + r.calendar_event_id));
  const m = sent.find(s => s.key.startsWith('therapy-pay-confirmed:' + h.id));
  assert.ok(m.text.includes('התשלום: 300 ₪ במזומן במפגש.') && m.text.includes('/book/cancel?lang=he#kind=treatment&id=' + h.id));
  const again = await ps.parentAct(h.id, h.token, { action: 'cash' }, 'https://app.test');
  assert.equal(again.error, 'closed'); assert.equal(again.view.state, 'confirmed');
  assert.equal((await ps.parentAct(h.id, h.token, { action: 'decline' }, 'https://app.test')).error, 'closed');
  assert.equal((await row(h.id)).status, 'scheduled');
  assert.equal(sent.filter(s => s.key.startsWith('therapy-pay-confirmed:' + h.id)).length, 1);
});

test('card deposit: one checkout at a time, confirmed only after a verified capture, balance requested when the session is finished', async () => {
  sent.length = 0; events.clear(); patches.length = 0;
  const h = await held();
  const first = await ps.parentAct(h.id, h.token, { action: 'card', share: 'deposit' }, 'https://app.test');
  assert.equal(first.error, null); assert.ok(first.checkout); assert.ok(first.link.id);
  let l = await links(h.id);
  assert.equal(l.length, 1); assert.equal(l[0].amount_agorot, 6000); assert.equal(l[0].category, 'therapy'); assert.equal(l[0].source, 'parent'); assert.equal(l[0].kind, 'deposit');
  assert.ok(Math.abs(Date.parse(iso(l[0].expires_at)) - Date.now() - 30 * 60000) < 60000, 'one attempt lives 30 minutes');
  assert.equal((await plan(h.id)).status, 'awaiting', 'opening the checkout confirms nothing');
  assert.equal((await row(h.id)).calendar_sync, 'held'); assert.equal(events.size, 0);
  const second = await ps.parentAct(h.id, h.token, { action: 'card', share: 'full' }, 'https://app.test');
  assert.equal(second.error, 'pending'); assert.equal(second.checkout, null); assert.equal(second.view.state, 'pending');
  assert.equal((await links(h.id)).length, 1);
  assert.equal((await ps.parentAct(h.id, h.token, { action: 'cash' }, 'https://app.test')).error, 'closed', 'no cash choice while a card payment is open');
  await capture(h.id);
  const p = await plan(h.id), r = await row(h.id);
  assert.equal(p.status, 'confirmed'); assert.equal(p.method, 'card'); assert.equal(p.share, 'deposit');
  assert.equal(r.calendar_sync, 'synced'); assert.ok(events.has('treat-cal/' + r.calendar_event_id));
  assert.ok(sent.find(s => s.key.startsWith('therapy-pay-confirmed:' + h.id)).text.includes('התקבלה מקדמה של 60 ₪ בכרטיס אשראי. היתרה, 240 ₪'));
  let v = await ps.parentView(h.id, h.token);
  assert.equal(v.state, 'confirmed'); assert.equal(v.paid, 60); assert.equal(v.balance, 240);
  assert.equal((await ps.parentAct(h.id, h.token, { action: 'card', share: 'balance' }, 'https://app.test')).error, 'closed', 'no balance payment before the session is finished');
  // The session: too early before its start, then finished by the therapist.
  assert.equal((await ps.completeSession(h.id, THERAPIST, false)).status, 'too_early');
  assert.equal((await ps.completeSession(h.id, OTHER, false)).status, 'not_assigned');
  await pg.query("update treatment_requests set scheduled_at=now()-interval '50 minutes' where id=$1", [h.id]);
  const done = await ps.completeSession(h.id, THERAPIST, false);
  assert.deepEqual(done, { status: 'completed', balance: 'accepted', calendar: 'updated' });
  const closed = await row(h.id);
  assert.equal(closed.status, 'closed'); assert.ok(closed.completed_at); assert.equal(closed.calendar_sync, 'synced');
  assert.equal((await plan(h.id)).status, 'confirmed', 'completion does not void the plan'); assert.ok((await plan(h.id)).balance_requested_at);
  const event = events.get('treat-cal/' + closed.calendar_event_id);
  assert.equal(event.summary, 'הסתיים · טיפול במכון · רנא כהן'); assert.ok(event.description.startsWith('המפגש הסתיים. שולמו 60 ₪ בכרטיס אשראי; יתרה לתשלום: 240 ₪.'));
  const bal = sent.find(s => s.key.startsWith('therapy-pay-balance:' + h.id));
  assert.ok(bal.text.includes('יתרת התשלום: 240 ₪') && bal.text.includes('#id=' + h.id + '&token=' + h.token));
  assert.equal((await ps.completeSession(h.id, THERAPIST, false)).status, 'already');
  assert.equal(sent.filter(s => s.key.startsWith('therapy-pay-balance:' + h.id)).length, 1);
  // The parent pays the balance from the same personal link.
  v = await ps.parentView(h.id, h.token); assert.equal(v.state, 'balance_due'); assert.equal(v.balance, 240);
  await pg.query("update treatment_payment_plans set checkout_started_at=now()-interval '1 hour' where request_id=$1", [h.id]); // the deposit was paid long before the session
  const pay = await ps.parentAct(h.id, h.token, { action: 'card', share: 'balance' }, 'https://app.test');
  assert.ok(pay.checkout); l = await links(h.id); assert.equal(l.at(-1).amount_agorot, 24000); assert.equal(l.at(-1).kind, 'balance');
  await capture(h.id);
  v = await ps.parentView(h.id, h.token); assert.equal(v.state, 'done'); assert.equal(v.balance, 0); assert.equal(v.paid, 300);
  assert.ok(event.description.startsWith('המפגש הסתיים. שולם במלואו בכרטיס אשראי.'));
  // A finished session keeps its event even if the row is synced again.
  await pg.query("update treatment_requests set calendar_sync='pending' where id=$1", [h.id]);
  assert.equal(await calendar.syncTreatment(h.id), 'synced'); assert.ok(events.has('treat-cal/' + closed.calendar_event_id));
});

test('card full: paid in full, no balance request after the session', async () => {
  sent.length = 0;
  const h = await held({ price: 35000 });
  const a = await ps.parentAct(h.id, h.token, { action: 'card', share: 'full' }, 'https://app.test');
  assert.ok(a.checkout); assert.equal((await links(h.id))[0].amount_agorot, 35000);
  await capture(h.id);
  const p = await plan(h.id); assert.equal(p.status, 'confirmed'); assert.equal(p.share, 'full');
  assert.ok(sent.find(s => s.key.startsWith('therapy-pay-confirmed:' + h.id)).text.includes('התקבל תשלום של 350 ₪ בכרטיס אשראי.'));
  assert.equal((await ps.parentAct(h.id, h.token, { action: 'card', share: 'full' }, 'https://app.test')).error, null, 'a repeated click after the capture is harmless');
  assert.equal((await links(h.id)).length, 1);
  await pg.query("update treatment_requests set scheduled_at=now()-interval '50 minutes' where id=$1", [h.id]);
  assert.deepEqual(await ps.completeSession(h.id, THERAPIST, false), { status: 'completed', balance: 'none', calendar: 'updated' });
  assert.equal(sent.filter(s => s.key.startsWith('therapy-pay-balance:')).length, 0);
  assert.equal((await ps.parentView(h.id, h.token)).state, 'done');
});

test('abandoned checkout: a new attempt closes the old one; a late capture on the old one goes to staff review, never to confirmation', async () => {
  const h = await held();
  await ps.parentAct(h.id, h.token, { action: 'card', share: 'deposit' }, 'https://app.test');
  // Six minutes later the parent comes back without paying and chooses again.
  await pg.query("update payment_links set created_at=now()-interval '6 minutes' where id in (select link_id from treatment_plan_links where request_id=$1)", [h.id]);
  await pg.query("update treatment_payment_plans set checkout_started_at=now()-interval '6 minutes' where request_id=$1", [h.id]);
  assert.equal((await ps.parentView(h.id, h.token)).state, 'choose');
  const again = await ps.parentAct(h.id, h.token, { action: 'card', share: 'full' }, 'https://app.test');
  assert.ok(again.checkout);
  const l = await links(h.id);
  assert.equal(l.length, 2); assert.ok(l[0].revoked_at, 'the first attempt is closed'); assert.equal(l[1].amount_agorot, 30000);
  // UPAY captures the first (closed) attempt after all.
  await pg.query("update upay_payments set status='paid' where id=$1", [l[0].upay_payment_id]);
  await stage3['@/lib/payments/stage3'].settleStage3({ id: l[0].upay_payment_id, status: 'paid' });
  await ps.onPaymentLinkSettled(l[0].id);
  assert.equal((await plan(h.id)).status, 'awaiting');
  const v = await ps.parentView(h.id, h.token);
  assert.equal(v.state, 'review'); assert.equal(v.paid, 0);
  assert.equal((await ps.parentAct(h.id, h.token, { action: 'card', share: 'full' }, 'https://app.test')).error, 'review');
  assert.equal((await ps.parentAct(h.id, h.token, { action: 'cash' }, 'https://app.test')).error, 'closed');
  const admin = (await ps.adminPlans()).find(x => x.id === h.id);
  assert.equal(admin.attention, 'review');
});

test('decline: the time is released, the patient waits for a new time, the therapist is told by email', async () => {
  mails.length = 0;
  const h = await held();
  const d = await ps.parentAct(h.id, h.token, { action: 'decline' }, 'https://app.test');
  assert.equal(d.error, null); assert.equal(d.view.state, 'released');
  const r = await row(h.id);
  assert.equal(r.status, 'contacted'); assert.equal(r.scheduled_at, null); assert.equal(r.calendar_sync, 'none');
  assert.equal((await plan(h.id)).status, 'released');
  const change = await one('select * from treatment_request_changes where request_id=$1', [h.id]);
  assert.equal(change.kind, 'cancelled'); assert.equal(change.reason, 'payment_declined'); assert.equal(change.actor, 'parent'); assert.equal(change.whatsapp, 'skipped');
  assert.equal(mails.length, 1); assert.equal(mails[0].to, 'rana@example.test'); assert.ok(mails[0].body.includes('ההורים סימנו שהמועד אינו מתאים להם'));
  assert.ok(!mails[0].body.includes('ישראלי'), 'no patient name in the email');
  assert.equal((await ps.parentAct(h.id, h.token, { action: 'cash' }, 'https://app.test')).error, 'closed');
  // A new time opens a new plan; the old personal link stops working.
  const start = future(120);
  await pg.query("update treatment_requests set status='scheduled',scheduled_at=$2 where id=$1", [h.id, start]);
  assert.equal(await ps.openPlan(h.id, THERAPIST, 30000, start), 'opened');
  assert.equal(await ps.parentView(h.id, h.token), null);
  await pg.query("update treatment_requests set status='closed' where id=$1", [h.id]);
});

test('deadline: holds are released only when due; an open or just-captured card payment is not thrown away', async () => {
  mails.length = 0;
  const due = await held(), fresh = await held(), paying = await held(), captured = await held();
  assert.equal((await db.rpc('release_treatment_hold', { p_id: fresh.id, p_change: randomUUID(), p_reason: 'payment_hold_expired' })).data, 'not_due');
  assert.equal((await db.rpc('release_treatment_hold', { p_id: fresh.id, p_change: randomUUID(), p_reason: 'whatever' })).data, 'invalid_request');
  await ps.parentAct(paying.id, paying.token, { action: 'card', share: 'deposit' }, 'https://app.test');
  await ps.parentAct(captured.id, captured.token, { action: 'card', share: 'deposit' }, 'https://app.test');
  const l = (await links(captured.id))[0];
  await pg.query("update upay_payments set status='paid' where id=$1", [l.upay_payment_id]); // captured at UPAY, callback not yet received
  await pg.query("update treatment_payment_plans set hold_expires_at=now()-interval '1 minute' where request_id = any($1::uuid[])", [[due.id, paying.id, captured.id]]);
  const released = await ps.expireHolds(50);
  assert.equal(released, 1);
  assert.equal((await plan(due.id)).status, 'released'); assert.equal((await row(due.id)).status, 'contacted');
  const change = await one('select * from treatment_request_changes where request_id=$1', [due.id]);
  assert.equal(change.reason, 'payment_hold_expired'); assert.equal(change.actor, 'system');
  assert.ok(mails.some(m => m.body.includes('בוטל, כי ההורים לא השלימו את קביעת התור')));
  // The parents get one WhatsApp from the institute number about the cancelled appointment.
  const told = sent.filter(s => s.key.startsWith('therapy-hold-expired:'));
  assert.equal(told.length, 1); assert.equal(told[0].sender, 'institute'); assert.equal(told[0].phone, (await row(due.id)).phone);
  assert.ok(told[0].text.includes('בוטל, כי לא נבחר אמצעי תשלום עד המועד האחרון') && told[0].text.includes('לתיאום מועד חדש'));
  assert.ok(!/https?:\/\//.test(told[0].text), 'no link: the old personal link no longer confirms anything');
  assert.equal((await plan(fresh.id)).status, 'awaiting');
  assert.equal((await plan(paying.id)).status, 'awaiting', 'a checkout opened minutes ago keeps the time');
  assert.equal((await plan(captured.id)).status, 'confirmed', 'a capture found at the deadline confirms instead of releasing');
  assert.equal((await ps.parentView(due.id, due.token)).state, 'released');
  // Once the checkout window passed without a capture, the time is released.
  await pg.query("update payment_links set created_at=now()-interval '31 minutes' where id in (select link_id from treatment_plan_links where request_id=$1)", [paying.id]);
  assert.equal(await ps.expireHolds(50), 1); assert.equal((await plan(paying.id)).status, 'released');
  // The parent's own page also releases a passed hold.
  const viewed = await held();
  await pg.query("update treatment_payment_plans set hold_expires_at=now()-interval '1 minute' where request_id=$1", [viewed.id]);
  assert.equal((await ps.parentView(viewed.id, viewed.token)).state, 'released');
  assert.equal((await ps.parentAct(fresh.id, fresh.token, { action: 'cash' }, 'https://app.test')).view.state, 'confirmed');
});

test('money on an appointment that is no longer active is listed for a refund decision', async () => {
  const h = await held();
  await ps.parentAct(h.id, h.token, { action: 'card', share: 'deposit' }, 'https://app.test');
  await capture(h.id);
  await pg.query("update treatment_requests set status='contacted',scheduled_at=null where id=$1", [h.id]); // cancelled by the therapist or the parent
  assert.equal((await plan(h.id)).status, 'void');
  const a = (await ps.adminPlans()).find(x => x.id === h.id);
  assert.equal(a.attention, 'refund'); assert.equal(a.summary.paid, 60);
  assert.equal((await ps.parentView(h.id, h.token)).state, 'cancelled');
});

test('staff confirmation and cash at the session', async () => {
  sent.length = 0;
  const staff = randomUUID(), h = await held();
  assert.equal(await ps.staffConfirm(h.id, OTHER, staff), 'not_found');
  assert.equal(await ps.staffConfirm(h.id, THERAPIST, staff), 'confirmed');
  const p = await plan(h.id); assert.equal(p.confirmed_by, staff); assert.equal(p.status, 'confirmed');
  assert.ok(sent.find(s => s.key.startsWith('therapy-pay-confirmed:' + h.id)).text.includes('אמצעי התשלום סוכם מול צוות המכון.'));
  assert.equal((await one("select count(*)::int n from audit_log where action='treatment_plan_staff_confirm' and entity_id=$1 and actor_id=$2", [h.id, staff])).n, 1);
  assert.equal(await ps.staffConfirm(h.id, THERAPIST, staff), 'already');
  // Deposit by card, the balance handed over in cash: no balance request is sent.
  const d = await held();
  await ps.parentAct(d.id, d.token, { action: 'card', share: 'deposit' }, 'https://app.test'); await capture(d.id);
  await pg.query("update treatment_requests set scheduled_at=now()-interval '50 minutes' where id=$1", [d.id]);
  const done = await ps.completeSession(d.id, THERAPIST, true);
  assert.equal(done.balance, 'none'); assert.ok((await plan(d.id)).cash_received_at);
  assert.equal(sent.filter(s => s.key.startsWith('therapy-pay-balance:' + d.id)).length, 0);
  const v = await ps.parentView(d.id, d.token); assert.equal(v.state, 'done'); assert.equal(v.balance, 0);
  // Cash plan finished without the mark: listed for the admin, who records the cash later.
  const c = await held();
  await ps.parentAct(c.id, c.token, { action: 'cash' }, 'https://app.test');
  await pg.query("update treatment_requests set scheduled_at=now()-interval '50 minutes' where id=$1", [c.id]);
  await ps.completeSession(c.id, THERAPIST, false);
  assert.equal((await ps.adminPlans()).find(x => x.id === c.id).attention, 'balance');
  assert.equal(await ps.adminCashReceived(c.id, staff), 'saved'); assert.equal(await ps.adminCashReceived(c.id, staff), 'invalid_state');
  assert.equal((await ps.adminPlans()).find(x => x.id === c.id).attention, null);
  assert.equal(await ps.adminCashReceived(h.id, staff), 'invalid_state', 'not before the session is finished');
});

/** UPAY captured a specific checkout (possibly an old one); the settlement hook runs as in production. */
async function captureLink(l) {
  await pg.query("update upay_payments set status='paid' where id=$1", [l.upay_payment_id]);
  await stage3['@/lib/payments/stage3'].settleStage3({ id: l.upay_payment_id, status: 'paid' });
  await ps.onPaymentLinkSettled(l.id);
  return one('select * from payment_links where id=$1', [l.id]);
}
const attention = async id => (await ps.adminPlans()).find(x => x.id === id).attention;

test('a new time for a cancelled appointment starts clean: the earlier deposit never confirms it', async () => {
  const h = await held();
  await ps.parentAct(h.id, h.token, { action: 'card', share: 'deposit' }, 'https://app.test'); await capture(h.id);
  assert.equal((await plan(h.id)).status, 'confirmed');
  // Cancelled (the trigger voids the plan); staff decide about the refund.
  await pg.query("update treatment_requests set status='contacted',scheduled_at=null,calendar_sync='none' where id=$1", [h.id]);
  assert.equal((await plan(h.id)).status, 'void'); assert.equal(await attention(h.id), 'refund');
  // The therapist sets a new time for the same request.
  const start = future(200);
  await pg.query("update treatment_requests set status='scheduled',scheduled_at=$2,calendar_sync='held' where id=$1", [h.id, start]);
  assert.equal(await ps.openPlan(h.id, THERAPIST, 30000, start), 'opened');
  const p = await plan(h.id), token = core.planToken(h.id, p.token_version);
  assert.equal(await ps.parentView(h.id, h.token), null, 'the old link stops working');
  let v = await ps.parentView(h.id, token);
  assert.equal(v.state, 'choose'); assert.equal(v.paid, 0); assert.equal(v.balance, 300);
  assert.equal(await ps.reconcilePlan(h.id), 'awaiting', 'old money does not confirm the new appointment');
  await ps.expireHolds(); assert.equal((await plan(h.id)).status, 'awaiting');
  assert.equal(await attention(h.id), 'prior', 'the earlier payment stays listed for a staff decision');
  // The parent can choose freely again.
  const act = await ps.parentAct(h.id, token, { action: 'cash' }, 'https://app.test');
  assert.equal(act.error, null); assert.equal(act.view.state, 'confirmed'); assert.equal((await plan(h.id)).method, 'cash');
});

test('cash recorded for the balance closes the card option: no second charge is offered or counted', async () => {
  const staff = randomUUID();
  const d = await held();
  await ps.parentAct(d.id, d.token, { action: 'card', share: 'deposit' }, 'https://app.test'); await capture(d.id);
  await pg.query("update treatment_requests set scheduled_at=now()-interval '50 minutes' where id=$1", [d.id]);
  await ps.completeSession(d.id, THERAPIST, false);
  await pg.query("update treatment_payment_plans set checkout_started_at=now()-interval '1 hour' where request_id=$1", [d.id]); // the deposit was paid long before the session
  // The parent opens the balance checkout and leaves the tab open; the family then pays in cash at the desk.
  const opened = await ps.parentAct(d.id, d.token, { action: 'card', share: 'balance' }, 'https://app.test');
  assert.ok(opened.checkout); const balance = (await links(d.id)).at(-1); assert.equal(balance.kind, 'balance'); assert.equal(balance.amount_agorot, 24000);
  assert.equal(await ps.adminCashReceived(d.id, staff), 'saved');
  assert.ok((await one('select revoked_at from payment_links where id=$1', [balance.id])).revoked_at, 'the open checkout is closed with the cash record');
  // A fresh checkout is refused, on the page and on a direct request.
  const again = await ps.parentAct(d.id, d.token, { action: 'card', share: 'balance' }, 'https://app.test');
  assert.equal(again.checkout, null); assert.equal(again.error, 'closed'); assert.equal(again.view.state, 'done');
  assert.equal((await links(d.id)).length, 2);
  // The old tab is submitted anyway: the capture is not counted and waits for staff review.
  const late = await captureLink(balance);
  assert.equal(late.paid_at, null); assert.equal(late.review_reason, 'late'); assert.equal(await attention(d.id), 'review');
  // Same when the therapist ticks "received in cash" while finishing the session.
  const e = await held();
  await ps.parentAct(e.id, e.token, { action: 'card', share: 'deposit' }, 'https://app.test'); await capture(e.id);
  await pg.query("update treatment_requests set scheduled_at=now()-interval '50 minutes' where id=$1", [e.id]);
  await ps.completeSession(e.id, THERAPIST, true);
  await pg.query("update treatment_payment_plans set checkout_started_at=now()-interval '1 hour' where request_id=$1", [e.id]);
  const no = await ps.parentAct(e.id, e.token, { action: 'card', share: 'balance' }, 'https://app.test');
  assert.equal(no.checkout, null); assert.equal(no.error, 'closed');
  // A session that was paid in full by card cannot be marked as paid in cash as well.
  const f = await held();
  await ps.parentAct(f.id, f.token, { action: 'card', share: 'full' }, 'https://app.test'); await capture(f.id);
  await pg.query("update treatment_requests set scheduled_at=now()-interval '50 minutes' where id=$1", [f.id]);
  await ps.completeSession(f.id, THERAPIST, true);
  assert.equal((await plan(f.id)).cash_received_at, null); assert.equal(await ps.adminCashReceived(f.id, staff), 'invalid_state');
});

test('an open card checkout is closed when the plan is decided another way', async () => {
  const staff = randomUUID();
  const open = async () => { const h = await held(); const a = await ps.parentAct(h.id, h.token, { action: 'card', share: 'full' }, 'https://app.test'); assert.ok(a.checkout);
    const l = (await links(h.id)).at(-1);
    await pg.query("update payment_links set created_at=now()-interval '6 minutes' where id=$1", [l.id]); return { ...h, link: l }; };
  const revoked = async l => !!(await one('select revoked_at from payment_links where id=$1', [l.id])).revoked_at;
  // The parent switches to cash while the card page is still open in another tab.
  const a = await open();
  assert.equal((await ps.parentAct(a.id, a.token, { action: 'cash' }, 'https://app.test')).error, null);
  assert.ok(await revoked(a.link));
  const lateA = await captureLink(a.link);
  assert.equal(lateA.paid_at, null); assert.equal(lateA.review_reason, 'late');
  assert.equal((await plan(a.id)).method, 'cash'); assert.equal(await attention(a.id), 'review');
  // Staff confirm by hand.
  const b = await open();
  assert.equal(await ps.staffConfirm(b.id, THERAPIST, staff), 'confirmed'); assert.ok(await revoked(b.link));
  // The parent declines the time.
  const c = await open();
  assert.equal((await ps.parentAct(c.id, c.token, { action: 'decline' }, 'https://app.test')).error, null); assert.ok(await revoked(c.link));
  // The appointment is cancelled.
  const d = await open();
  await pg.query("update treatment_requests set status='contacted',scheduled_at=null,calendar_sync='none' where id=$1", [d.id]);
  assert.equal((await plan(d.id)).status, 'void'); assert.ok(await revoked(d.link));
  // A checkout created for a plan that changed meanwhile is closed before the parent gets it.
  const e = await held(), stale = (await plan(e.id)).token_version;
  await ps.parentAct(e.id, e.token, { action: 'cash' }, 'https://app.test');
  const orphan = randomUUID();
  await pg.query("insert into payment_links(id,category,name,child_name,phone,language,amount_agorot,token_hash,idempotency_key,expires_at) select $1,category,name,child_name,phone,language,amount_agorot,md5(random()::text)||md5(random()::text),gen_random_uuid(),now()+interval '30 minutes' from payment_links limit 1", [orphan]);
  assert.equal((await one('select public.bind_treatment_plan_link($1,$2,$3,$4) v', [e.id, orphan, 'full', stale])).v, 'closed');
  assert.ok(await revoked({ id: orphan })); assert.equal((await links(e.id)).length, 0);
});

test('verified card money is never released or overridden: the appointment is confirmed by card', async () => {
  // The capture was settled, but the confirmation step did not run yet (e.g. a transient failure).
  const settledOnly = async () => { const h = await held(); await ps.parentAct(h.id, h.token, { action: 'card', share: 'deposit' }, 'https://app.test');
    const l = (await links(h.id)).at(-1);
    await pg.query("update upay_payments set status='paid' where id=$1", [l.upay_payment_id]);
    await stage3['@/lib/payments/stage3'].settleStage3({ id: l.upay_payment_id, status: 'paid' });
    assert.equal((await plan(h.id)).status, 'awaiting'); return h; };
  // The hold is due at that moment: the database refuses to release it, and the lazy worker confirms it.
  const a = await settledOnly();
  await pg.query("update treatment_payment_plans set hold_expires_at=now()-interval '1 minute' where request_id=$1", [a.id]);
  assert.equal((await one("select public.release_treatment_hold($1,$2,'payment_hold_expired') v", [a.id, randomUUID()])).v, 'paid');
  assert.equal((await one("select public.release_treatment_hold($1,$2,'payment_declined') v", [a.id, randomUUID()])).v, 'paid');
  assert.equal((await row(a.id)).status, 'scheduled');
  await ps.expireHolds();
  let p = await plan(a.id); assert.equal(p.status, 'confirmed'); assert.equal(p.method, 'card'); assert.equal(p.share, 'deposit');
  // A cash confirmation at that moment (parent or staff) becomes a card confirmation.
  const b = await settledOnly();
  assert.equal((await one("select public.confirm_treatment_plan($1,'cash',null,null) v", [b.id])).v, 'paid');
  assert.equal(await ps.staffConfirm(b.id, THERAPIST, randomUUID()), 'already');
  p = await plan(b.id); assert.equal(p.status, 'confirmed'); assert.equal(p.method, 'card'); assert.equal(p.confirmed_by, null);
  // A second checkout cannot be tied to a plan whose first payment was just verified.
  const d = await settledOnly(), second = randomUUID();
  await pg.query("insert into payment_links(id,category,name,child_name,phone,language,amount_agorot,token_hash,idempotency_key,expires_at) select $1,category,name,child_name,phone,language,amount_agorot,md5(random()::text)||md5(random()::text),gen_random_uuid(),now()+interval '30 minutes' from payment_links limit 1", [second]);
  assert.equal((await one('select public.bind_treatment_plan_link($1,$2,$3,$4) v', [d.id, second, 'full', (await plan(d.id)).token_version])).v, 'closed');
  assert.ok((await one('select revoked_at from payment_links where id=$1', [second])).revoked_at); assert.equal((await links(d.id)).length, 1);
  await pg.query("update treatment_payment_plans set checkout_started_at=now()-interval '1 minute' where request_id=$1", [d.id]);
  const twice = await ps.parentAct(d.id, d.token, { action: 'card', share: 'full' }, 'https://app.test');
  assert.equal(twice.checkout, null); assert.equal(twice.error, null); assert.equal(twice.view.state, 'confirmed'); assert.equal((await links(d.id)).length, 1);
  // And the database never confirms by card without verified money.
  const c = await held();
  assert.equal((await one("select public.confirm_treatment_plan($1,'card','deposit',null) v", [c.id])).v, 'unpaid');
  assert.equal((await plan(c.id)).status, 'awaiting');
});

test('lock order: every plan function takes the appointment row before the plan row', () => {
  const sql = fs.readFileSync('supabase/migrations/20261202150000_treatment_payment_step.sql', 'utf8');
  for (const name of ['confirm_treatment_plan', 'release_treatment_hold', 'complete_treatment_session', 'mark_treatment_cash_received', 'bind_treatment_plan_link']) {
    const body = sql.slice(sql.indexOf(`create function public.${name}(`)); const end = body.indexOf('end $$;');
    const fn = body.slice(0, end), req = fn.indexOf('from public.treatment_requests where id=p_id for update'), pl = fn.indexOf('from public.treatment_payment_plans where request_id=p_id');
    assert.ok(req > 0 && pl > req, name);
  }
});

test('therapist diary: scheduling holds the time with room and price; without the price it is confirmed as before', async () => {
  sent.length = 0; events.clear();
  await pg.query("update treatment_requests set status='closed' where status='scheduled'");
  const start = future(150), end = new Date(Date.parse(start) + 45 * 60000).toISOString();
  slots = [{ start, end, duration: 45 }];
  const a = await request();
  await assert.rejects(referral.scheduleReferral(a, OTHER, start, null, 'rana', {}), e => e.message === 'forbidden');
  const r1 = await referral.scheduleReferral(a, THERAPIST, start, null, 'rana', { room: 'treatment', priceAgorot: 30000 });
  assert.deepEqual(r1, { status: 'awaiting_payment', planned: true });
  let r = await row(a);
  assert.equal(r.status, 'scheduled'); assert.equal(r.room, 'treatment'); assert.equal(r.calendar_sync, 'held'); assert.equal(events.size, 0);
  assert.equal((await plan(a)).price_agorot, 30000);
  assert.deepEqual(await referral.scheduleReferral(a, THERAPIST, start, null, 'rana', {}), { status: 'awaiting_payment', planned: true }, 'repeating the same time changes nothing');
  assert.equal(events.size, 0);
  // Another therapist, same room, same time.
  const b = await request({ therapist_id: OTHER, therapist: 'דנה לוי' });
  await assert.rejects(referral.scheduleReferral(b, OTHER, start, null, 'other', { room: 'treatment', priceAgorot: 30000 }), e => e.message === 'room_taken');
  assert.equal((await row(b)).status, 'contacted');
  assert.deepEqual(await referral.scheduleReferral(b, OTHER, start, null, 'other', { room: 'classroom' }), { status: 'confirmed', planned: false });
  r = await row(b); assert.equal(r.calendar_sync, 'synced'); assert.equal(r.room, 'classroom'); assert.ok(events.has('other-cal/' + r.calendar_event_id) || events.has('treat-cal/' + r.calendar_event_id));
  // A session that starts within three hours skips the payment step.
  const soon = future(2), c = await request();
  slots = [{ start: soon, end: new Date(Date.parse(soon) + 45 * 60000).toISOString(), duration: 45 }];
  assert.deepEqual(await referral.scheduleReferral(c, THERAPIST, soon, null, 'rana', { room: 'psychologist', priceAgorot: 30000 }), { status: 'confirmed', planned: false });
  assert.equal(await plan(c), undefined);
  // Room occupancy: every scheduled treatment with its room, own rows marked, never a name.
  const busy = await ps.occupancy(THERAPIST);
  assert.equal(busy.length, 3);
  assert.deepEqual(busy.find(x => x.start === new Date(start).toISOString() && x.room === 'classroom'), { start: new Date(start).toISOString(), end, room: 'classroom', mine: false });
  assert.equal(busy.filter(x => x.mine).length, 2);
  assert.deepEqual(Object.keys(busy[0]).sort(), ['end', 'mine', 'room', 'start']);
  // Diary extras and the parent's tracking status of the held time.
  const extras = await ps.diaryExtras([a, b, c]);
  assert.equal(extras[a].payment.status, 'awaiting'); assert.equal(extras[a].payment_message, 'none'); assert.equal(extras[a].room, 'treatment');
  assert.equal(extras[b].payment, null); assert.equal(extras[c].payment, null);
});

test('follow-up session: a new request of the same patient, linked to the first; discarded when it could not be scheduled', async () => {
  const src = (await pg.query("select id from treatment_requests where status='scheduled' and therapist_id=$1 and room='treatment'", [THERAPIST])).rows[0].id;
  assert.equal(await ps.createFollowup(src, OTHER, null), null, 'only the assigned therapist');
  const waiting = await request();
  assert.equal(await ps.createFollowup(waiting, THERAPIST, null), null, 'only after an appointment exists');
  const f = await ps.createFollowup(src, THERAPIST, null);
  const s = await row(src), n = await row(f.id);
  assert.equal(n.patient_name, s.patient_name); assert.equal(n.phone, s.phone); assert.equal(n.followup_of, src); assert.equal(n.status, 'contacted');
  assert.equal(n.therapist_id, THERAPIST); assert.equal(n.duration_minutes, 45); assert.equal(n.room, 'treatment');
  assert.equal(n.availability, 'סוג טיפול: טיפול רגיל\nפגישת המשך'); assert.notEqual(n.ip_hash, s.ip_hash);
  const other = await ps.createFollowup(f.id, THERAPIST, { line: 'סוג טיפול: COGFUN', duration: 60 });
  assert.equal(other, null, 'a follow-up that has no time yet is not a source');
  const cog = await ps.createFollowup(src, THERAPIST, { line: 'סוג טיפול: COGFUN', duration: 60 });
  assert.equal((await row(cog.id)).duration_minutes, 60); assert.equal(therapistTime.serviceFor(therapistTime.parsePricing(PRICING), cog).price, 350);
  await ps.discardFollowup(cog.id, THERAPIST);
  assert.equal(await row(cog.id), undefined);
  await ps.discardFollowup(src, THERAPIST);
  assert.equal((await row(src)).status, 'scheduled', 'never removes a real appointment');
  // Scheduling the follow-up goes through the same payment step.
  const start = future(170); slots = [{ start, end: new Date(Date.parse(start) + 45 * 60000).toISOString(), duration: 45 }];
  assert.deepEqual(await referral.scheduleReferral(f.id, THERAPIST, start, null, 'rana', { room: 'treatment', priceAgorot: 30000 }), { status: 'awaiting_payment', planned: true });
  assert.equal((await row(src)).status, 'scheduled', 'the earlier appointment is untouched');
});
