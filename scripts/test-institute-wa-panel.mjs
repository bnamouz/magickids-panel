// Staff replies from /admin/whatsapp-inbox (lib/institute-wa/panel-reply.ts) against the real migrations (PGlite).
// No network: the sender is injected and never reaches UltraMsg.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
const require = createRequire(import.meta.url), root = path.resolve(import.meta.dirname, '..');
function compile(relative, overrides = {}) {
  const filename = path.join(root, relative), source = fs.readFileSync(filename, 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', js)(name => {
    if (name in overrides) return overrides[name];
    if (name.startsWith('@/') || name.startsWith('./')) {
      const base = name.startsWith('@/') ? name.slice(2) : path.relative(root, path.resolve(path.dirname(filename), name));
      return compile(fs.existsSync(path.join(root, base + '.ts')) ? base + '.ts' : base + '/index.ts', overrides);
    }
    return require(name);
  }, module, module.exports);
  return module.exports;
}
const g = compile('lib/institute-wa/guards.ts');
const p = compile('lib/institute-wa/panel-reply.ts');
const pdf = compile('lib/institute-wa/photo-pdf.ts');
const { processEvent } = compile('lib/institute-wa/process.ts');

const FAMILY = '972501234567', NOW = new Date('2026-11-17T10:00:00Z');
const STAFF = { id: '11111111-1111-4111-8111-111111111111', full_name: 'נוואל' };
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let seq = 0;
const input = (o = {}) => p.replySchema.parse({ chat_phone: FAMILY, action: 'reply', text: 'שלום, כאן נוואל מהמכון.', client_id: uuid(++seq), ...o });
const cfg = (over = {}) => ({ ...g.readConfig({}), mode: 'on', ...over });

// Minimal supabase-js query builder over PGlite, so the REAL adapters (lib/institute-wa/panel-store.ts and
// lib/institute-wa/store.ts) run against the real migrations. Timestamps come back as full-precision ISO strings like
// PostgREST. Covers only the calls those adapters make.
function fakeSupabase(pg) {
  const TS = { 1184: (v) => v.replace(' ', 'T').replace(/\+00(:00)?$/, 'Z') };
  const run = async (sql, params) => (await pg.query(sql, params, { parsers: TS })).rows;
  const col = (c) => c.replace(/^(\w+)->>(\w+)$/, "$1->>'$2'");
  const builder = (table) => {
    const st = { op: 'select', cols: '*', where: [], params: [], order: '', limit: '', single: null, head: false, ret: null, values: null, conflict: null };
    const p = (v) => { st.params.push(v && typeof v === 'object' && !Array.isArray(v) ? JSON.stringify(v) : v); return `$${st.params.length}`; };
    const cond = (c, op, v) => op === 'is' ? `${col(c)} is null` : `${col(c)} ${{ eq: '=', neq: '<>', lt: '<', gte: '>=' }[op]} ${p(v)}`;
    const b = {
      select(cols = '*', opts = {}) { if (st.op === 'select') { st.cols = cols; st.head = !!opts.head; } else st.ret = cols; return b; },
      insert(v) { st.op = 'insert'; st.values = v; return b; },
      upsert(v, o) { st.op = 'insert'; st.values = v; st.conflict = o.onConflict; return b; },
      update(v) { st.op = 'update'; st.values = v; return b; },
      eq(c, v) { st.where.push(cond(c, 'eq', v)); return b; },
      neq(c, v) { st.where.push(cond(c, 'neq', v)); return b; },
      lt(c, v) { st.where.push(cond(c, 'lt', v)); return b; },
      gte(c, v) { st.where.push(cond(c, 'gte', v)); return b; },
      is(c) { st.where.push(cond(c, 'is')); return b; },
      in(c, v) { st.where.push(`${col(c)} = any(${p(v)})`); return b; },
      or(str) { st.where.push('(' + str.split(',').map((part) => { const [c, op, ...rest] = part.split('.'); return op === 'is' ? cond(c, 'is') : cond(c, op, rest.join('.')); }).join(' or ') + ')'); return b; },
      order(c, o = {}) { st.order = ` order by ${col(c)} ${o.ascending === false ? 'desc' : 'asc'}`; return b; },
      limit(n) { st.limit = ` limit ${Number(n)}`; return b; },
      maybeSingle() { st.single = 'maybe'; return b; },
      single() { st.single = 'one'; return b; },
      then(res, rej) { return exec().then(res, rej); },
    };
    const where = () => st.where.length ? ` where ${st.where.join(' and ')}` : '';
    async function exec() {
      try {
        let rows;
        if (st.op === 'select' && st.head) return { data: null, count: (await run(`select count(*)::int n from ${table}${where()}`, st.params))[0].n, error: null };
        if (st.op === 'select') rows = await run(`select ${st.cols} from ${table}${where()}${st.order}${st.limit}`, st.params);
        else if (st.op === 'insert') {
          const keys = Object.keys(st.values), vals = keys.map((k) => p(st.values[k]));
          const up = st.conflict ? ` on conflict (${st.conflict}) do update set ${keys.map((k) => `${k}=excluded.${k}`).join(',')}` : '';
          rows = await run(`insert into ${table}(${keys.join(',')}) values(${vals.join(',')})${up}${st.ret ? ` returning ${st.ret}` : ''}`, st.params);
        } else {
          const sets = Object.keys(st.values).map((k) => `${k}=${p(st.values[k])}`).join(',');
          rows = await run(`update ${table} set ${sets}${where()}${st.ret ? ` returning ${st.ret}` : ''}`, st.params);
        }
        if (st.single === 'one') return rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { code: 'PGRST116' } };
        if (st.single === 'maybe') return { data: rows[0] ?? null, error: null };
        return { data: st.op === 'select' || st.ret ? rows : null, error: null };
      } catch (e) { return { data: null, error: { code: e.code, message: e.message } }; }
    }
    return b;
  };
  return {
    from: builder,
    async rpc(name, args) {
      const keys = Object.keys(args), ps = keys.map((k) => (args[k] && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k]));
      try { return { data: (await run(`select ${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(',')}) r`, ps))[0].r, error: null }; }
      catch (e) { return { data: null, error: { code: e.code } }; }
    },
  };
}
const { panelStore } = compile('lib/institute-wa/panel-store.ts');
const { supabaseStore } = compile('lib/institute-wa/store.ts');

