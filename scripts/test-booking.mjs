import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
function compile(relative, overrides = {}) {
  const source = fs.readFileSync(path.join(root, relative), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  // Project modules that are not explicitly mocked are compiled from source (same overrides), so new internal imports never break the harness.
  const local = name => name.startsWith('@/') ? name.slice(2) : name.startsWith('./') || name.startsWith('../') ? path.relative(root, path.resolve(root, path.dirname(relative), name)) : null;
  const load = name => { const rel = local(name); if (!rel) return require(name); const file = ['.ts', '.tsx', '/index.ts'].map(ext => rel + ext).find(f => fs.existsSync(path.join(root, f))); return file ? compile(file, overrides) : require(name); };
  new Function('require', 'module', 'exports', js)(name => name in overrides ? overrides[name] : load(name), module, module.exports);
  return module.exports;
}
const schedule = compile('lib/booking/schedule.ts');
const parentQuestions = compile('questions/vanderbilt_parent.ts');
const teacherQuestions = compile('questions/vanderbilt_teacher.ts');
const progress = compile('lib/intake/progress.ts', { '@/questions/vanderbilt_parent': parentQuestions, '@/questions/vanderbilt_teacher': teacherQuestions });
const fullForms = () => [parentQuestions.VANDERBILT_PARENT_QUESTIONS,teacherQuestions.VANDERBILT_TEACHER_QUESTIONS].map((questions,index)=>({ type:index===0?'vanderbilt_parent':'vanderbilt_teacher', is_complete:true, submitted_at:new Date().toISOString(), responses:Object.fromEntries(questions.map(q=>[q.id,q.section==='A'?0:1])) }));

test('Israel daylight saving and clinic windows', () => {
  assert.equal(schedule.localToUTC('2026-07-08', 960).toISOString(), '2026-07-08T13:00:00.000Z');
  assert.equal(schedule.localToUTC('2026-12-09', 960).toISOString(), '2026-12-09T14:00:00.000Z');
  const candidates = schedule.candidateSlots('adhd', new Date('2026-10-20T00:00:00Z'));
  assert.ok(candidates.some(slot => slot.endsWith('13:00:00.000Z')));
  assert.ok(candidates.some(slot => slot.endsWith('14:00:00.000Z')));
  for (const slot of candidates) {
    const local = schedule.localParts(new Date(slot));
    assert.equal(new Date(`${local.date}T12:00:00Z`).getUTCDay(), 3);
    assert.ok([960, 1020, 1080, 1140].includes(local.minutes));
  }
  const peds = schedule.candidateSlots('pediatrics', new Date('2026-09-07T06:00:00Z'));
  assert.ok(peds.every(slot => Date.parse(slot) >= Date.parse('2026-09-07T06:15:00Z')));
  assert.ok(!peds.some(slot => schedule.localParts(new Date(slot)).date === '2026-09-13'));
  const friday = peds.filter(slot => schedule.localParts(new Date(slot)).date === '2026-09-11');
  assert.equal(friday.length, 18);
  assert.deepEqual(friday.map(slot => schedule.localParts(new Date(slot)).minutes), Array.from({length:18}, (_,i) => 570+i*10));
  assert.equal(schedule.durationFor('pediatrics'), 10);
  assert.equal(schedule.durationFor('adhd'), 60);
  const tuesday = peds.filter(slot => schedule.localParts(new Date(slot)).date === '2026-09-08');
  assert.equal(tuesday.length, 24);
  assert.equal(schedule.localParts(new Date(tuesday[0])).minutes, 960);
  assert.equal(schedule.localParts(new Date(tuesday.at(-1))).minutes, 1190);
  const wednesday = peds.filter(slot => schedule.localParts(new Date(slot)).date === '2026-09-09');
  assert.deepEqual(wednesday.map(slot => schedule.localParts(new Date(slot)).minutes), Array.from({length:21}, (_,i) => 600+i*10));
  // Existing half-hour visits must still block all three new ten-minute slots.
  assert.deepEqual(schedule.freeSlots('pediatrics', friday, [{start:friday[0],end:friday[3]}]), friday.slice(3));
});
test('pediatrics Monday/Tuesday hours in summer and winter, with all other clinic windows preserved', () => {
  const expected = {1:[600,930],2:[960,1200],3:[600,810],4:[1020,1200],5:[570,750],6:[570,750]};
  for(const now of ['2026-09-20T00:00:00Z','2026-12-06T00:00:00Z']){
    const days = new Map();
    for(const slot of schedule.candidateSlots('pediatrics',new Date(now))){
      const local=schedule.localParts(new Date(slot));
      if(!days.has(local.date))days.set(local.date,[]);
      days.get(local.date).push(local.minutes);
    }
    for(const [date,minutes] of days){
      const weekday=new Date(`${date}T12:00:00Z`).getUTCDay();
      assert.notEqual(weekday,0);
      const [start,end]=date === '2026-10-12' ? [600,900] : expected[weekday];
      assert.deepEqual(minutes,Array.from({length:(end-start)/10},(_,i)=>start+i*10));
    }
    for(const weekday of [1,2])assert.ok([...days.keys()].some(date=>new Date(`${date}T12:00:00Z`).getUTCDay()===weekday));
    for(const slot of schedule.candidateSlots('adhd',new Date(now))){
      const local=schedule.localParts(new Date(slot));
      assert.equal(new Date(`${local.date}T12:00:00Z`).getUTCDay(),3);
      assert.ok([960,1020,1080,1140].includes(local.minutes));
    }
  }
});
test('Busy boundaries, all-day events and calendar errors fail closed', () => {
  const candidates = ['2026-09-09T13:00:00.000Z', '2026-09-09T13:30:00.000Z'];
  assert.deepEqual(schedule.freeSlots('pediatrics', candidates, [{ start: candidates[0], end: candidates[1] }]), [candidates[1]]);
  assert.deepEqual(schedule.freeSlots('pediatrics', candidates, [{ start: '2026-09-09T00:00:00Z', end: '2026-09-10T00:00:00Z' }]), []);
  assert.throws(() => schedule.parseFreeBusy({ peds: { busy: [] }, adhd: { errors: [{ reason: 'notFound' }] } }, ['peds', 'adhd']));
  assert.throws(() => schedule.parseFreeBusy({ peds: { busy: [] } }, ['peds', 'adhd']));
  assert.throws(() => schedule.parseFreeBusy({ peds: { busy: [{ start: 'broken', end: 'broken' }] } }, ['peds']));
});

// SQL-backed Supabase adapter: exercises the actual migration/RPC in PostgreSQL.
function adapter(pg, intake) {
  return {
    async rpc(_name, args) {
      try {
        const keys = ['p_id','p_clinic','p_start','p_end','p_fingerprint','p_phone_hash','p_ip_hash','p_session_id','p_calendar_id','p_event_id','p_attempt_id'];
        const result = await pg.query(`select public.reserve_website_booking(${keys.map((_,i) => `$${i+1}`).join(',')}) as result`, keys.map(key => args[key]));
        return { data: result.rows[0].result, error: null };
      } catch (error) { return { data: null, error }; }
    },
    from(table) {
      let columns = '*', action = 'select', values, limit, single = false, filters = [], ignore = false;
      const q = {
        select(v = '*') { columns = v; return q; },
        eq(key,v) { filters.push([key,'=',v]); return q; }, neq(key,v) { filters.push([key,'<>',v]); return q; },
        in(key,v) { filters.push([key,'=any(',v]); return q; }, is(key,v) { filters.push([key, v === null ? ' is ' : '=', v]); return q; },
        lte(key,v) { filters.push([key,'<=',v]); return q; },
        gt(key,v) { filters.push([key,'>',v]); return q; }, gte(key,v) { filters.push([key,'>=',v]); return q; }, lt(key,v) { filters.push([key,'<',v]); return q; },
        limit(v) { limit = v; return q; },
        insert(v) { action = 'insert'; values = v; return q; }, update(v) { action = 'update'; values = v; return q; },
        upsert(v) { action = 'insert'; values = v; ignore = true; return q; },
        maybeSingle() { single = true; return q; }, single() { single = true; return q; },
        then(resolve,reject) {
          return (async () => {
            if (table === 'questionnaires') return { data: intake.forms, error: null };
            if (table === 'intake_sessions') return { data: intake && filters.some(([key,,v]) => key === 'parent_token' && v === intake.token) ? intake : null, error: null };
            const params = [];
            const param = value => { params.push(value); return `$${params.length}`; };
            let sql;
            if (action === 'select') sql = `select ${columns} from ${table}`;
            if (action === 'update') sql = `update ${table} set ${Object.entries(values).map(([key,v]) => `${key}=${param(v)}`).join(',')}`;
            if (action === 'insert') sql = `insert into ${table}(${Object.keys(values).join(',')}) values(${Object.values(values).map(param).join(',')})${ignore ? ' on conflict (id) do nothing' : ''}`;
            if (filters.length) sql += ` where ${filters.map(([key,op,v]) => `${key}${op}${param(v)}${op.endsWith('(') ? ')' : ''}`).join(' and ')}`;
            if (action === 'select' && limit) sql += ` limit ${limit}`;
            if (action !== 'select') sql += ` returning ${columns}`;
            try { const result = await pg.query(sql, params); return { data: single ? result.rows[0] ?? null : result.rows, error: null }; }
            catch (error) { return { data: null, error }; }
          })().then(resolve,reject);
        },
      };
      return q;
    },
  };
}

test('Public booking integration with SQL reservations and mocked Google', async t => {
  const pg = new PGlite();
  await pg.exec('create role anon; create role authenticated; create role service_role;');
  await pg.exec(fs.readFileSync(path.join(root, 'db/migrations/20260907_website_bookings.sql'), 'utf8'));
  await pg.exec(fs.readFileSync(path.join(root, 'supabase/migrations/20261021140000_clinic_day_overrides.sql'), 'utf8').replace(/^insert[\s\S]*$/m, ''));
  await pg.exec('create table appointments(id uuid primary key, session_id uuid, patient_id uuid, appointment_type text, scheduled_at timestamptz, duration_minutes int, status text, gcal_event_id text, gcal_calendar_id text, location text, notes text);');
  // Minimal shape of the ADHD payment link row that a cancellation restores (supabase/migrations/*adhd_payment*).
  await pg.exec('create table adhd_payment_requests(id uuid primary key, status text, booking_id uuid, booked_at timestamptz, booking_token_expires_at timestamptz, updated_at timestamptz);');
  const intake = { id: randomUUID(), patient_id: randomUUID(), token: randomUUID(), parent_token_expires_at: '2099-01-01T00:00:00Z', forms: fullForms(), patients: { first_name: 'Test', last_name: 'Child' } };
  const envBefore = { ...process.env };
  process.env.PUBLIC_BOOKING_ENABLED = 'true'; process.env.BOOKING_HASH_SECRET = 'local-test-secret-that-is-never-deployed';
  const events = new Map(); let writes = [], busy = [], failWrite = false, missingCalendar = false, accessRole = 'writer';
  const google = {
    calendarList: { async get() { return { data: { accessRole } }; } },
    freebusy: { async query() { return { data: { calendars: { peds: { busy }, adhd: missingCalendar ? { errors: [{ reason: 'forbidden' }] } : { busy } } } }; } },
    events: {
      async delete({calendarId,eventId}) { if(failWrite)throw new Error('timeout'); events.delete(`${calendarId}/${eventId}`); return {}; },
      async get({ calendarId, eventId }) { const event = events.get(`${calendarId}/${eventId}`); if (!event) throw Object.assign(new Error('not found'), { code: 404 }); return { data: event }; },
      async insert({ calendarId, requestBody, sendUpdates }) {
        writes.push({ calendarId, requestBody, sendUpdates });
        if (failWrite) throw new Error('simulated timeout');
        const key = `${calendarId}/${requestBody.id}`;
        if (events.has(key)) throw Object.assign(new Error('duplicate'), { code: 409 });
        events.set(key, requestBody); return { data: requestBody };
      },
    },
  };
  let staffAuthorized = true;
  const service = compile('lib/booking/server.ts', {
    '@/lib/admin/auth': {getCurrentStaff: async () => staffAuthorized ? {id:'test-staff'} : null},
    '@/lib/intake/progress': progress,
    '@/lib/google-calendar': { getCalendarClient: () => google, getCalendarId: () => 'adhd' },
    '@/lib/pediatrics-calendar': { getPediatricsCalendarId: () => 'peds' },
    '@/lib/supabase': { getSupabaseAdmin: () => adapter(pg, intake) }, './schedule': schedule,
  });
  async function reset() { await pg.exec('truncate website_bookings, appointments, adhd_payment_requests;'); events.clear(); writes = []; busy = []; failWrite = false; missingCalendar = false; accessRole = 'writer'; }
  const body = (clinic, start = schedule.candidateSlots(clinic)[0]) => ({ requestId: randomUUID(), start, childName: 'Test Child', childId: '123456782', parentName: 'Test Parent', phone: '0501234567', consent: true, website: '', ...(clinic === 'adhd' ? { parentToken: intake.token } : {}) });
  const rejects = (promise, code) => assert.rejects(promise, error => error.code === code);
  try {
    await t.test('staff booking is authenticated, writes a ten-minute pediatric event and retries once', async () => {
      await reset(); const request=body('pediatrics');
      staffAuthorized=false; await rejects(service.book('pediatrics',request,'staff:test',true),'forbidden'); assert.equal(writes.length,0);
      staffAuthorized=true; await service.book('pediatrics',request,'staff:test',true); await service.book('pediatrics',request,'staff:test',true);
      assert.equal(writes.length,1); assert.equal(Date.parse(writes[0].requestBody.end.dateTime)-Date.parse(request.start),600000);
      assert.match(writes[0].requestBody.description,/דאשבורד/);
      await rejects(service.book('adhd',body('adhd'),'staff:test',true),'forbidden');
    });
    await t.test('patient ID is mandatory and stays in the private calendar description', async () => {
      await reset(); const request=body('pediatrics');
      for(const childId of [undefined,'','123','12345678x','000000000']) assert.equal(service.bookingSchema.safeParse({...request,childId}).success,false);
      assert.equal(service.bookingSchema.safeParse(request).success,true);
      const receipt=await service.book('pediatrics',request,'test-ip');
      assert.ok(writes[0].requestBody.description.includes(request.childId));
      assert.ok(!writes[0].requestBody.summary.includes(request.childId));
      assert.ok(!JSON.stringify(receipt).includes(request.childId));
      await rejects(service.book('pediatrics',{...request,childId:'234567890'},'test-ip'),'invalid_retry');
    });
    await t.test('writes pediatrics exclusively to pediatrics; no invitations', async () => {
      await reset(); const result = await service.book('pediatrics', body('pediatrics'), 'test-ip');
      assert.equal(result.confirmed, true); assert.equal(writes.length, 1); assert.equal(writes[0].calendarId, 'peds'); assert.equal(writes[0].sendUpdates, 'none');
      assert.equal(writes[0].requestBody.visibility, 'private'); assert.equal(writes[0].requestBody.attendees, undefined);
    });
    await t.test('ADHD uses ADHD calendar and persists the existing appointment schema', async () => {
      await reset(); const request = body('adhd'); await service.book('adhd', request, 'test-ip');
      assert.equal(writes[0].calendarId, 'adhd');
      const rows = (await pg.query('select * from appointments')).rows;
      assert.equal(rows.length, 1); assert.equal(rows[0].session_id, intake.id); assert.equal(rows[0].gcal_calendar_id, 'adhd');
      assert.equal(Date.parse(writes[0].requestBody.end.dateTime) - Date.parse(request.start), 3600000);
    });
    await t.test('public follow-ups need no intake and reserve only one quarter-hour', async () => {
      await reset();
      const slots = schedule.candidateSlots('adhd', new Date(), 'followup');
      const first = slots.find(s => schedule.localParts(new Date(s)).minutes === 960);
      const request = { ...body('adhd', first), visitType: 'followup' };
      delete request.parentToken;
      const result = await service.book('adhd', request, 'followup-one');
      assert.equal(result.durationMinutes, 15);
      assert.equal(writes[0].calendarId, 'adhd');
      assert.match(writes[0].requestBody.summary, /מעקב/);
      assert.equal(Date.parse(writes[0].requestBody.end.dateTime) - Date.parse(first), 15 * 60000);
      // Google busy and SQL holds both respect precise intervals.
      busy = [{ start: first, end: new Date(Date.parse(first) + 15 * 60000).toISOString() }];
      const available = await service.getSlots('adhd', 'followup');
      assert.ok(!available.includes(first));
      for (const minutes of [15,30,45]) assert.ok(available.includes(new Date(Date.parse(first) + minutes * 60000).toISOString()));
      assert.ok(!(await service.getSlots('adhd')).includes(first));
      const second = { ...request, requestId: randomUUID(), start: busy[0].end, phone: '0501234568' };
      await service.book('adhd', second, 'followup-two');
      await rejects(service.book('adhd', { ...request, requestId: randomUUID() }, 'followup-three'), 'slot_taken');
      await rejects(service.book('adhd', { ...request, visitType: 'assessment' }, 'followup-one'), 'invalid_retry');
      assert.equal((await service.book('adhd', request, 'followup-one')).durationMinutes, 15);
      assert.equal((await pg.query('select * from appointments')).rows.length, 0);
      await rejects(service.book('pediatrics', { ...body('pediatrics'), visitType: 'followup' }, 'bad-kind'), 'invalid_body');
    });
    await t.test('missing and incomplete intake cannot create an event', async () => {
      await reset(); await rejects(service.book('adhd', { ...body('adhd'), parentToken: randomUUID() }, 'test-ip'), 'invalid_intake');
      const previous = intake.forms; intake.forms = [previous[0]];
      await rejects(service.book('adhd', body('adhd'), 'test-ip'), 'intake_incomplete'); intake.forms = previous;
      const expiry = intake.parent_token_expires_at; intake.parent_token_expires_at = '2020-01-01T00:00:00Z';
      await rejects(service.book('adhd', body('adhd'), 'test-ip'), 'invalid_intake'); intake.parent_token_expires_at = expiry;
      assert.equal(writes.length, 0);
    });
    await t.test('two clinics cannot reserve the same doctor at the same time', async () => {
      await reset(); const start = schedule.candidateSlots('adhd')[0];
      // The published windows no longer overlap. Inject one shared synthetic
      // candidate to exercise the SQL concurrency guard, not hours validation.
      const overlappingService = compile('lib/booking/server.ts', {
        '@/lib/admin/auth': {getCurrentStaff: async () => staffAuthorized ? {id:'test-staff'} : null},
    '@/lib/intake/progress': progress,
        '@/lib/google-calendar': { getCalendarClient: () => google, getCalendarId: () => 'adhd' },
        '@/lib/pediatrics-calendar': { getPediatricsCalendarId: () => 'peds' },
        '@/lib/supabase': { getSupabaseAdmin: () => adapter(pg, intake) },
        './schedule': { ...schedule, candidateSlots: () => [start] },
      });
      const results = await Promise.allSettled([overlappingService.book('pediatrics', body('pediatrics', start), 'one'), overlappingService.book('adhd', body('adhd', start), 'two')]);
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
      assert.equal(results.find(result => result.status === 'rejected').reason.code, 'slot_taken'); assert.equal(writes.length, 1);
    });
    await t.test('concurrent retries of one request write only once', async () => {
      await reset(); const request = body('pediatrics');
      const results = await Promise.allSettled([service.book('pediatrics', request, 'test-ip'), service.book('pediatrics', request, 'test-ip')]);
      assert.ok(results.some(result => result.status === 'fulfilled')); assert.equal(writes.length, 1);
      const replay = await service.book('pediatrics', request, 'test-ip'); assert.equal(replay.confirmed, true); assert.equal(writes.length, 1);
      await rejects(service.book('pediatrics', { ...request, childName: 'Different Child' }, 'test-ip'), 'invalid_retry');
    });
    await t.test('Google conflicts and permissions never become available appointments', async () => {
      await reset(); const request = body('pediatrics'); busy = [{ start: request.start, end: new Date(Date.parse(request.start) + 3600000).toISOString() }];
      await rejects(service.book('pediatrics', request, 'test-ip'), 'slot_taken'); assert.equal(writes.length, 0);
      missingCalendar = true; await assert.rejects(service.getSlots('pediatrics'));
    });
    await t.test('read-only calendar access cannot enable booking', async () => {
      await reset(); accessRole = 'reader';
      await rejects(service.getSlots('pediatrics'), 'unavailable');
      await rejects(service.book('pediatrics', body('pediatrics'), 'test-ip'), 'unavailable'); assert.equal(writes.length, 0);
    });
    await t.test('an uncertain write keeps its reservation and can be retried safely', async () => {
      await reset(); const request = body('pediatrics'); failWrite = true;
      await rejects(service.book('pediatrics', request, 'test-ip'), 'processing');
      assert.equal((await pg.query('select status from website_bookings')).rows[0].status, 'pending');
      await rejects(service.book('pediatrics', body('pediatrics', request.start), 'other-ip'), 'slot_taken');
      await pg.exec("update website_bookings set attempt_expires_at=now()-interval '1 second';"); failWrite = false;
      const result = await service.book('pediatrics', request, 'test-ip'); assert.equal(result.confirmed, true); assert.equal(events.size, 1);
    });
    await t.test('availability exposes only timestamps and observes both calendars and reservations', async () => {
      await reset(); const request = body('pediatrics'); await service.book('pediatrics', request, 'test-ip');
      const slots = await service.getSlots('pediatrics'); assert.ok(!slots.includes(request.start));
      assert.ok(slots.every(slot => typeof slot === 'string' && Number.isFinite(Date.parse(slot))));
    });
    await t.test('cancelling a confirmed Google event releases the public slot', async () => {
      await reset(); const request = body('pediatrics'); await service.book('pediatrics', request, 'test-ip');
      events.clear(); const slots = await service.getSlots('pediatrics'); assert.ok(slots.includes(request.start));
      assert.equal((await pg.query('select status from website_bookings')).rows[0].status, 'released');
    });
    await t.test('personal cancellation requires a capability; preview does not delete; retries release exactly one slot', async () => {
      await reset(); const request = body('pediatrics'); const result = await service.book('pediatrics', request, 'test-ip');
      assert.match(result.cancellationToken, /^[a-f0-9]{64}$/);
      await rejects(service.cancelPediatrics(request.requestId, '0'.repeat(64)), 'invalid_link');
      assert.equal(events.size, 1);
      const preview = await service.cancelPediatrics(request.requestId, result.cancellationToken, true);
      assert.equal(preview.cancelled, false); assert.equal(events.size, 1);
      failWrite = true;
      await rejects(service.cancelPediatrics(request.requestId, result.cancellationToken), 'processing');
      assert.equal((await pg.query('select status from website_bookings')).rows[0].status, 'confirmed');
      failWrite = false;
      assert.equal((await service.cancelPediatrics(request.requestId, result.cancellationToken)).cancelled, true);
      assert.equal(events.size, 0);
      assert.equal((await service.cancelPediatrics(request.requestId, result.cancellationToken)).cancelled, true);
      assert.ok((await service.getSlots('pediatrics')).includes(request.start));
    });
    await t.test('cancellation cannot touch another clinic or an unrelated Google event', async () => {
      await reset(); const request = body('adhd'); const result = await service.book('adhd', request, 'test-ip');
  // ADHD bookings now carry their own cancellation token; it must not open the pediatrics cancellation path, and vice versa.
      assert.match(result.cancellationToken, /^[a-f0-9]{64}$/);
      assert.notEqual(result.cancellationToken, service.cancellationToken(request.requestId, 'pediatrics'));
      await rejects(service.cancelPediatrics(request.requestId, service.cancellationToken(request.requestId, 'adhd')), 'invalid_link');
      await rejects(service.cancelBooking('adhd', request.requestId, service.cancellationToken(request.requestId, 'pediatrics')), 'invalid_link');
      const cancelled = await service.cancelBooking('adhd', request.requestId, result.cancellationToken);
      assert.equal(cancelled.cancelled, true); assert.equal(events.size, 0);
      await reset(); const peds = body('pediatrics'); const receipt = await service.book('pediatrics', peds, 'test-ip');
      [...events.values()][0].extendedProperties.private.websiteBooking = randomUUID();
      await rejects(service.cancelPediatrics(peds.requestId, receipt.cancellationToken), 'unavailable');
      assert.equal(events.size, 1);
    });
    await t.test('cancel preview never writes; confirm needs the shown start; ADHD payment link restored with renewed expiry', async () => {
      await reset(); const request = body('adhd'); const result = await service.book('adhd', request, 'test-ip');
      const start = (await pg.query('select starts_at from website_bookings')).rows[0].starts_at.toISOString();
      const pay = [randomUUID(), randomUUID(), randomUUID()];
      const soon = new Date(Date.now() + 3600e3).toISOString(), far = new Date(Date.now() + 60 * 864e5).toISOString();
      await pg.query("insert into adhd_payment_requests(id,status,booking_id,booked_at,booking_token_expires_at) values($1,'booked',$4,now(),$5),($2,'booked',$4,now(),null),($3,'booked',$4,now(),$6)", [...pay, request.requestId, soon, far]);
      // Preview with the Google event missing: no release, no restore.
      const saved = new Map(events); events.clear();
      const p = await service.cancelBooking('adhd', request.requestId, result.cancellationToken, true);
      assert.equal(p.cancelled, false); assert.equal(Date.parse(p.start), Date.parse(start));
      assert.equal((await pg.query('select status from website_bookings')).rows[0].status, 'confirmed');
      assert.equal((await pg.query("select count(*)::int n from adhd_payment_requests where status='booked'")).rows[0].n, 3);
      for (const [k, v] of saved) events.set(k, v);
      await rejects(service.cancelBooking('adhd', request.requestId, result.cancellationToken, false, new Date(Date.parse(start) + 60e3).toISOString()), 'changed');
      assert.equal(events.size, 1);
      assert.equal((await service.cancelBooking('adhd', request.requestId, result.cancellationToken, false, start)).cancelled, true);
      const rows = Object.fromEntries((await pg.query('select id,status,booking_id,booking_token_expires_at e from adhd_payment_requests')).rows.map(r => [r.id, r]));
      for (const id of pay) { assert.equal(rows[id].status, 'approved'); assert.equal(rows[id].booking_id, null); }
      assert.ok(rows[pay[0]].e.getTime() > Date.now() + 13 * 864e5, 'short expiry renewed to 14 days');
      assert.equal(rows[pay[1]].e, null, 'legacy null expiry stays null');
      assert.equal(rows[pay[2]].e.toISOString(), far, 'longer expiry is never shortened');
      const again = await service.cancelBooking('adhd', request.requestId, result.cancellationToken, true);
      assert.equal(again.already, true);
      // A restore that failed earlier: preview offers the time again, the confirm only repeats the restore.
      await pg.query("update adhd_payment_requests set status='booked', booking_id=$1 where id=$2", [request.requestId, pay[1]]);
      const stuck = await service.cancelBooking('adhd', request.requestId, result.cancellationToken, true);
      assert.equal(stuck.cancelled, false);
      assert.equal((await pg.query("select status from adhd_payment_requests where id=$1", [pay[1]])).rows[0].status, 'booked');
      assert.equal((await service.cancelBooking('adhd', request.requestId, result.cancellationToken, false, start)).already, true);
      assert.equal((await pg.query("select status from adhd_payment_requests where id=$1", [pay[1]])).rows[0].status, 'approved');
    });
    await t.test('a live event moved in Google: preview shows the live time, a confirm of the old time is refused', async () => {
      await reset(); const request = body('pediatrics'); const result = await service.book('pediatrics', request, 'test-ip');
      const ev = [...events.values()][0]; const booked = ev.start.dateTime;
      const moved = new Date(Date.parse(booked) + 864e5).toISOString();
      ev.start = { ...ev.start, dateTime: moved }; ev.end = { ...ev.end, dateTime: new Date(Date.parse(moved) + 3600e3).toISOString() };
      const p = await service.cancelPediatrics(request.requestId, result.cancellationToken, true);
      assert.equal(Date.parse(p.start), Date.parse(moved));
      await rejects(service.cancelBooking('pediatrics', request.requestId, result.cancellationToken, false, booked), 'changed');
      assert.equal(events.size, 1);
      assert.equal((await service.cancelBooking('pediatrics', request.requestId, result.cancellationToken, false, p.start)).cancelled, true);
      assert.equal(events.size, 0);
    });
    // A staff override closing a day removes its slots; a custom window narrows them; existing bookings are untouched.
    await t.test('day overrides narrow or close the offered slots', async () => {
      const before = await service.getSlots('pediatrics');
      const day = before[0].slice(0, 10);
      const local = compile('lib/booking/schedule.ts').localParts(new Date(before[0])).date;
      await pg.query("insert into clinic_day_overrides(clinic,day,closed) values('pediatrics',$1,true)", [local]);
      const closed = await service.getSlots('pediatrics');
      assert.ok(closed.length > 0 && closed.every(s => compile('lib/booking/schedule.ts').localParts(new Date(s)).date !== local));
      await pg.query("update clinic_day_overrides set closed=false, open_min=600, close_min=620 where day=$1", [local]);
      const narrowed = (await service.getSlots('pediatrics')).filter(s => compile('lib/booking/schedule.ts').localParts(new Date(s)).date === local);
      assert.ok(narrowed.length <= 2 && narrowed.length < before.filter(s => s.slice(0,10) === day).length);
      await pg.query('delete from clinic_day_overrides');
      await reset();
    });
    await t.test('reminders observe consent, 30-minute window, cancellation and once-only delivery', async () => {
      await reset();
      await pg.exec("create table clinic_notifications(id text primary key,state text default 'pending',provider_id text,updated_at timestamptz default now());");
      const sent = [];
      // Reminders go out from the clinic number when it is verified (clinic → doctor → institute chain).
      const clinicWa = { clinicWhatsAppIdentity: async () => 'verified', doctorWhatsAppIdentity: async () => 'verified', sendClinicWhatsAppText: async message => { sent.push(message); return {ok:true,id:'mock'}; }, sendDoctorWhatsAppText: async () => { throw new Error('doctor number must not be used while the clinic number is verified'); }, preferredClinicSender: async () => ({ sender: 'clinic', fallbackReason: null }) };
      const notifications = compile('lib/moxo/notification.ts', { '@/lib/supabase': { getSupabaseAdmin: () => adapter(pg, intake) }, '@/lib/whatsapp-clinic': clinicWa, '@/lib/whatsapp-ultramsg': { sendWhatsAppText: async () => { throw new Error('shared sender must not be used'); } } });
      const reminders = compile('lib/booking/reminders.ts', { '@/lib/supabase': {getSupabaseAdmin: () => adapter(pg,intake)}, '@/lib/google-calendar': {getCalendarClient:()=>google}, '@/lib/moxo/notification':notifications, '@/lib/whatsapp-clinic': clinicWa, './server':service,'./schedule':schedule });
      process.env.BOOKING_REMINDERS_ENABLED='true';process.env.ULTRAMSG_INSTANCE_ID='test';process.env.ULTRAMSG_TOKEN='test';
      const request={...body('pediatrics'),reminderConsent:true,language:'ar'};
      const receipt=await service.book('pediatrics',request,'test-ip');
      const due=new Date(Date.parse(request.start)-30*60000);
      await reminders.sendDueReminders(new Date(due.getTime()-60000));assert.equal(sent.length,0);
      await Promise.all([reminders.sendDueReminders(due),reminders.sendDueReminders(due)]);assert.equal(sent.length,1);assert.match(sent[0].body,/تذكير/);assert.match(sent[0].body,/book\/cancel/);
      await reminders.sendDueReminders(due);assert.equal(sent.length,1);
      await reset(); await pg.exec('delete from clinic_notifications');
      const noConsent=body('pediatrics');await service.book('pediatrics',noConsent,'test-ip');
      await reminders.sendDueReminders(new Date(Date.parse(noConsent.start)-30*60000));assert.equal(sent.length,1);
      await reset();const cancel={...body('pediatrics'),reminderConsent:true};const c=await service.book('pediatrics',cancel,'test-ip');await service.cancelPediatrics(cancel.requestId,c.cancellationToken);
      await reminders.sendDueReminders(new Date(Date.parse(cancel.start)-30*60000));assert.equal(sent.length,1);
    });
    await t.test('booking limits are enforced in the database', async () => {
      await reset(); const starts = schedule.candidateSlots('pediatrics');
      for (let i = 0; i < 3; i++) await service.book('pediatrics', body('pediatrics', starts[i]), 'test-ip');
      await rejects(service.book('pediatrics', body('pediatrics', starts[3]), 'test-ip'), 'rate_limited'); assert.equal(writes.length, 3);
    });
    await t.test('anonymous roles cannot read or reserve bookings', async () => {
      const permissions = (await pg.query("select has_table_privilege('anon','public.website_bookings','SELECT') as readable, has_function_privilege('anon','public.reserve_website_booking(uuid,text,timestamptz,timestamptz,text,text,text,uuid,text,text,uuid)','EXECUTE') as executable")).rows[0];
      assert.equal(permissions.readable, false); assert.equal(permissions.executable, false);
    });
    await t.test('assessment availability is gated before showing slots', async () => {
      await reset();
      const { NextRequest } = require('next/server');
      const route = compile('app/api/booking/[clinic]/route.ts', { '@/lib/booking/server': service, '@/lib/booking/schedule': schedule });
      const blocked = await route.GET(new NextRequest('https://app.magickidsinstitute.com/api/booking/adhd'), { params: { clinic: 'adhd' } });
      assert.equal(blocked.status, 403);
      assert.equal((await blocked.json()).slots, undefined);
      const availability = compile('app/api/booking/adhd/availability/route.ts', { '@/lib/booking/server': service });
      const request = token => new NextRequest('https://app.magickidsinstitute.com/api/booking/adhd/availability', { method: 'POST', headers: { origin: 'https://app.magickidsinstitute.com', 'content-type': 'application/json' }, body: JSON.stringify({ parentToken: token }) });
      assert.equal((await availability.POST(request(''))).status, 403);
      const previous = intake.forms; intake.forms = [previous[0]];
      const incomplete = await availability.POST(request(intake.token));
      assert.equal(incomplete.status, 409); assert.equal((await incomplete.json()).slots, undefined);
      intake.forms = previous;
      const ready = await availability.POST(request(intake.token));
      assert.equal(ready.status, 200);
      const payload = await ready.json(); assert.ok(payload.slots.length); assert.equal(payload.childName, undefined);
      assert.equal(writes.length, 0);
    });
    await t.test('public APIs reject wrong clinic, cross-origin POST and disabled configuration', async () => {
      const route = compile('app/api/booking/[clinic]/route.ts', { '@/lib/booking/server': service, '@/lib/booking/schedule': schedule });
      const { NextRequest } = require('next/server');
      const invalid = await route.GET(new NextRequest('https://app.magickidsinstitute.com/api/booking/other'), { params: { clinic: 'other' } });
      assert.equal(invalid.status, 404);
      const cross = await route.POST(new NextRequest('https://app.magickidsinstitute.com/api/booking/pediatrics', { method: 'POST', headers: { origin: 'https://other.example' } }), { params: { clinic: 'pediatrics' } });
      assert.equal(cross.status, 403);
      process.env.PUBLIC_BOOKING_ENABLED = 'false';
      const disabled = await route.GET(new NextRequest('https://app.magickidsinstitute.com/api/booking/pediatrics'), { params: { clinic: 'pediatrics' } });
      assert.equal(disabled.status, 503); assert.deepEqual(await disabled.json(), { error: 'unavailable' });
      assert.match(disabled.headers.get('cache-control'), /no-store/);
    });
  } finally { process.env = envBefore; await pg.close(); }
});

test('follow-up quarter-hour slots share the Wednesday ADHD hour window', () => {
  const epoch = new Date(0); // treat every fixture date as "future" regardless of when this test runs
  // Valid quarter inside the 16:00-20:00 window, on a Wednesday.
  assert.equal(schedule.isFollowupSlot('2026-10-21T13:15:00.000Z', epoch), true); // 2026-10-21 is a Wednesday, 16:15 IDT
  assert.equal(schedule.isFollowupSlot('2026-10-21T13:00:00.000Z', epoch), true); // 16:00 IDT, top of hour
  assert.equal(schedule.isFollowupSlot('2026-10-21T16:45:00.000Z', epoch), true); // 19:45 IDT, last quarter before close
  // Rejects: not a quarter boundary, outside the clinic hours, or not Wednesday.
  assert.equal(schedule.isFollowupSlot('2026-10-21T13:05:00.000Z', epoch), false); // not on a 15-minute boundary
  assert.equal(schedule.isFollowupSlot('2026-10-21T17:00:00.000Z', epoch), false); // 20:00 IDT, after close
  assert.equal(schedule.isFollowupSlot('2026-10-22T13:00:00.000Z', epoch), false); // Thursday
  assert.equal(schedule.isFollowupSlot('2026-10-21T13:15:00.000Z', new Date('2026-10-21T13:15:00.000Z')), false); // not strictly in the future
  assert.deepEqual(schedule.FOLLOWUP_QUARTERS, [0, 15, 30, 45]);
});

test('October 12 one-day pediatrics window applies to booking and dashboard', () => {
  const now = new Date('2026-10-10T12:00:00Z');
  assert.deepEqual(schedule.clinicHours('pediatrics', '2026-10-12'), [600, 900]);
  assert.deepEqual(schedule.clinicHours('pediatrics', '2026-10-19'), [600, 930]);
  assert.equal(schedule.clinicHours('adhd', '2026-10-12'), null);
  const slots = schedule.candidateSlots('pediatrics', now).map(iso => schedule.localParts(new Date(iso)));
  const changed = slots.filter(s => s.date === '2026-10-12');
  assert.equal(changed.length, 30);
  assert.deepEqual(changed.map(s => s.minutes), Array.from({length:30}, (_,i)=>600+i*10));
  assert.equal(slots.filter(s=>s.date==='2026-10-19').length, 33);
});

