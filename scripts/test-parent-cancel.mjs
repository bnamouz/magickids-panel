// Parent self-cancellation links: tokens, message copy, panel appointment cancel (lease, ownership, mirror),
// therapist appointments (SQL function from the not-yet-applied migration, emails, tracking), public routes.
// PGlite only; Google, email and the rate limiter are mocks. Nothing is sent and no real database is touched.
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

const cache = {};
function compile(file, overrides = {}) {
  const m = { exports: {} };
  const shared = { '@/lib/booking/cancel-copy': 'lib/booking/cancel-copy.ts', './cancel-copy': 'lib/booking/cancel-copy.ts', './payment-step-core': 'lib/therapists/payment-step-core.ts', '@/lib/booking/cancel-tokens': 'lib/booking/cancel-tokens.ts', '@/lib/http/read-body': 'lib/http/read-body.ts' };
  new Function('require', 'module', 'exports', ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(
    n => overrides[n] ?? (shared[n] ? (cache[shared[n]] ??= compile(shared[n])) : require(n)), m, m.exports);
  return m.exports;
}

// ---- Minimal PostgREST-like client over PGlite (only what these modules use) ----
const pg = new PGlite();
const RPC = { parent_cancel_treatment_appointment: ['p_id', 'p_expected', 'p_change'] };
function orSql(expr, param) {
  const parts = []; let depth = 0, cur = '';
  for (const ch of expr) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch; }
  parts.push(cur);
  const one = t => {
    if (t.startsWith('and(')) return '(' + orSql(t.slice(4, -1), param).split(' or ').join(' and ') + ')';
    const [col, ...rest] = t.split('.'); const op = rest.join('.');
    if (op.startsWith('not.in.(')) return `${col} <> all(${param(op.slice(8, -1).split(','))})`;
    if (op.startsWith('in.(')) return `${col} = any(${param(op.slice(4, -1).split(','))})`;
    const [o, ...v] = op.split('.'); const val = v.join('.');
    return `${col} ${{ eq: '=', lt: '<', gt: '>', lte: '<=', gte: '>=', neq: '<>' }[o]} ${param(val)}`;
  };
  return parts.map(one).join(' or ');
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
      upsert(v) { action = 'upsert'; values = v; return q; },
      eq(k, v) { where.push(`${k} = ${param(v)}`); return q; }, neq(k, v) { where.push(`${k} is distinct from ${param(v)}`); return q; },
      in(k, v) { where.push(`${k} = any(${param(v)})`); return q; }, is(k, v) { where.push(v === null ? `${k} is null` : `${k} = ${param(v)}`); return q; },
      gt(k, v) { where.push(`${k} > ${param(v)}`); return q; }, lt(k, v) { where.push(`${k} < ${param(v)}`); return q; },
      not(k, op, v) { where.push(op === 'is' && v === null ? `${k} is not null` : `not ${k} = ${param(v)}`); return q; },
      or(expr) { where.push('(' + orSql(expr, param) + ')'); return q; },
      order(k, o) { order = `${k} ${o?.ascending === false ? 'desc' : 'asc'}`; return q; }, limit(n) { limit = n; return q; },
      maybeSingle() { single = true; return q; }, single() { single = true; return q; },
      then(res, rej) {
        return (async () => {
          let sql; const w = where.length ? ' where ' + where.join(' and ') : '';
          const cols = columns.replace(/\s+/g, '');
          if (action === 'select') sql = `select ${cols} from ${table}${w}${order ? ' order by ' + order : ''}${limit ? ' limit ' + limit : ''}`;
          if (action === 'update') sql = `update ${table} set ${Object.entries(values).map(([k, v]) => `${k}=${param(v)}`).join(',')}${w} returning ${returning ? cols : 'id'}`;
          if (action === 'insert' || action === 'upsert') sql = `insert into ${table}(${Object.keys(values).join(',')}) values(${Object.values(values).map(v => param(v && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v)).join(',')})${action === 'upsert' ? ' on conflict do nothing' : ''} returning ${returning ? cols : 'id'}`;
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

// ---- Google Calendar mock ----
const events = new Map(); let deletes = 0, failDelete = false, deleteDelay = 0;
const calendarClient = { events: {
  async get({ calendarId, eventId }) { const e = events.get(calendarId + '/' + eventId); if (!e) { const x = new Error('nf'); x.code = 404; throw x; } return { data: e }; },
  async delete({ calendarId, eventId }) { if (deleteDelay) await new Promise(r => setTimeout(r, deleteDelay)); if (failDelete) throw Object.assign(new Error('boom'), { code: 500 }); deletes++; if (!events.delete(calendarId + '/' + eventId)) { const x = new Error('gone'); x.code = 410; throw x; } return {}; },
} };
const gcal = { '@/lib/google-calendar': { getCalendarClient: () => calendarClient, getCalendarId: () => 'main-cal' } };
const supa = { '@/lib/supabase': { getSupabaseAdmin: () => db } };

const tokens = compile('lib/booking/cancel-tokens.ts');
const copy = compile('lib/booking/cancel-copy.ts');
const confirmCopy = compile('lib/appointments/confirmation-copy.ts', { '@/lib/addresses': compile('lib/addresses.ts') });
const reasons = compile('lib/therapists/change-reasons.ts');
const changeMsg = compile('lib/therapists/change-message.ts', { './change-reasons': reasons });
const restored = [];
const bookingServer = { restoreAdhdPayment: async id => { restored.push(id); return true; }, BookingError: class extends Error { constructor(code, status = 503) { super(code); this.code = code; this.status = status; } } };
const apptCancel = compile('lib/appointments/cancel.ts', { ...supa, ...gcal, '@/lib/booking/server': bookingServer });

const future = (h = 48) => new Date(Math.ceil((Date.now() + h * 3600e3) / 60000) * 60000).toISOString();

test('setup schema', async () => {
  await pg.exec(`create role anon; create role authenticated; create role service_role;
    create table appointments(id uuid primary key, status text, scheduled_at timestamptz, appointment_type text, calendar_sync text, calendar_sync_started_at timestamptz,
      gcal_event_id text, gcal_calendar_id text, cancelled_reason text, cancelled_at timestamptz);
    create table website_bookings(id uuid primary key, status text, clinic text, event_id text, calendar_id text, updated_at timestamptz);
    create table audit_log(id uuid primary key default gen_random_uuid(), actor_id uuid, actor_type text, action text, entity_type text, entity_id uuid, metadata jsonb, created_at timestamptz default now());
    create table treatment_requests(id uuid primary key, status text, scheduled_at timestamptz, therapist_id uuid, therapist text, calendar_sync text default 'none', calendar_sync_started_at timestamptz,
      calendar_event_id text, calendar_id text, calendar_synced_at timestamptz, patient_name text, duration_minutes int default 45, parent_hash text, updated_by uuid, updated_at timestamptz);
    create table therapists(id uuid primary key, name text, email text, active boolean default true, token_expires_at timestamptz, token_version int default 1);
    create table therapist_booking_profiles(therapist_id uuid primary key, calendar_id text);
    create table therapist_booking_requests(id uuid primary key, therapist_id uuid, status text, starts_at timestamptz, patient_name text, parent_hash text);
    create table clinic_notifications(id text primary key, state text not null default 'pending');`);
  // Original changes table (without its functions) as in production today.
  const orig = fs.readFileSync('supabase/migrations/20261127090000_treatment_request_changes.sql', 'utf8');
  await pg.exec(orig.slice(orig.indexOf('create table public.treatment_request_changes'), orig.indexOf('-- Move a scheduled appointment')));
});

test('tokens: one HMAC domain per kind, fragment-only URL, no link without a secret', () => {
  const id = randomUUID();
  const a = tokens.cancelToken('appointment', id), t = tokens.cancelToken('treatment', id);
  assert.match(a, /^[0-9a-f]{64}$/); assert.notEqual(a, t);
  assert.equal(tokens.validCancelToken('appointment', id, a), true);
  assert.equal(tokens.validCancelToken('treatment', id, a), false);
  assert.equal(tokens.validCancelToken('appointment', randomUUID(), a), false);
  assert.equal(tokens.validCancelToken('appointment', id, 'zz'), false);
  const url = tokens.cancelUrl('treatment', id, 'ar');
  assert.equal(url, `https://app.magickidsinstitute.com/book/cancel?lang=ar#kind=treatment&id=${id}&token=${t}`);
  const saved = process.env.BOOKING_HASH_SECRET; process.env.BOOKING_HASH_SECRET = 'short';
  try { assert.equal(tokens.cancelUrlOrNull('appointment', id, 'he'), null); assert.equal(tokens.validCancelToken('appointment', id, a), false); }
  finally { process.env.BOOKING_HASH_SECRET = saved; }
});

test('messages: confirmation (he/ar), reschedule block after the note, fallback without link', () => {
  const link = 'https://app.magickidsinstitute.com/book/cancel?lang=he#kind=appointment&id=x&token=y';
  const he = confirmCopy.confirmationMessage('2099-10-21T13:00:00Z', 'מכון', 'he', link);
  assert.ok(he.includes('אם לא תוכלו להגיע, בטלו בבקשה כאן כדי שהשעה תשוחרר:\n' + link + '\nהקישור אישי, אין להעביר אותו לאחרים.\nלשינוי מועד פנו למייל magickids@magickidsinstitute.com.\nתודה, צוות Magic Kids.'));
  assert.ok(!he.includes('לשינוי או לביטול'));
  const ar = confirmCopy.confirmationMessage('2099-10-21T13:00:00Z', null, 'ar', link);
  assert.ok(ar.includes('هاد الرابط شخصي') && ar.includes(link) && ar.endsWith('شكرًا، فريق Magic Kids.'));
  assert.ok(confirmCopy.confirmationMessage('2099-10-21T13:00:00Z', null, 'he').includes('לשינוי או לביטול, פנו למייל'));
  assert.ok(confirmCopy.confirmationMessage('2099-10-21T13:00:00Z', null, 'he', confirmCopy.CANCEL_LINK_PLACEHOLDER).includes('[קישור ביטול אישי]'));
  const base = { language: 'he', contactName: 'דנה', patientName: 'נועם', therapistName: 'רנא כהן', previousAt: '2099-10-21T13:00:00Z', newAt: '2099-10-22T13:00:00Z', reason: 'therapist_unavailable' };
  const lines = changeMsg.buildChangeMessage({ ...base, kind: 'reschedule', note: 'מצטערת', cancelLink: 'L' }).split('\n');
  assert.equal(lines[2], 'הודעה מהמטפלת: מצטערת');
  assert.equal(lines[3], 'אם לא תוכלו להגיע במועד החדש, בטלו בבקשה כאן כדי שהשעה תשוחרר:'); assert.equal(lines[4], 'L');
  assert.ok(lines.at(-1).startsWith('לשאלות או לשינוי נוסף'));
  assert.ok(!changeMsg.buildChangeMessage({ ...base, kind: 'cancel', cancelLink: 'L' }).includes('L\n'));
  assert.ok(!changeMsg.buildChangeMessage({ ...base, kind: 'reschedule' }).includes('בטלו בבקשה'));
});

test('therapist-time WhatsApp: payment line (flagged, after the cost) and the cancel block both present; neither depends on the other', async () => {
  const sent = [];
  let parentPay = true;
  const req = { id: randomUUID(), contact_name: 'דנה', patient_name: 'נועם', phone: '+972500000000', status: 'scheduled', scheduled_at: '2099-10-21T13:00:00Z', duration_minutes: 45, calendar_sync: 'synced', therapist_id: 't1', availability: 'סוג טיפול: טיפול רגיל' };
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: req, error: null }) };
  const tt = compile('lib/therapists/therapist-time.ts', {
    '@/lib/supabase': { getSupabaseAdmin: () => ({ from: () => chain }) },
    '@/lib/moxo/notification': { notifyOnce: async (key, phone, text) => { sent.push({ key, text }); return 'accepted'; } },
    '@/lib/payments/stage3': { parentPayEnabled: () => parentPay },
    './parent-booking': { bookingProfile: async () => ({ booking_mode: 'therapist_time', therapist_id: 't1', therapist: { name: 'רנא כהן', treatments: [] }, pricing: [{ key: 'regular', label: 'טיפול רגיל', price: 300, duration: 45 }] }), treatmentLabels: () => ({ he: 'טיפול' }) },
    './workflow': { notifyAssignment: async () => null },
  });
  const pay = 'לתשלום בכרטיס אשראי: https://app.magickidsinstitute.com/pay?service=therapy&lang=he';
  const old = process.env.UPAY_TREATMENT_CONFIRMATION_LINK_ENABLED;
  try {
    process.env.UPAY_TREATMENT_CONFIRMATION_LINK_ENABLED = '1';
    await tt.notifyTherapistTimeSet(req.id);
    let lines = sent.at(-1).text.split('\n');
    const cost = lines.findIndex(l => l.startsWith('עלות המפגש: 300 ₪'));
    assert.ok(cost > 0); assert.equal(lines[cost + 1], pay); assert.ok(lines[cost + 2].startsWith('כתובת:'));
    const cancel = lines.findIndex(l => l.includes('/book/cancel?lang=he#kind=treatment&id=' + req.id));
    assert.ok(cancel > cost + 1, 'cancel link after the payment line');
    assert.ok(lines.at(-1).startsWith('לשינוי מועד השיבו'));
    assert.equal(sent.at(-1).key, `therapy-time-set:${req.id}:${req.scheduled_at}`);
    // Payment off: cancel block stays, no payment line.
    delete process.env.UPAY_TREATMENT_CONFIRMATION_LINK_ENABLED;
    await tt.notifyTherapistTimeSet(req.id);
    assert.ok(!sent.at(-1).text.includes('/pay?')); assert.ok(sent.at(-1).text.includes('kind=treatment'));
    // No cancel secret: payment line stays, old contact line returns.
    process.env.UPAY_TREATMENT_CONFIRMATION_LINK_ENABLED = '1';
    const secret = process.env.BOOKING_HASH_SECRET; delete process.env.BOOKING_HASH_SECRET;
    try { await tt.notifyTherapistTimeSet(req.id); } finally { process.env.BOOKING_HASH_SECRET = secret; }
    lines = sent.at(-1).text.split('\n');
    assert.ok(lines.includes(pay)); assert.ok(!sent.at(-1).text.includes('/book/cancel'));
    assert.ok(lines.at(-1).startsWith('לשינוי או ביטול השיבו'));
  } finally {
    if (old === undefined) delete process.env.UPAY_TREATMENT_CONFIRMATION_LINK_ENABLED; else process.env.UPAY_TREATMENT_CONFIRMATION_LINK_ENABLED = old;
  }
});

async function appt(extra = {}) {
  const id = randomUUID(), start = extra.scheduled_at ?? future();
  const ev = 'appt' + id.replaceAll('-', '');
  await pg.query('insert into appointments(id,status,scheduled_at,appointment_type,calendar_sync,calendar_sync_started_at,gcal_event_id,gcal_calendar_id) values($1,$2,$3,$4,$5,$6,$7,$8)',
    [id, extra.status ?? 'scheduled', start, 'assessment', extra.calendar_sync ?? 'synced', extra.started ?? null, ev, 'main-cal']);
  if (extra.event !== false) events.set('main-cal/' + ev, { status: 'confirmed', start: { dateTime: start }, extendedProperties: { private: extra.marker ?? { appointmentId: id } } });
  return { id, start: (await pg.query('select scheduled_at from appointments where id=$1', [id])).rows[0].scheduled_at.toISOString(), ev };
}
const row = async id => (await pg.query('select * from appointments where id=$1', [id])).rows[0];
const parent = { id: 'parent_link', type: 'parent' };

test('appointment: parent needs the shown start and a future time; nothing is touched otherwise', async () => {
  deletes = 0;
  const a = await appt();
  assert.deepEqual(await apptCancel.cancelAppointment(a.id, null, parent, { expectedStart: future(72) }), { ok: false, error: 'changed' });
  assert.deepEqual(await apptCancel.cancelAppointment(a.id, null, parent, {}), { ok: false, error: 'changed' });
  const p = await appt({ scheduled_at: new Date(Date.now() - 60e3).toISOString() });
  assert.deepEqual(await apptCancel.cancelAppointment(p.id, null, parent, { expectedStart: p.start }), { ok: false, error: 'past' });
  const done = await appt({ status: 'completed' });
  assert.deepEqual(await apptCancel.cancelAppointment(done.id, null, parent, { expectedStart: done.start }), { ok: false, error: 'not_cancellable' });
  assert.equal(deletes, 0); assert.equal((await row(a.id)).calendar_sync, 'synced');
});

test('appointment: parent cancel deletes own event, marks cancelled, audits; repeat is already', async () => {
  const a = await appt();
  assert.deepEqual(await apptCancel.cancelAppointment(a.id, null, parent, { expectedStart: a.start }), { ok: true });
  const r = await row(a.id);
  assert.equal(r.status, 'cancelled'); assert.equal(r.cancelled_reason, 'parent_link'); assert.equal(r.calendar_sync, 'synced');
  assert.equal(events.has('main-cal/' + a.ev), false);
  const audit = (await pg.query("select actor_type,metadata from audit_log where entity_id=$1 and action='appointment_cancelled'", [a.id])).rows;
  assert.equal(audit.length, 1); assert.equal(audit[0].actor_type, 'parent'); assert.equal(audit[0].metadata.via, 'parent_link');
  assert.deepEqual(await apptCancel.cancelAppointment(a.id, null, parent, { expectedStart: a.start }), { ok: true, already: true });
});

test('appointment: concurrent cancels delete once; an expired lease can be taken over; a live one cannot', async () => {
  deletes = 0; deleteDelay = 30;
  const a = await appt();
  const [x, y] = await Promise.all([apptCancel.cancelAppointment(a.id, null, parent, { expectedStart: a.start }), apptCancel.cancelAppointment(a.id, null, { id: 's', type: 'system' })]);
  deleteDelay = 0;
  assert.equal(deletes, 1);
  assert.equal([x, y].filter(o => o.ok && !o.already).length, 1);
  assert.equal((await row(a.id)).status, 'cancelled');
  const live = await appt({ calendar_sync: 'cancelling', started: new Date(Date.now() - 30e3).toISOString() });
  assert.deepEqual(await apptCancel.cancelAppointment(live.id, null, parent, { expectedStart: live.start }), { ok: false, error: 'sync_pending' });
  const stale = await appt({ calendar_sync: 'cancelling', started: new Date(Date.now() - 5 * 60e3).toISOString() });
  assert.deepEqual(await apptCancel.cancelAppointment(stale.id, null, parent, { expectedStart: stale.start }), { ok: true });
  const syncing = await appt({ calendar_sync: 'syncing' });
  assert.deepEqual(await apptCancel.cancelAppointment(syncing.id, 'x', { id: 'u', type: 'staff' }), { ok: false, error: 'sync_pending' });
});

test('appointment: Google failure leaves the lease (no recreate); retry after the lease finishes', async () => {
  const a = await appt(); failDelete = true;
  assert.deepEqual(await apptCancel.cancelAppointment(a.id, null, parent, { expectedStart: a.start }), { ok: false, error: 'calendar_pending' });
  failDelete = false;
  assert.equal((await row(a.id)).calendar_sync, 'cancelling'); assert.equal((await row(a.id)).status, 'scheduled');
  await pg.query("update appointments set calendar_sync_started_at=now()-interval '4 minutes' where id=$1", [a.id]);
  assert.deepEqual(await apptCancel.cancelAppointment(a.id, null, parent, { expectedStart: a.start }), { ok: true });
});

test('appointment: foreign or unmarked event is never deleted by the parent; verified website mirror is', async () => {
  deletes = 0;
  const f = await appt({ marker: { appointmentId: randomUUID() } });
  assert.deepEqual(await apptCancel.cancelAppointment(f.id, null, parent, { expectedStart: f.start }), { ok: false, error: 'foreign_event' });
  assert.equal(deletes, 0); assert.equal((await row(f.id)).calendar_sync, 'synced'); assert.equal((await row(f.id)).status, 'scheduled');
  const u = await appt({ marker: {} });
  assert.deepEqual(await apptCancel.cancelAppointment(u.id, null, parent, { expectedStart: u.start }), { ok: false, error: 'foreign_event' });
  const wb = randomUUID();
  const bad = await appt({ marker: { websiteBooking: wb } }); // no website_bookings row bound to this event
  assert.deepEqual(await apptCancel.cancelAppointment(bad.id, null, parent, { expectedStart: bad.start }), { ok: false, error: 'foreign_event' });
  const m = await appt({ marker: { websiteBooking: wb, clinic: 'adhd' } });
  await pg.query("insert into website_bookings(id,status,clinic,event_id,calendar_id) values($1,'confirmed','adhd',$2,'main-cal')", [wb, m.ev]);
  restored.length = 0;
  assert.deepEqual(await apptCancel.cancelAppointment(m.id, null, parent, { expectedStart: m.start }), { ok: true });
  assert.equal(deletes, 1);
  assert.equal((await pg.query('select status from website_bookings where id=$1', [wb])).rows[0].status, 'released');
  assert.deepEqual(restored, [wb]);
  // Staff path is unchanged: no ownership check, cancels any non-cancelled appointment.
  assert.deepEqual(await apptCancel.cancelAppointment(f.id, 'x', { id: randomUUID(), type: 'staff' }), { ok: true });
});

test('appointment: an event moved in Google to another time is not cancelled by the parent', async () => {
  deletes = 0;
  const a = await appt();
  events.get('main-cal/' + a.ev).start = { dateTime: future(120) };
  assert.deepEqual(await apptCancel.cancelAppointment(a.id, null, parent, { expectedStart: a.start }), { ok: false, error: 'foreign_event' });
  assert.equal(deletes, 0); assert.equal((await row(a.id)).status, 'scheduled');
});

// ---- Therapist appointments ----
const mails = [];
let mailDown = false;
// Same contract as lib/therapists/mail.ts: a row per key; only a new/pending key is sent; a database outage leaves no row.
const emailOnce = async (id, to, subject, body) => {
  if (mailDown) return 'unavailable';
  await pg.query("insert into clinic_notifications(id) values($1) on conflict do nothing", [id]);
  const c = await pg.query("update clinic_notifications set state='sending' where id=$1 and state='pending' returning id", [id]);
  if (!c.rows.length) return (await pg.query('select state from clinic_notifications where id=$1', [id])).rows[0].state;
  mails.push({ id, to, subject, body }); await pg.query("update clinic_notifications set state='accepted' where id=$1", [id]); return 'accepted';
};
const calendar = compile('lib/therapists/calendar.ts', { ...supa, ...gcal, '@/lib/calendar-consistency': { ensureCalendarEvent: async () => null } });
let decide = async () => ({ status: 'cancelled' });
const pb = { BookingError: class extends Error { constructor(m, s = 409) { super(m); this.status = s; } }, bookingHash: t => 'h:' + t, decideBooking: (...a) => decide(...a), PARENT_CANCEL_AUDIT: 'therapy_booking_parent_cancelled', parentCancelledBookings: async () => new Set() };
const pc = compile('lib/therapists/parent-cancel.ts', { ...supa, './mail': { emailOnce }, './calendar': calendar, './parent-booking': pb, './portal-link': { therapistPortalLink: async () => 'https://portal/x' } });
const tid = randomUUID();
async function treatment(extra = {}) {
  const id = randomUUID(), start = extra.scheduled_at ?? future();
  await pg.query("insert into treatment_requests(id,status,scheduled_at,therapist_id,calendar_sync,calendar_event_id,calendar_id,patient_name,parent_hash) values($1,$2,$3,$4,$5,$6,'treat-cal','נועם',$7)",
    [id, extra.status ?? 'scheduled', start, extra.therapist ?? tid, extra.calendar_sync ?? 'synced', 'treatment' + id.replaceAll('-', ''), 'h:tok-' + id]);
  events.set('treat-cal/treatment' + id.replaceAll('-', ''), { status: 'confirmed', extendedProperties: { private: { treatmentRequest: id } } });
  return { id, start: (await pg.query('select scheduled_at from treatment_requests where id=$1', [id])).rows[0].scheduled_at.toISOString() };
}
const trow = async id => (await pg.query('select * from treatment_requests where id=$1', [id])).rows[0];

test('treatment: before the migration the parent sees unavailable and nothing changes', async () => {
  await pg.query("insert into therapists(id,name,email) values($1,'רנא','rana@example.com')", [tid]);
  const t = await treatment();
  assert.deepEqual(await pc.parentCancelTreatment(t.id, true), { cancelled: false, start: t.start });
  await assert.rejects(pc.parentCancelTreatment(t.id, false, t.start), e => e.message === 'unavailable');
  assert.equal((await trow(t.id)).status, 'scheduled');
  assert.equal((await pg.query('select count(*)::int n from treatment_request_changes')).rows[0].n, 0);
  assert.equal(mails.length, 0);
});

test('treatment: migration applies; actor check widened; staff-only check kept', async () => {
  await pg.exec(fs.readFileSync('supabase/migrations/20261201090000_parent_cancel_treatment.sql', 'utf8'));
  const defs = (await pg.query("select pg_get_constraintdef(oid) d from pg_constraint where conrelid='public.treatment_request_changes'::regclass and contype='c'")).rows.map(r => r.d).join('\n');
  assert.match(defs, /parent/); assert.match(defs, /staff_id IS NULL/i);
  const t = await treatment();
  await assert.rejects(pg.query("insert into treatment_request_changes(id,request_id,kind,reason,actor) values($1,$2,'cancelled','x_y','robot')", [randomUUID(), t.id]));
  const fn = (await pg.query("select has_function_privilege('anon','public.parent_cancel_treatment_appointment(uuid,timestamptz,uuid)','EXECUTE') a")).rows[0].a;
  assert.equal(fn, false);
});

test('treatment: confirm needs the shown start; SQL rechecks start and future under the lock', async () => {
  const t = await treatment();
  await assert.rejects(pc.parentCancelTreatment(t.id, false, future(96)), e => e.message === 'changed');
  assert.equal(await (await db.rpc('parent_cancel_treatment_appointment', { p_id: t.id, p_expected: future(96), p_change: randomUUID() })).data, 'changed');
  await pg.query("update treatment_requests set scheduled_at=now()-interval '1 minute' where id=$1", [t.id]);
  const past = (await trow(t.id)).scheduled_at;
  assert.equal((await db.rpc('parent_cancel_treatment_appointment', { p_id: t.id, p_expected: past, p_change: randomUUID() })).data, 'past');
  await assert.rejects(pc.parentCancelTreatment(t.id, false, past.toISOString()), e => e.message === 'past_appointment');
  const s = await treatment({ calendar_sync: 'syncing' });
  await assert.rejects(pc.parentCancelTreatment(s.id, false, s.start), e => e.message === 'processing');
  assert.equal((await pg.query("select count(*)::int n from treatment_request_changes where actor='parent'")).rows[0].n, 0);
});

test('treatment: parent cancel records actor parent, removes own event, one email, repeat re-uses the key', async () => {
  mails.length = 0;
  const t = await treatment();
  assert.deepEqual(await pc.parentCancelTreatment(t.id, false, t.start), { cancelled: true });
  const r = await trow(t.id);
  assert.equal(r.status, 'contacted'); assert.equal(r.scheduled_at, null); assert.equal(r.calendar_sync, 'synced');
  assert.equal(events.has('treat-cal/treatment' + t.id.replaceAll('-', '')), false);
  const ch = (await pg.query('select * from treatment_request_changes where request_id=$1', [t.id])).rows;
  assert.equal(ch.length, 1); assert.equal(ch[0].actor, 'parent'); assert.equal(ch[0].reason, 'parent_cancelled'); assert.equal(ch[0].staff_id, null); assert.equal(ch[0].whatsapp, 'skipped');
  assert.equal(mails.length, 1); assert.equal(mails[0].id, `parent-cancel:treatment:${ch[0].id}`); assert.equal(mails[0].to, 'rana@example.com');
  assert.match(mails[0].body, /ההורה ביטל\/ה דרך הקישור האישי את המפגש של נועם/); assert.match(mails[0].body, /נשארה ברשימה שלך/); assert.match(mails[0].body, /https:\/\/portal\/x/);
  assert.deepEqual(await pc.parentCancelTreatment(t.id, true), { cancelled: true, already: true });
  assert.deepEqual(await pc.parentCancelTreatment(t.id, false, t.start), { cancelled: true, already: true });
  assert.equal(mails.length, 1, 'retry uses the same persisted key');
  assert.equal((await pg.query('select count(*)::int n from treatment_request_changes where request_id=$1', [t.id])).rows[0].n, 1);
});

test('treatment: Google failure keeps the cancellation and leaves the event for the worker retry; foreign event untouched', async () => {
  const t = await treatment(); failDelete = true;
  assert.deepEqual(await pc.parentCancelTreatment(t.id, false, t.start), { cancelled: true });
  failDelete = false;
  assert.equal((await trow(t.id)).calendar_sync, 'failed');
  assert.equal(await calendar.syncTreatment(t.id), 'synced');
  const f = await treatment(); events.get('treat-cal/treatment' + f.id.replaceAll('-', '')).extendedProperties.private.treatmentRequest = randomUUID();
  deletes = 0;
  assert.deepEqual(await pc.parentCancelTreatment(f.id, false, f.start), { cancelled: true });
  assert.equal(deletes, 0); assert.equal(events.has('treat-cal/treatment' + f.id.replaceAll('-', '')), true);
});

test('therapist email: a lost send (outage) is recovered by the worker once; accepted/unknown are never re-sent', async () => {
  mails.length = 0; mailDown = true;
  const t = await treatment();
  assert.deepEqual(await pc.parentCancelTreatment(t.id, false, t.start), { cancelled: true });
  assert.equal(mails.length, 0);
  assert.deepEqual(await pc.parentCancelTreatment(t.id, true), { cancelled: true, already: true });
  mailDown = false;
  assert.ok(await pc.recoverParentCancelEmails() >= 1);
  assert.equal(mails.filter(m => m.id.includes(':treatment:')).length, 1);
  await pc.recoverParentCancelEmails(); await pc.recoverParentCancelEmails();
  assert.equal(mails.length, 1, 'recovered once only');
  const key = mails[0].id;
  await pg.query("update clinic_notifications set state='unknown' where id=$1", [key]);
  await pc.recoverParentCancelEmails();
  assert.equal(mails.length, 1, 'uncertain send is not repeated');
});

test('therapist email recovery: 20+ newer accepted cancellations do not starve an older unsent one', async () => {
  mails.length = 0;
  const old = await treatment();
  mailDown = true; assert.deepEqual(await pc.parentCancelTreatment(old.id, false, old.start), { cancelled: true }); mailDown = false;
  await pg.query("update treatment_request_changes set created_at=now()-interval '1 day' where request_id=$1", [old.id]);
  for (let i = 0; i < 22; i++) { const t = await treatment(); await pc.parentCancelTreatment(t.id, false, t.start); }
  const before = mails.length;
  await pc.recoverParentCancelEmails();
  const oldKey = (await pg.query('select id from treatment_request_changes where request_id=$1', [old.id])).rows[0].id;
  assert.equal(mails.length, before + 1); assert.equal(mails.at(-1).id, `parent-cancel:treatment:${oldKey}`);
});

async function tbr(status = 'confirmed', start = future()) {
  const id = randomUUID();
  await pg.query("insert into therapist_booking_requests(id,therapist_id,status,starts_at,patient_name,parent_hash) values($1,$2,$3,$4,'מאיה',$5)", [id, tid, status, start, 'h:tok-' + id]);
  return { id, start: (await pg.query('select starts_at from therapist_booking_requests where id=$1', [id])).rows[0].starts_at.toISOString() };
}
test('therapy booking (tracking): pending refused; confirmed cancels via decideBooking with parent attribution and one email', async () => {
  mails.length = 0;
  const p = await tbr('pending');
  await assert.rejects(pc.parentCancelTracked(p.id, 'tok-' + p.id, true), e => e.message === 'not_cancellable');
  await assert.rejects(pc.parentCancelTracked(p.id, 'wrong', true), e => e.message === 'not_found');
  const b = await tbr();
  const calls = [];
  decide = async (id, therapist, action) => { calls.push([id, therapist, action]); await pg.query("update therapist_booking_requests set status='cancelled' where id=$1", [id]); return { status: 'cancelled' }; };
  assert.deepEqual(await pc.parentCancelTracked(b.id, 'tok-' + b.id, true), { cancelled: false, start: b.start });
  assert.equal(calls.length, 0);
  await assert.rejects(pc.parentCancelTracked(b.id, 'tok-' + b.id, false, future(100)), e => e.message === 'changed');
  assert.deepEqual(await pc.parentCancelTracked(b.id, 'tok-' + b.id, false, b.start), { cancelled: true });
  assert.deepEqual(calls, [[b.id, tid, 'cancel']]);
  assert.equal((await pg.query("select count(*)::int n from audit_log where entity_id=$1 and action='therapy_booking_parent_cancelled'", [b.id])).rows[0].n, 1);
  assert.equal(mails.length, 1); assert.equal(mails[0].id, `parent-cancel:booking:${b.id}`); assert.match(mails[0].body, /השעה שוחררה ביומן שלך/);
  assert.deepEqual(await pc.parentCancelTracked(b.id, 'tok-' + b.id, false, b.start), { cancelled: true, already: true });
  assert.equal(mails.length, 1);
  // Definite failure (not our event): the parent attribution is withdrawn.
  const m = await tbr();
  decide = async () => { throw new pb.BookingError('event_mismatch'); };
  await assert.rejects(pc.parentCancelTracked(m.id, 'tok-' + m.id, false, m.start), e => e.message === 'unavailable');
  assert.equal((await pg.query("select count(*)::int n from audit_log where entity_id=$1", [m.id])).rows[0].n, 0);
  // Busy lease: processing, attribution kept for the retry.
  const k = await tbr('cancelling');
  decide = async () => { throw new pb.BookingError('busy'); };
  await assert.rejects(pc.parentCancelTracked(k.id, 'tok-' + k.id, false, k.start), e => e.message === 'processing');
  const past = await tbr('confirmed', new Date(Date.now() - 60e3).toISOString());
  await assert.rejects(pc.parentCancelTracked(past.id, 'tok-' + past.id, true), e => e.message === 'past_appointment');
});

// ---- Public route ----
let limited = false, previews = [];
const route = compile('app/api/booking/cancel/route.ts', {
  ...supa,
  '@/lib/booking/server': { BookingError: bookingServer.BookingError, cancelBooking: async (...a) => { previews.push(['booking', ...a]); return { cancelled: false, start: '2099-01-01T10:00:00+00:00' }; } },
  '@/lib/booking/cancel-rate': { CancelRateError: class extends Error { constructor(c, s) { super(c); this.code = c; this.status = s; } }, clientIp: () => 'ip', takeCancelBudget: async () => { if (limited) { const E = route.__rate; throw new E('rate_limited', 429); } } },
  '@/lib/appointments/cancel': apptCancel,
  '@/lib/therapists/parent-booking': pb,
  '@/lib/therapists/parent-cancel': pc,
});
const rateMod = compile('lib/booking/cancel-rate.ts', supa);
const req = (body, { origin = 'https://app.example', raw } = {}) => {
  const text = raw ?? JSON.stringify(body);
  return { ip: 'ip', headers: new Headers({ origin }), nextUrl: new URL('https://app.example/api/booking/cancel'), body: new Response(text).body };
};
test('route: origin, size, schema, token, start-required, no-store; appointment preview shows only the time', async () => {
  const a = await appt();
  const tok = tokens.cancelToken('appointment', a.id);
  const r1 = await route.POST(req({ kind: 'appointment', id: a.id, token: tok, preview: true }, { origin: 'https://evil.example' }));
  assert.equal(r1.status, 403);
  assert.equal((await route.POST(req(null, { raw: 'x'.repeat(2000) }))).status, 400);
  assert.equal((await route.POST(req(null, { raw: '{bad' }))).status, 400);
  assert.equal((await route.POST(req({ id: 'nope', token: 'x' }))).status, 400);
  assert.equal((await route.POST(req({ kind: 'appointment', id: a.id, token: tok }))).status, 400, 'confirm without start');
  const bad = await route.POST(req({ kind: 'appointment', id: a.id, token: tokens.cancelToken('treatment', a.id), preview: true }));
  assert.equal(bad.status, 403); assert.deepEqual(await bad.json(), { error: 'invalid_link' });
  const ok = await route.POST(req({ kind: 'appointment', id: a.id, token: tok, preview: true }));
  assert.equal(ok.status, 200); assert.equal(ok.headers.get('cache-control'), 'no-store'); assert.equal(ok.headers.get('referrer-policy'), 'no-referrer');
  const body = await ok.json(); assert.deepEqual(Object.keys(body).sort(), ['cancelled', 'start']); assert.equal(Date.parse(body.start), Date.parse(a.start));
  assert.equal((await row(a.id)).calendar_sync, 'synced');
  const moved = await route.POST(req({ kind: 'appointment', id: a.id, token: tok, start: future(200) }));
  assert.equal(moved.status, 409); assert.deepEqual(await moved.json(), { error: 'changed' });
  const done = await route.POST(req({ kind: 'appointment', id: a.id, token: tok, start: a.start }));
  assert.deepEqual(await done.json(), { cancelled: true });
  assert.deepEqual(await (await route.POST(req({ kind: 'appointment', id: a.id, token: tok, preview: true }))).json(), { cancelled: true, already: true });
  // Legacy website link without kind keeps working.
  previews = [];
  const w = randomUUID();
  assert.equal((await route.POST(req({ id: w, token: 'a'.repeat(64), preview: true, clinic: 'adhd' }))).status, 200);
  assert.deepEqual(previews[0].slice(0, 5), ['booking', 'adhd', w, 'a'.repeat(64), true]);
});
test('route: rate limiter has its own bucket namespace and fails closed', async () => {
  const b = rateMod.cancelIpBucket('1.2.3.4');
  assert.match(b, /^cancel:[0-9a-f]{64}$/); assert.notEqual(b, rateMod.cancelIpBucket('1.2.3.5'));
  let args; const limiter = compile('lib/booking/cancel-rate.ts', { '@/lib/supabase': { getSupabaseAdmin: () => ({ rpc: async (n, a) => { args = [n, a]; return { data: null, error: { message: 'down' } }; } }) } });
  await assert.rejects(limiter.takeCancelBudget('1.2.3.4'), e => e.code === 'unavailable' && e.status === 503);
  assert.equal(args[0], 'card_ingress_take'); assert.ok(args[1].p_buckets.every(x => x.startsWith('cancel:'))); assert.ok(!args[1].p_buckets.includes('global'));
  const blocked = compile('lib/booking/cancel-rate.ts', { '@/lib/supabase': { getSupabaseAdmin: () => ({ rpc: async () => ({ data: 'cancel:x', error: null }) }) } });
  await assert.rejects(blocked.takeCancelBudget('1.2.3.4'), e => e.code === 'rate_limited' && e.status === 429);
});