async function setup() {
  const pg = new PGlite();
  await pg.exec("set timezone to 'UTC'; create role anon; create role authenticated; create role service_role;");
  await pg.exec(fs.readFileSync(path.join(root, 'supabase/migrations/20261120120000_institute_whatsapp_bot.sql'), 'utf8'));
  await pg.exec(fs.readFileSync(path.join(root, 'supabase/migrations/20261126090000_institute_wa_burst_guard.sql'), 'utf8'));
  await pg.exec(`create table audit_log (id uuid primary key default gen_random_uuid(), actor_id uuid, actor_type text, action text, entity_type text, entity_id uuid, metadata jsonb, created_at timestamptz default clock_timestamp());`);
  const q = async (sql, params = []) => (await pg.query(sql, params)).rows;
  const db = fakeSupabase(pg);
  const fails = new Set();
  const real = panelStore(db);
  const hooks = {};
  const panel = {
    ...real,
    async chat(c) { const r = await real.chat(c); if (hooks.afterChat) { const h = hooks.afterChat; hooks.afterChat = null; await h(); } return r; },
    async insert(row) { if (fails.has('insert')) throw new Error('insert_failed'); return real.insert(row); },
    async audit(row) { return fails.has('audit') ? false : real.audit(row); },
    async takePause(...a) { if (fails.has('pause')) throw new Error('pause_failed'); return real.takePause(...a); },
  };
  const store = supabaseStore(db);
  await q("insert into institute_wa_chats(chat_phone,chat_id,name,needs_staff,staff_flagged_at) values($1,$2,'הורה',true,now())", [FAMILY, `${FAMILY}@c.us`]);
  const sent = [];
  let behaviour = 'ok';
  const send = async (m) => {
    sent.push(m);
    if (hooks.duringSend) { const h = hooks.duringSend; hooks.duringSend = null; await h(); }
    if (behaviour === 'timeout') return { ok: false, error: 'send_uncertain' };
    if (behaviour === 'fail') return { ok: false, error: 'provider_rejected' };
    return { ok: true, id: String(5000 + sent.length) };
  };
  const deps = (over = {}) => ({ store: panel, send, config: cfg(), now: () => new Date(), ...over });
  const modelCalls = [];
  const wdeps = { store, send: async (m) => { sent.push({ ...m, bot: true }); return { ok: true, id: 'b' }; }, model: async (m) => { modelCalls.push(m); return { reply: 'תשובת בוט', link_keys: [], needs_staff: false, reason: '' }; }, config: cfg(), now: () => new Date() };
  const chat = async () => (await q('select * from institute_wa_chats where chat_phone=$1', [FAMILY]))[0];
  return { q, panel, store, sent, deps, wdeps, modelCalls, chat, fails, hooks, setSend: (b) => { behaviour = b; } };
}
const hoursFromNow = (d, h) => Math.abs(new Date(d).getTime() - Date.now() - h * 3600_000) < 60_000;
const echo = (o = {}) => g.parseEvent({ event_type: 'message_create', instanceId: '173060', referenceId: o.referenceId, data: { id: o.id ?? `true_${FAMILY}@c.us_${++seq}`, from: '972544020043@c.us', to: `${FAMILY}@c.us`, author: '', type: 'chat', body: o.body ?? '', fromMe: true } });

test('validation: text length, control characters, marker, client_id, strict keys', () => {
  const ok = (o) => p.replySchema.safeParse({ chat_phone: FAMILY, action: 'reply', text: 'שלום', client_id: uuid(1), ...o }).success;
  assert.equal(ok({}), true);
  assert.equal(ok({ text: '  שורה\r\nשנייה  ' }), true);
  assert.equal(p.replySchema.parse({ chat_phone: FAMILY, action: 'reply', text: '  a\r\nb ', client_id: uuid(1) }).text, 'a\nb');
  assert.equal(ok({ text: '   ' }), false);
  assert.equal(ok({ text: 'x'.repeat(1500) }), true);
  assert.equal(ok({ text: 'x'.repeat(1501) }), false);
  assert.equal(ok({ text: 'a\tb' }), false);
  assert.equal(ok({ text: 'a\u0000b' }), false);
  assert.equal(ok({ text: 'שלום' + g.BOT_MARKER }), false);
  assert.equal(ok({ client_id: 'abc' }), false);
  assert.equal(ok({ chat_phone: '+972501234567' }), false);
  assert.equal(ok({ to: '972509955137' }), false);
  assert.equal(ok({ mark_handled: 'yes' }), false);
  assert.equal(p.panelReplyEnabled({}), false);
  assert.equal(p.panelReplyEnabled({ INSTITUTE_WA_PANEL_REPLY_ENABLED: '1' }), false);
  assert.equal(p.panelReplyEnabled({ INSTITUTE_WA_PANEL_REPLY_ENABLED: '1', MAGIC_KIDS_ULTRAMSG_INSTANCE_ID: 'instance173060', MAGIC_KIDS_ULTRAMSG_TOKEN: 't' }), true);
});

test('sent: row, takeover 12h, last_outbound_at, handled, audit without body or full phone', async () => {
  const t = await setup();
  const i = input({ mark_handled: true });
  const r = await p.sendPanelReply(i, STAFF, t.deps());
  assert.equal(r.http, 200);
  assert.deepEqual({ ...r.body, message_id: undefined }, { ok: true, state: 'sent', message_id: undefined, handled: true });
  assert.deepEqual(t.sent, [{ toPhone: `+${FAMILY}`, body: i.text, referenceId: p.panelReference(i.client_id) }]);
  assert.match(t.sent[0].referenceId, /^mkpanel-[0-9a-f]{32}$/);
  const [m] = await t.q('select id,direction,status,send_id,body,reference_id,meta from institute_wa_messages');
  assert.equal(m.id, r.body.message_id);
  assert.deepEqual([m.direction, m.status, m.send_id, m.body], ['staff', 'sent', '5001', i.text]);
  assert.deepEqual(m.meta, { via: 'panel', staff_id: STAFF.id, staff_name: 'נוואל', client_id: i.client_id, mark_handled: true });
  const c = await t.chat();
  assert.ok(hoursFromNow(c.paused_until, 12));
  assert.equal(c.paused_reason, 'staff_takeover');
  assert.ok(c.last_outbound_at && Date.now() - c.last_outbound_at.getTime() < 60_000);
  assert.deepEqual([c.needs_staff, c.handled_by], [false, STAFF.id]);
  const audits = await t.q('select actor_id,actor_type,action,entity_type,entity_id,metadata from audit_log order by created_at');
  assert.deepEqual(audits.map(a => a.metadata.state), ['sending', 'sent']);
  for (const a of audits) {
    assert.deepEqual([a.actor_id, a.actor_type, a.action, a.entity_type, a.entity_id], [STAFF.id, 'user', 'institute_wa_staff_reply', 'institute_wa_message', m.id]);
    assert.equal(a.metadata.to_suffix, '4567'); assert.equal(a.metadata.length, i.text.length); assert.equal(a.metadata.client_id, i.client_id);
    assert.doesNotMatch(JSON.stringify(a.metadata), new RegExp(`${FAMILY}|נוואל מהמכון`));
  }
});

test('a longer manual pause is never shortened; mark_handled false leaves the flag', async () => {
  const t = await setup();
  await t.q("update institute_wa_chats set paused_until=now()+interval '7 days', paused_reason='manual' where chat_phone=$1", [FAMILY]);
  const before = (await t.chat()).paused_until.getTime();
  const r = await p.sendPanelReply(input(), STAFF, t.deps());
  assert.equal(r.body.state, 'sent'); assert.equal(r.body.handled, false);
  const c = await t.chat();
  assert.deepEqual([c.paused_until.getTime(), c.paused_reason, c.needs_staff], [before, 'manual', true]);
});

test('pause: always acquired on the live row; a snapshot is never trusted', async () => {
  const t = await setup();
  // Longer manual pause appears between the read and the takeover write: it is kept.
  t.hooks.afterChat = () => t.q("update institute_wa_chats set paused_until=now()+interval '7 days', paused_reason='manual' where chat_phone=$1", [FAMILY]);
  assert.equal((await p.sendPanelReply(input(), STAFF, t.deps())).body.state, 'sent');
  let c = await t.chat();
  assert.equal(c.paused_reason, 'manual'); assert.ok(hoursFromNow(c.paused_until, 24 * 7));
  // Snapshot shows the long pause, then staff resume the bot before the send: the pause is re-acquired before sending.
  let pausedAtSend = null;
  t.hooks.afterChat = () => t.q("update institute_wa_chats set paused_until=null, paused_reason=null where chat_phone=$1", [FAMILY]);
  t.hooks.duringSend = async () => { pausedAtSend = (await t.chat()).paused_reason; };
  assert.equal((await p.sendPanelReply(input(), STAFF, t.deps())).body.state, 'sent');
  assert.equal(pausedAtSend, 'staff_takeover');
  c = await t.chat();
  assert.equal(c.paused_reason, 'staff_takeover'); assert.ok(hoursFromNow(c.paused_until, 12));
  // A shorter pause is extended to ours.
  await t.q("update institute_wa_chats set paused_until=now()+interval '1 hour', paused_reason='manual' where chat_phone=$1", [FAMILY]);
  assert.equal((await p.sendPanelReply(input(), STAFF, t.deps())).body.state, 'sent');
  c = await t.chat();
  assert.equal(c.paused_reason, 'staff_takeover'); assert.ok(hoursFromNow(c.paused_until, 12));
  // The live row keeps losing the race (pause shorter than ours each time): 503 before any send.
  const before = t.sent.length;
  const racing = { ...t.panel, takePause: async () => false, chat: async (x) => ({ ...(await t.panel.chat(x)), paused_until: null }) };
  assert.deepEqual(await p.sendPanelReply(input(), STAFF, t.deps({ store: racing })), { http: 503, body: { error: 'unavailable' } });
  assert.equal(t.sent.length, before);
});

test('a failed send keeps the takeover pause (no automatic restore), also next to a concurrent successful reply', async () => {
  const t = await setup();
  await t.q("update institute_wa_chats set paused_until=null, paused_reason=null where chat_phone=$1", [FAMILY]);
  t.setSend('fail');
  assert.equal((await p.sendPanelReply(input(), STAFF, t.deps())).http, 502);
  let c = await t.chat();
  assert.equal(c.paused_reason, 'staff_takeover'); assert.ok(hoursFromNow(c.paused_until, 12));
  assert.equal(c.last_outbound_at, null);
  t.setSend('ok');
  let release; const gate = new Promise((r) => { release = r; });
  const failing = async (m) => { t.sent.push(m); await gate; return { ok: false, error: 'provider_rejected' }; };
  const A = p.sendPanelReply(input(), STAFF, t.deps({ send: failing }));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await p.sendPanelReply(input(), STAFF, t.deps())).body.state, 'sent');
  release();
  assert.equal((await A).http, 502);
  c = await t.chat();
  assert.equal(c.paused_reason, 'staff_takeover'); assert.ok(hoursFromNow(c.paused_until, 12));
});

test('unknown or non-repliable chats: 404 and nothing sent', async () => {
  const t = await setup();
  assert.deepEqual(await p.sendPanelReply(input({ chat_phone: '972509999999' }), STAFF, t.deps()), { http: 404, body: { error: 'not_found' } });
  for (const [phone, id] of [['972509955137', '972509955137@c.us'], ['972543496656', '972543496656@c.us'], ['163969486553100', '163969486553100@lid'], ['120363000000', '120363000000@g.us'], ['972544020043', '972544020043@c.us'], ['972521111111', '972521111111@c.us'], ['972502222222', '972503333333@c.us']]) {
    await t.q('insert into institute_wa_chats(chat_phone,chat_id) values($1,$2)', [phone, id]);
    const r = await p.sendPanelReply(input({ chat_phone: phone }), STAFF, t.deps({ config: cfg({ ignore: ['972521111111'] }) }));
    assert.equal(r.http, 404, phone);
  }
  assert.equal(t.sent.length, 0);
  assert.equal((await t.q('select count(*)::int n from institute_wa_messages'))[0].n, 0);
});

test('idempotency: the same client_id never sends twice (sequential and concurrent)', async () => {
  const t = await setup();
  const i = input();
  const a = await p.sendPanelReply(i, STAFF, t.deps());
  const b = await p.sendPanelReply(i, STAFF, t.deps());
  assert.deepEqual(b, { http: 200, body: { ok: true, state: 'duplicate', message_id: a.body.message_id, prior_state: 'sent' } });
  const j = input();
  const both = await Promise.all([p.sendPanelReply(j, STAFF, t.deps()), p.sendPanelReply(j, STAFF, t.deps())]);
  assert.deepEqual(both.map(x => x.body.state).sort(), ['duplicate', 'sent']);
  assert.equal(t.sent.length, 2);
  assert.equal((await t.q("select count(*)::int n from institute_wa_messages where direction='staff'"))[0].n, 2);
});

test('timeout → uncertain: paused, not handled, no retry', async () => {
  const t = await setup();
  t.setSend('timeout');
  const r = await p.sendPanelReply(input({ mark_handled: true }), STAFF, t.deps());
  assert.deepEqual({ ...r.body, message_id: 0 }, { ok: true, state: 'uncertain', message_id: 0, handled: false });
  assert.equal(t.sent.length, 1);
  const [m] = await t.q('select status, meta from institute_wa_messages');
  assert.equal(m.status, 'uncertain'); assert.equal(m.meta.error, 'send_uncertain');
  const c = await t.chat();
  assert.equal(c.paused_reason, 'staff_takeover'); assert.equal(c.needs_staff, true); assert.equal(c.handled_at, null);
});

test('failure → 502: row failed, bot stays paused, not handled; a sender exception counts as uncertain', async () => {
  const t = await setup();
  t.setSend('fail');
  const r = await p.sendPanelReply(input({ mark_handled: true }), STAFF, t.deps());
  assert.equal(r.http, 502); assert.equal(r.body.error, 'send_failed');
  const [m] = await t.q('select id,status,meta from institute_wa_messages');
  assert.deepEqual([m.id, m.status, m.meta.error, m.meta.provider_called], [r.body.message_id, 'failed', 'provider_rejected', true]);
  const c = await t.chat();
  assert.deepEqual([c.paused_reason, c.needs_staff, c.handled_at, c.last_outbound_at], ['staff_takeover', true, null, null]);
  assert.equal((await t.q("select metadata->>'state' s from audit_log order by created_at desc limit 1"))[0].s, 'failed');
  const x = await p.sendPanelReply(input(), STAFF, t.deps({ send: async () => { throw new Error('boom'); } }));
  assert.equal(x.body.state, 'uncertain');
});

test('mark_handled is skipped when a family message or new flag arrived during the send', async () => {
  const t = await setup();
  t.hooks.duringSend = async () => {
    const fam = g.parseEvent({ event_type: 'message_received', instanceId: '173060', data: { id: 'false_fam_during', from: `${FAMILY}@c.us`, to: '972544020043@c.us', type: 'chat', body: 'עוד שאלה', fromMe: false } });
    assert.deepEqual(await processEvent(fam, t.wdeps), { action: 'skipped', reason: 'paused' });
  };
  const r = await p.sendPanelReply(input({ mark_handled: true }), STAFF, t.deps());
  assert.deepEqual([r.body.state, r.body.handled], ['sent', false]);
  const c = await t.chat();
  assert.deepEqual([c.needs_staff, c.handled_at], [true, null]);
  assert.equal((await t.q("select metadata->>'handled' h from audit_log order by created_at desc limit 1"))[0].h, 'false');
  // Unchanged chat: handled.
  assert.equal((await p.sendPanelReply(input({ mark_handled: true }), STAFF, t.deps())).body.handled, true);
});

test('no audit, no send; pause failure, no send', async () => {
  const t = await setup();
  t.fails.add('audit');
  assert.deepEqual(await p.sendPanelReply(input(), STAFF, t.deps()), { http: 503, body: { error: 'unavailable' } });
  t.fails.delete('audit'); t.fails.add('pause');
  assert.deepEqual(await p.sendPanelReply(input(), STAFF, t.deps()), { http: 503, body: { error: 'unavailable' } });
  assert.equal(t.sent.length, 0);
  assert.deepEqual((await t.q('select status, meta->>\'error\' e from institute_wa_messages order by created_at')).map(r => `${r.status}:${r.e}`), ['failed:audit_failed', 'failed:pause_failed']);
  t.fails.clear(); t.fails.add('insert');
  await assert.rejects(p.sendPanelReply(input(), STAFF, t.deps()));
  assert.equal(t.sent.length, 0);
});

test('rate limit (best effort): 20 per chat per hour, 120 per staff per hour; duplicate retry is not limited', async () => {
  const t = await setup();
  let last;
  for (let i = 0; i < 20; i++) { last = input(); assert.equal((await p.sendPanelReply(last, STAFF, t.deps())).body.state, 'sent'); }
  assert.deepEqual(await p.sendPanelReply(input(), STAFF, t.deps()), { http: 429, body: { error: 'rate_limited' } });
  assert.equal((await p.sendPanelReply(last, STAFF, t.deps())).body.state, 'duplicate');
  assert.equal(t.sent.length, 20);
  await t.q("insert into institute_wa_chats(chat_phone,chat_id) values('972507654321','972507654321@c.us'), ('972500000001','972500000001@c.us')");
  await t.q(`insert into institute_wa_messages(chat_phone,direction,status,body,type,mode,meta) select '972500000001','staff','sent','x','chat','on',$1 from generate_series(1,100)`, [{ via: 'panel', staff_id: STAFF.id }]);
  assert.deepEqual(await p.sendPanelReply(input({ chat_phone: '972507654321' }), STAFF, t.deps()), { http: 429, body: { error: 'rate_limited' } });
  assert.equal((await p.sendPanelReply(input({ chat_phone: '972507654321' }), { id: '22222222-2222-4222-8222-222222222222', full_name: 'אחר' }, t.deps())).body.state, 'sent');
});

test('webhook echo by reference: one row, no bot reply; redelivery and the received twin are duplicates', async () => {
  const t = await setup();
  const i = input();
  const r = await p.sendPanelReply(i, STAFF, t.deps());
  const pausedBefore = (await t.chat()).paused_until.getTime();
  const e = echo({ referenceId: p.panelReference(i.client_id), body: i.text });
  assert.deepEqual(await processEvent(e, t.wdeps), { action: 'panel_echo' });
  assert.deepEqual(await processEvent(e, t.wdeps), { action: 'duplicate' });
  assert.deepEqual(await processEvent({ ...e, event: 'message_received' }, t.wdeps), { action: 'duplicate' });
  const rows = await t.q('select id,direction,status,provider_id,meta from institute_wa_messages');
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].id, rows[0].status, rows[0].provider_id, rows[0].meta.echo_confirmed], [r.body.message_id, 'sent', e.providerId, true]);
  assert.equal((await t.chat()).paused_until.getTime(), pausedBefore);
  assert.equal(t.modelCalls.length, 0);
  assert.equal(t.sent.filter(m => m.bot).length, 0);
  const fam = g.parseEvent({ event_type: 'message_received', instanceId: '173060', data: { id: 'false_fam_1', from: `${FAMILY}@c.us`, to: '972544020043@c.us', type: 'chat', body: 'תודה', fromMe: false } });
  assert.deepEqual(await processEvent(fam, t.wdeps), { action: 'skipped', reason: 'paused' });
  assert.equal(t.modelCalls.length, 0);
});

test('no reference → never a panel echo: same-text phone message during/after a panel send is its own staff row + takeover', async () => {
  const t = await setup();
  const text = 'נחזור אליכם היום.';
  // During the send (row still 'sending'):
  t.hooks.duringSend = async () => { assert.equal((await processEvent(echo({ body: text }), t.wdeps)).action, 'staff_takeover'); };
  t.setSend('timeout');
  const r = await p.sendPanelReply(input({ text }), STAFF, t.deps());
  assert.equal(r.body.state, 'uncertain');
  // After the send, staff resumed the bot; an identical message typed on the phone:
  await t.q("update institute_wa_chats set paused_until=null, paused_reason=null where chat_phone=$1", [FAMILY]);
  assert.equal((await processEvent(echo({ body: text }), t.wdeps)).action, 'staff_takeover');
  const c = await t.chat();
  assert.equal(c.paused_reason, 'staff_takeover'); assert.ok(hoursFromNow(c.paused_until, 12));
  const [panelRow] = await t.q('select status, provider_id, meta from institute_wa_messages where id=$1', [r.body.message_id]);
  assert.deepEqual([panelRow.status, panelRow.provider_id, panelRow.meta.echo_confirmed], ['uncertain', null, undefined]);
  const rows = await t.q("select status, meta->>'via' via from institute_wa_messages order by created_at");
  assert.deepEqual(rows.map(x => `${x.status}:${x.via}`).sort(), ['received:null', 'received:null', 'uncertain:panel'].sort());
  // Another feature's reference with the same text is not this reply either.
  assert.equal((await processEvent(echo({ referenceId: 'manual-s123', body: text }), t.wdeps)).action, 'staff_takeover');
  assert.equal(t.modelCalls.length, 0);
});

test('staff path never shortens a longer pause (no-reference panel echo or phone message vs 7-day manual pause)', async () => {
  const t = await setup();
  await t.q("update institute_wa_chats set paused_until=now()+interval '7 days', paused_reason='manual' where chat_phone=$1", [FAMILY]);
  const i = input({ text: 'בדיקה ארוכה' });
  assert.equal((await p.sendPanelReply(i, STAFF, t.deps())).body.state, 'sent');
  assert.equal((await processEvent(echo({ body: i.text }), t.wdeps)).action, 'staff_takeover');
  const c = await t.chat();
  assert.equal(c.paused_reason, 'manual'); assert.ok(hoursFromNow(c.paused_until, 24 * 7));
  assert.ok(c.last_outbound_at);
  // A shorter pause is still extended by the staff path.
  await t.q("update institute_wa_chats set paused_until=now()+interval '1 hour', paused_reason='manual' where chat_phone=$1", [FAMILY]);
  assert.equal((await processEvent(echo({ body: 'אחר' }), t.wdeps)).action, 'staff_takeover');
  const d = await t.chat();
  assert.equal(d.paused_reason, 'staff_takeover'); assert.ok(hoursFromNow(d.paused_until, 12));
});

test('same mkpanel reference with a different provider id is not trusted: normal staff path', async () => {
  const t = await setup();
  const i = input();
  await p.sendPanelReply(i, STAFF, t.deps());
  const ref = p.panelReference(i.client_id);
  assert.equal((await processEvent(echo({ referenceId: ref, body: i.text, id: 'true_first' }), t.wdeps)).action, 'panel_echo');
  assert.equal((await processEvent(echo({ referenceId: ref, body: i.text, id: 'true_first' }), t.wdeps)).action, 'duplicate');
  assert.equal((await processEvent(echo({ referenceId: ref, body: i.text, id: 'true_other' }), t.wdeps)).action, 'staff_takeover');
  const rows = await t.q("select provider_id, meta->>'via' via from institute_wa_messages order by created_at");
  assert.deepEqual(rows.map(x => `${x.provider_id}:${x.via}`), ['true_first:panel', 'true_other:null']);
});

test('never-sent rows (pre-send failures) are never confirmed by an echo', async () => {
  const t = await setup();
  t.fails.add('audit');
  const i = input({ text: 'לא נשלח' });
  assert.equal((await p.sendPanelReply(i, STAFF, t.deps())).http, 503);
  t.fails.clear();
  await t.q("update institute_wa_chats set paused_until=null, paused_reason=null where chat_phone=$1", [FAMILY]);
  // Reference branch: falls through to the normal staff path.
  assert.equal((await processEvent(echo({ referenceId: p.panelReference(i.client_id), body: 'לא נשלח' }), t.wdeps)).action, 'staff_takeover');
  // Body branch: also not matched.
  assert.equal((await processEvent(echo({ body: 'לא נשלח' }), t.wdeps)).action, 'staff_takeover');
  const rows = await t.q("select status, meta->>'via' via, meta->>'error' e from institute_wa_messages order by created_at");
  assert.deepEqual(rows.map(r => `${r.status}:${r.via}:${r.e}`), ['failed:panel:audit_failed', 'received:null:null', 'received:null:null']);
  assert.equal((await t.chat()).paused_reason, 'staff_takeover');
  // Sender pre-flight failure (identity check, before the HTTP call): provider_called=false, echo not trusted.
  const j = input({ text: 'זהות' });
  const r = await p.sendPanelReply(j, STAFF, t.deps({ send: async () => ({ ok: false, error: 'institute_whatsapp_identity_mismatch' }) }));
  assert.equal(r.http, 502);
  assert.equal((await t.q("select meta->>'provider_called' pc from institute_wa_messages where id=$1", [r.body.message_id]))[0].pc, 'false');
  assert.equal((await processEvent(echo({ referenceId: p.panelReference(j.client_id), body: 'זהות' }), t.wdeps)).action, 'staff_takeover');
  assert.equal((await t.q('select status from institute_wa_messages where id=$1', [r.body.message_id]))[0].status, 'failed');
});

test('echo of a reply recorded as a provider failure confirms it; the pause is still in place', async () => {
  const t = await setup();
  t.setSend('fail');
  const i = input();
  const r = await p.sendPanelReply(i, STAFF, t.deps());
  assert.equal(r.http, 502);
  assert.deepEqual(await processEvent(echo({ referenceId: p.panelReference(i.client_id), body: i.text }), t.wdeps), { action: 'panel_echo' });
  const c = await t.chat();
  assert.equal(c.paused_reason, 'staff_takeover');
  assert.equal((await t.q('select status from institute_wa_messages'))[0].status, 'sent');
  assert.equal((await processEvent(echo({ referenceId: 'mkpanel-ffffffffffffffffffffffffffffffff', body: 'אחר' }), t.wdeps)).action, 'staff_takeover');
});

// ---- Photographed pages sent as one PDF document ----
// Real small JPEGs (portrait colour with EXIF + comment, landscape grey, CMYK).
const JPEG_PORTRAIT = '/9j/4AAQSkZJRgABAQAAAQABAAD/4QAsRXhpZgAATU0AKgAAAAgAAQEPAAIAAAAKAAAAGgAAAABTRUNSRVRDQU0A//4ADFNFQ1JFVE5PVEX/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCABQADwDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDs6KZKZBGTCqu/YOxUH8cH+VV/M1D/AJ9bX/wJb/4igC3RVTzNQ/59bX/wJb/4ijzNQ/59bX/wJb/4igC3RVTzNQ/59bX/AMCW/wDiKPM1D/n1tf8AwJb/AOIoAt0VVSS+LqHtrYLnki4YkD6bKtUAMlMgjJhVXfsHYqD+OD/Kq/mah/z62v8A4Et/8RViUyCMmFVd+wdioP44P8qr+ZqH/Pra/wDgS3/xFAB5mof8+tr/AOBLf/EUeZqH/Pra/wDgS3/xFHmah/z62v8A4Et/8RR5mof8+tr/AOBLf/EUAHmah/z62v8A4Et/8RR5mof8+tr/AOBLf/EUeZqH/Pra/wDgS3/xFHmah/z62v8A4Et/8RQAqSXxdQ9tbBc8kXDEgfTZVqqqSXxdQ9tbBc8kXDEgfTZVqgBkpkEZMKq79g7FQfxwf5VX8zUP+fW1/wDAlv8A4irEpkEZMKq79g7FQfxwf5VX8zUP+fW1/wDAlv8A4igA8zUP+fW1/wDAlv8A4ijzNQ/59bX/AMCW/wDiKPM1D/n1tf8AwJb/AOIo8zUP+fW1/wDAlv8A4igA8zUP+fW1/wDAlv8A4ijzNQ/59bX/AMCW/wDiKPM1D/n1tf8AwJb/AOIo8zUP+fW1/wDAlv8A4igBUkvi6h7a2C55IuGJA+myrVVUkvi6h7a2C55IuGJA+myrVADJTIIyYVV37B2Kg/jg/wAqr+ZqH/Pra/8AgS3/AMRVuigCp5mof8+tr/4Et/8AEUeZqH/Pra/+BLf/ABFW6KAKnmah/wA+tr/4Et/8RR5mof8APra/+BLf/EVbooAqpJfF1D21sFzyRcMSB9NlWqKKACiiigAooooAKKKKACiiigD/2Q==';
const JPEG_LANDSCAPE_GREY = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/wAALCABAAGABAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/AOzooooooooooopkxlWImBEeTsruVB/EA/yqr5up/wDPpaf+BTf/ABujzdT/AOfS0/8AApv/AI3R5up/8+lp/wCBTf8AxujzdT/59LT/AMCm/wDjdHm6n/z6Wn/gU3/xujzdT/59LT/wKb/43R5up/8APpaf+BTf/G6PN1P/AJ9LT/wKb/43R5up/wDPpaf+BTf/ABujzdT/AOfS0/8AApv/AI3Vi3adkJuY443zwI5C4x9SBTpjKsRMCI8nZXcqD+IB/lVXzdT/AOfS0/8AApv/AI3R5up/8+lp/wCBTf8AxujzdT/59LT/AMCm/wDjdHm6n/z6Wn/gU3/xujzdT/59LT/wKb/43R5up/8APpaf+BTf/G6PN1P/AJ9LT/wKb/43R5up/wDPpaf+BTf/ABujzdT/AOfS0/8AApv/AI3R5up/8+lp/wCBTf8AxurFu07ITcxxxvngRyFxj6kCnTGVYiYER5Oyu5UH8QD/ACqr5up/8+lp/wCBTf8AxujzdT/59LT/AMCm/wDjdHm6n/z6Wn/gU3/xujzdT/59LT/wKb/43R5up/8APpaf+BTf/G6PN1P/AJ9LT/wKb/43R5up/wDPpaf+BTf/ABujzdT/AOfS0/8AApv/AI3R5up/8+lp/wCBTf8AxujzdT/59LT/AMCm/wDjdWLdp2Qm5jjjfPAjkLjH1IFOmMqxEwIjydldyoP4gH+VVfN1P/n0tP8AwKb/AON0ebqf/Ppaf+BTf/G6PN1P/n0tP/Apv/jdHm6n/wA+lp/4FN/8bo83U/8An0tP/Apv/jdHm6n/AM+lp/4FN/8AG6PN1P8A59LT/wACm/8AjdHm6n/z6Wn/AIFN/wDG6PN1P/n0tP8AwKb/AON0ebqf/Ppaf+BTf/G6sW7TshNzHHG+eBHIXGPqQKdMZViJgRHk7K7lQfxAP8qq+bqf/Ppaf+BTf/G6PN1P/n0tP/Apv/jdHm6n/wA+lp/4FN/8bo83U/8An0tP/Apv/jdHm6n/AM+lp/4FN/8AG6PN1P8A59LT/wACm/8AjdHm6n/z6Wn/AIFN/wDG6PN1P/n0tP8AwKb/AON0ebqf/Ppaf+BTf/G6PN1P/n0tP/Apv/jdWLdp2Qm5jjjfPAjkLjH1IFOmMqxEwIjydldyoP4gH+VVfN1P/n0tP/Apv/jdHm6n/wA+lp/4FN/8bo83U/8An0tP/Apv/jdHm6n/AM+lp/4FN/8AG6PN1P8A59LT/wACm/8AjdHm6n/z6Wn/AIFN/wDG6PN1P/n0tP8AwKb/AON0ebqf/Ppaf+BTf/G6PN1P/n0tP/Apv/jdHm6n/wA+lp/4FN/8bqxbtOyE3Mccb54EchcY+pAqWiiiiiiiiiiiv//Z';
const JPEG_CMYK = '/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwAbEhQXFBEbFxYXHhwbIChCKyglJShROj0wQmBVZWRfVV1baniZgWpxkHNbXYW1hpCeo6utq2eAvMm6pseZqKuk/8AAFAgAQABABEMRAE0RAFkRAEsRAP/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAA4EQwBNAFkASwAAPwDpq6aumrpqKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKK/9k=';
const bytes = (b64) => new Uint8Array(Buffer.from(b64, 'base64'));
const latin = (u8) => Buffer.from(u8).toString('latin1');

test('photo-pdf: metadata is removed, pages are A4 and oriented, output is deterministic', () => {
  const src = bytes(JPEG_PORTRAIT);
  assert.match(latin(src), /SECRETCAM/); assert.match(latin(src), /SECRETNOTE/);
  const page = pdf.readJpeg(src);
  assert.deepEqual([page.width, page.height, page.components], [60, 80, 3]);
  assert.doesNotMatch(latin(page.data), /SECRETCAM|SECRETNOTE|Exif/);
  assert.deepEqual([page.data[0], page.data[1], page.data.at(-2), page.data.at(-1)], [0xff, 0xd8, 0xff, 0xd9]);
  assert.deepEqual(pdf.readJpeg(new Uint8Array([...src, 1, 2, 3])).data, page.data);   // trailing bytes are dropped
  const built = pdf.photosToPdf([src, bytes(JPEG_LANDSCAPE_GREY)]);
  assert.equal(built.ok, true); assert.equal(built.pages, 2);
  const text = latin(built.pdf);
  assert.match(text, /^%PDF-1\.4\n/); assert.match(text, /%%EOF\n$/);
  assert.doesNotMatch(text, /SECRETCAM|SECRETNOTE|Exif|CreationDate|ModDate/);
  assert.match(text, /\/Count 2 /);
  assert.deepEqual(text.match(/\/MediaBox \[[^\]]+\]/g), ['/MediaBox [0 0 595.28 841.89]', '/MediaBox [0 0 841.89 595.28]']);
  assert.deepEqual(text.match(/\/ColorSpace \/\w+/g), ['/ColorSpace /DeviceRGB', '/ColorSpace /DeviceGray']);
  // Every xref offset points at its object, and startxref at the table.
  const xref = Number(text.match(/startxref\n(\d+)\n%%EOF/)[1]);
  assert.equal(text.slice(xref, xref + 5), 'xref\n');
  const offsets = [...text.slice(xref).matchAll(/(\d{10}) 00000 n /g)].map(m => Number(m[1]));
  assert.equal(offsets.length, 9);
  offsets.forEach((at, i) => assert.equal(text.slice(at, at + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`));
  // Stream lengths are exact.
  for (const m of text.matchAll(/\/Length (\d+) >>\nstream\n/g)) assert.equal(text.slice(m.index + m[0].length + Number(m[1]), m.index + m[0].length + Number(m[1]) + 10), '\nendstream');
  assert.deepEqual(pdf.photosToPdf([src, bytes(JPEG_LANDSCAPE_GREY)]).pdf, built.pdf);
});

test('photo-pdf: refuses anything that is not a plain photo, and enforces the limits', () => {
  const src = bytes(JPEG_PORTRAIT);
  const err = (photos) => pdf.photosToPdf(photos).error;
  assert.equal(err([]), 'no_pages');
  assert.equal(err(Array(pdf.PDF_MAX_PAGES + 1).fill(src)), 'too_many_pages');
  assert.equal(pdf.photosToPdf(Array(pdf.PDF_MAX_PAGES).fill(src)).ok, true);
  assert.equal(err([bytes(JPEG_CMYK)]), 'not_jpeg');
  assert.equal(err([new Uint8Array(Buffer.from('%PDF-1.4 not a photo'.padEnd(400, ' ')))]), 'not_jpeg');
  assert.equal(err([new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...Array(400).fill(0)])]), 'not_jpeg');
  assert.equal(err([src.subarray(0, 300)]), 'not_jpeg');                       // cut off
  const big = new Uint8Array(pdf.PDF_MAX_PAGE_BYTES + 1); big.set(src);
  assert.equal(err([big]), 'page_too_large');
  const sofAt = latin(src).indexOf('\xff\xc0');
  const tiny = Uint8Array.from(src); tiny[sofAt + 5] = 0; tiny[sofAt + 6] = 10;   // height 10
  assert.equal(err([tiny]), 'not_jpeg');
  const twelve = Uint8Array.from(src); twelve[sofAt + 4] = 12;                 // 12-bit
  assert.equal(err([twelve]), 'not_jpeg');
  assert.deepEqual(['../a/b\\c:d.PDF', '  ', '\u202Eevil\u0000.pdf', 'סיכום ביקור 8.12', 'x'.repeat(200), null].map(pdf.pdfFilename),
    ['a b c d.pdf', 'מסמך.pdf', 'evil.pdf', 'סיכום ביקור 8.12.pdf', 'x'.repeat(80) + '.pdf', 'מסמך.pdf']);
});

test('attachment validation: caption rules, page count, base64 only, strict keys', () => {
  const ok = (o) => p.replySchema.safeParse({ chat_phone: FAMILY, action: 'reply', text: '', client_id: uuid(1), attachment: { filename: 'a', pages: [JPEG_PORTRAIT] }, ...o }).success;
  assert.equal(ok({}), true);                                    // a document needs no text
  assert.equal(ok({ text: 'x'.repeat(1024) }), true);
  assert.equal(ok({ text: 'x'.repeat(1025) }), false);           // caption limit, not the 1,500 of a text
  assert.equal(ok({ text: 'a\u0000b' }), false);
  assert.equal(ok({ attachment: undefined }), false);            // no document: text is required again
  assert.equal(ok({ attachment: { filename: 'a', pages: [] } }), false);
  assert.equal(ok({ attachment: { filename: 'a', pages: Array(7).fill(JPEG_PORTRAIT) } }), false);
  assert.equal(ok({ attachment: { filename: 'a', pages: ['data:image/jpeg;base64,' + JPEG_PORTRAIT] } }), false);
  assert.equal(ok({ attachment: { filename: 'a', pages: [JPEG_PORTRAIT], url: 'https://example.com/x.pdf' } }), false);
  assert.equal(ok({ attachment: { filename: 'a'.repeat(301), pages: [JPEG_PORTRAIT] } }), false);
  assert.equal(ok({ attachment: { pages: [JPEG_PORTRAIT] } }), false);
});

test('document reply: one PDF is sent with the caption; the row keeps name, pages and size only', async () => {
  const t = await setup();
  const i = input({ text: 'מצורף סיכום הביקור.', mark_handled: true, attachment: { filename: '../סיכום ביקור\u202E.PDF', pages: [JPEG_PORTRAIT, JPEG_LANDSCAPE_GREY] } });
  const r = await p.sendPanelReply(i, STAFF, t.deps());
  assert.deepEqual([r.http, r.body.state, r.body.handled], [200, 'sent', true]);
  assert.equal(t.sent.length, 1);
  const [m] = t.sent;
  assert.deepEqual([m.toPhone, m.body, m.referenceId, m.document.filename], [`+${FAMILY}`, i.text, p.panelReference(i.client_id), 'סיכום ביקור.pdf']);
  const expected = pdf.photosToPdf([bytes(JPEG_PORTRAIT), bytes(JPEG_LANDSCAPE_GREY)]).pdf;
  assert.deepEqual(new Uint8Array(Buffer.from(m.document.base64, 'base64')), expected);
  assert.doesNotMatch(latin(expected), /SECRETCAM|SECRETNOTE/);
  const [row] = await t.q('select direction,status,type,body,meta from institute_wa_messages');
  assert.deepEqual([row.direction, row.status, row.type, row.body], ['staff', 'sent', 'document', i.text]);
  assert.deepEqual(row.meta.attachment, { kind: 'pdf', filename: 'סיכום ביקור.pdf', pages: 2, bytes: expected.length });
  // Neither the photos nor the file are stored anywhere.
  const stored = JSON.stringify([await t.q('select * from institute_wa_messages'), await t.q('select * from audit_log')]);
  assert.equal(stored.includes(JPEG_PORTRAIT.slice(0, 60)), false);
  assert.equal(stored.includes(m.document.base64.slice(0, 60)), false);
  const audits = await t.q('select metadata from audit_log order by created_at');
  assert.deepEqual(audits.map(a => a.metadata.state), ['sending', 'sent']);
  for (const a of audits) assert.deepEqual(a.metadata.attachment, { kind: 'pdf', pages: 2, bytes: expected.length });   // no file name in the audit
  const c = await t.chat();
  assert.deepEqual([c.paused_reason, c.needs_staff], ['staff_takeover', false]);
  // The echo of the document (type 'document', caption as body) confirms the same row.
  const e = g.parseEvent({ event_type: 'message_create', instanceId: '173060', referenceId: p.panelReference(i.client_id), data: { id: `true_${FAMILY}@c.us_DOC1`, from: '972544020043@c.us', to: `${FAMILY}@c.us`, type: 'document', body: i.text, fromMe: true } });
  assert.deepEqual(await processEvent(e, t.wdeps), { action: 'panel_echo' });
  assert.equal((await t.q('select count(*)::int n from institute_wa_messages'))[0].n, 1);
});

test('document reply: no caption is fine; a plain text reply is unchanged', async () => {
  const t = await setup();
  const i = input({ text: '', attachment: { filename: '', pages: [JPEG_PORTRAIT] } });
  assert.equal((await p.sendPanelReply(i, STAFF, t.deps())).body.state, 'sent');
  assert.deepEqual([t.sent[0].body, t.sent[0].document.filename], ['', 'מסמך.pdf']);
  const j = input();
  await p.sendPanelReply(j, STAFF, t.deps());
  assert.deepEqual(t.sent[1], { toPhone: `+${FAMILY}`, body: j.text, referenceId: p.panelReference(j.client_id) });
  const rows = await t.q('select type,meta from institute_wa_messages order by created_at');
  assert.deepEqual(rows.map(r => [r.type, 'attachment' in r.meta]), [['document', true], ['chat', false]]);
});

test('document reply: an unreadable photo is a 400 with no row, no pause, no audit and no send', async () => {
  const t = await setup();
  for (const pages of [[JPEG_PORTRAIT, JPEG_CMYK], [Buffer.from('not a photo at all'.padEnd(400, '.')).toString('base64')]]) {
    const r = await p.sendPanelReply(input({ attachment: { filename: 'x', pages } }), STAFF, t.deps());
    assert.deepEqual([r.http, r.body.error], [400, 'invalid_request']);
  }
  assert.equal(t.sent.length, 0);
  assert.equal((await t.q('select count(*)::int n from institute_wa_messages'))[0].n, 0);
  assert.equal((await t.q('select count(*)::int n from audit_log'))[0].n, 0);
  assert.equal((await t.chat()).paused_until, null);
});

test('document reply: idempotent by client_id; timeout is uncertain and never retried', async () => {
  const t = await setup();
  const i = input({ attachment: { filename: 'a', pages: [JPEG_PORTRAIT] } });
  const [a, b] = await Promise.all([p.sendPanelReply(i, STAFF, t.deps()), p.sendPanelReply(i, STAFF, t.deps())]);
  assert.deepEqual([a.body.state, b.body.state].sort(), ['duplicate', 'sent']);
  assert.equal((await p.sendPanelReply(i, STAFF, t.deps())).body.state, 'duplicate');
  assert.equal(t.sent.length, 1);
  t.setSend('timeout');
  const u = await p.sendPanelReply(input({ attachment: { filename: 'a', pages: [JPEG_PORTRAIT] } }), STAFF, t.deps());
  assert.equal(u.body.state, 'uncertain');
  assert.equal(t.sent.length, 2);
  const rows = await t.q('select status,type from institute_wa_messages order by created_at');
  assert.deepEqual(rows.map(r => [r.status, r.type]), [['sent', 'document'], ['uncertain', 'document']]);
});
