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
const { processEvent } = compile('lib/institute-wa/process.ts');

const FAMILY = '972501234567', NOW = new Date('2026-11-17T10:00:00Z');
const STAFF = { id: '11111111-1111-4111-8111-111111111111', full_name: 'נוואל' };
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let seq = 0;
const input = (o = {}) => p.replySchema.parse({ chat_phone: FAMILY, action: 'reply', text: 'שלום, כאן נוואל מהמכון.', client_id: uuid(++seq), ...o });
const cfg = (over = {}) => ({ ...g.readConfig({}), mode: 'on', ...over });

async function setup() {
  const pg = new PGlite();
  await pg.exec('create role anon; create role authenticated; create role service_role;');
  await pg.exec(fs.readFileSync(path.join(root, 'supabase/migrations/20261120120000_institute_whatsapp_bot.sql'), 'utf8'));
  await pg.exec(fs.readFileSync(path.join(root, 'supabase/migrations/20261126090000_institute_wa_burst_guard.sql'), 'utf8'));
  await pg.exec(`create table audit_log (id uuid primary key default gen_random_uuid(), actor_id uuid, actor_type text, action text, entity_type text, entity_id uuid, metadata jsonb, created_at timestamptz default now());`);
  const q = async (sql, params = []) => (await pg.query(sql, params)).rows;
  const iso = (v) => v?.toISOString?.() ?? v ?? null;
  const fails = new Set();
  const panel = {
    async chat(c) { const [r] = await q('select chat_phone,chat_id,paused_until,paused_reason from institute_wa_chats where chat_phone=$1', [c]); return r ? { ...r, paused_until: iso(r.paused_until) } : null; },
    async byReference(ref) { return (await q('select id,status from institute_wa_messages where reference_id=$1', [ref]))[0] ?? null; },
    async countRecent(by, since) {
      const [r] = 'chat_phone' in by
        ? await q("select count(*)::int n from institute_wa_messages where direction='staff' and meta->>'via'='panel' and created_at>=$2 and chat_phone=$1", [by.chat_phone, since.toISOString()])
        : await q("select count(*)::int n from institute_wa_messages where direction='staff' and meta->>'via'='panel' and created_at>=$2 and meta->>'staff_id'=$1", [by.staff_id, since.toISOString()]);
      return r.n;
    },
    async insert(row) {
      if (fails.has('insert')) throw new Error('insert_failed');
      try {
        const [m] = await q("insert into institute_wa_messages(chat_phone,direction,status,reference_id,body,type,mode,meta) values($1,'staff','sending',$2,$3,'chat',$4,$5) returning id", [row.chat_phone, row.reference_id, row.body, row.mode, row.meta]);
        return { status: 'ok', id: m.id };
      } catch (e) { if (e.code === '23505') return { status: 'duplicate' }; throw e; }
    },
    async audit(row) {
      if (fails.has('audit')) return false;
      await q("insert into audit_log(actor_id,actor_type,action,entity_type,entity_id,metadata) values($1,'user','institute_wa_staff_reply','institute_wa_message',$2,$3)", [row.actor_id, row.message_id, row.metadata]);
      return true;
    },
    async finish(id, patch, only) {
      const r = await q(`update institute_wa_messages set status=$2, send_id=coalesce($3,send_id), meta=coalesce($4,meta) where id=$1 ${only ? "and status='sending'" : ''} returning status`, [id, patch.status, patch.send_id ?? null, patch.meta ?? null]);
      return r.length ? patch.status : (await q('select status from institute_wa_messages where id=$1', [id]))[0]?.status ?? null;
    },
    async setPause(c, patch) {
      if (fails.has('pause')) throw new Error('pause_failed');
      const sets = Object.keys(patch).map((k, i) => `${k}=$${i + 2}`).join(',');
      await q(`update institute_wa_chats set ${sets} where chat_phone=$1`, [c, ...Object.values(patch)]);
    },
    async restorePause(c, ours, prev) { await q('update institute_wa_chats set paused_until=$2, paused_reason=$3 where chat_phone=$1 and paused_until=$4', [c, prev.paused_until, prev.paused_reason, ours]); },
    async markHandled(c, s, at) { await q('update institute_wa_chats set needs_staff=false, handled_at=$3, handled_by=$2 where chat_phone=$1', [c, s, at]); },
  };
  // Webhook store (same SQL semantics as lib/institute-wa/store.ts), including the panel echo match.
  const store = {
    async claim(row) {
      const prev = (await q('select chat_phone,paused_until,needs_staff,language from institute_wa_chats where chat_phone=$1', [row.chat_phone]))[0] ?? null;
      await q(`insert into institute_wa_chats(chat_phone,chat_id,name,last_inbound_at) values($1,$2,nullif($3,''),case when $4='inbound' then now() end)
        on conflict(chat_phone) do update set last_inbound_at=coalesce(excluded.last_inbound_at,institute_wa_chats.last_inbound_at)`, [row.chat_phone, row.chat_id, row.name, row.direction]);
      try {
        const [m] = await q('insert into institute_wa_messages(chat_phone,direction,status,provider_id,body,type,mode,meta) values($1,$2,$3,$4,$5,$6,$7,$8) returning id', [row.chat_phone, row.direction, row.status, row.provider_id, row.body, row.type, row.mode, row.meta]);
        return { status: 'claimed', id: m.id, previous: prev && { ...prev, paused_until: iso(prev.paused_until) } };
      } catch (e) { if (e.code === '23505') return { status: 'duplicate' }; throw e; }
    },
    recentBot: (c) => q("select id,reference_id,body from institute_wa_messages where chat_phone=$1 and direction='bot' and created_at>now()-interval '30 minutes'", [c]),
    async updateMessage(id, x) { await q('update institute_wa_messages set status=coalesce($2,status), send_id=coalesce($3,send_id), meta=meta||$4 where id=$1', [id, x.status ?? null, x.send_id ?? null, x.meta ?? {}]); },
    history: (c, n, ex) => q("select direction,body,status from (select * from institute_wa_messages where chat_phone=$1 and id<>$3 and direction in ('inbound','bot','staff') order by created_at desc limit $2) x order by created_at", [c, n, ex]),
    async pause(c, until, reason) { await q('update institute_wa_chats set paused_until=$2, paused_reason=$3 where chat_phone=$1', [c, until.toISOString(), reason]); },
    async flag(c, reason) { await q('update institute_wa_chats set needs_staff=true, staff_reason=$2 where chat_phone=$1', [c, reason]); },
    async reserve(a) { return (await q('select institute_wa_reserve_reply($1,$2,$3,$4,$5,$6,$7,$8) as r', [a.chat_phone, a.body, a.mode, a.type, a.chatCap, a.globalCap, a.windowMinutes, a.meta]))[0].r; },
    async matchPanel(e) {
      let row;
      if (e.reference_id?.startsWith(p.PANEL_REF_PREFIX)) row = (await q("select id,provider_id,status from institute_wa_messages where reference_id=$1 and chat_phone=$2 and direction='staff'", [e.reference_id, e.chat_phone]))[0];
      else if (e.body) {
        const same = (await q("select id,provider_id,status,body from institute_wa_messages where chat_phone=$1 and direction='staff' and meta->>'via'='panel' and provider_id is null and created_at>now()-interval '30 minutes' order by created_at", [e.chat_phone])).filter(m => p.samePanelBody(m.body, e.body));
        row = same.find(m => m.status !== 'failed') ?? same[0];
      }
      if (!row) return null;
      if (row.provider_id) return { result: 'duplicate' };
      try {
        const up = await q("update institute_wa_messages set provider_id=$2, status='sent', meta=meta||'{\"echo_confirmed\":true}' where id=$1 and provider_id is null returning id", [row.id, e.provider_id]);
        return up.length ? { result: 'matched', was: row.status } : { result: 'duplicate' };
      } catch (err) { if (err.code === '23505') return { result: 'duplicate' }; throw err; }
    },
  };
  await q("insert into institute_wa_chats(chat_phone,chat_id,name,needs_staff) values($1,$2,'הורה',true)", [FAMILY, `${FAMILY}@c.us`]);
  const sent = [];
  let behaviour = 'ok';
  const send = async (m) => { sent.push(m); if (behaviour === 'timeout') return { ok: false, error: 'send_uncertain' }; if (behaviour === 'fail') return { ok: false, error: 'provider_rejected' }; return { ok: true, id: String(5000 + sent.length) }; };
  const deps = (over = {}) => ({ store: panel, send, config: cfg(), now: () => NOW, ...over });
  const modelCalls = [];
  const wdeps = { store, send: async (m) => { sent.push({ ...m, bot: true }); return { ok: true, id: 'b' }; }, model: async (m) => { modelCalls.push(m); return { reply: 'תשובת בוט', link_keys: [], needs_staff: false, reason: '' }; }, config: cfg(), now: () => NOW };
  const chat = async () => (await q('select * from institute_wa_chats where chat_phone=$1', [FAMILY]))[0];
  return { q, panel, store, sent, deps, wdeps, modelCalls, chat, fails, setSend: (b) => { behaviour = b; } };
}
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
  assert.equal(c.paused_until.toISOString(), '2026-11-17T22:00:00.000Z');
  assert.equal(c.paused_reason, 'staff_takeover');
  assert.equal(c.last_outbound_at.toISOString(), NOW.toISOString());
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
  await t.q("update institute_wa_chats set paused_until='2026-11-24T10:00:00Z', paused_reason='manual' where chat_phone=$1", [FAMILY]);
  const r = await p.sendPanelReply(input(), STAFF, t.deps());
  assert.equal(r.body.state, 'sent'); assert.equal(r.body.handled, false);
  const c = await t.chat();
  assert.deepEqual([c.paused_until.toISOString(), c.paused_reason, c.needs_staff], ['2026-11-24T10:00:00.000Z', 'manual', true]);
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

test('failure → 502: row failed, pause restored, not handled; a sender exception counts as uncertain', async () => {
  const t = await setup();
  t.setSend('fail');
  const r = await p.sendPanelReply(input({ mark_handled: true }), STAFF, t.deps());
  assert.equal(r.http, 502); assert.equal(r.body.error, 'send_failed');
  const [m] = await t.q('select id,status,meta from institute_wa_messages');
  assert.deepEqual([m.id, m.status, m.meta.error], [r.body.message_id, 'failed', 'provider_rejected']);
  const c = await t.chat();
  assert.deepEqual([c.paused_until, c.paused_reason, c.needs_staff, c.handled_at, c.last_outbound_at], [null, null, true, null, null]);
  assert.equal((await t.q("select metadata->>'state' s from audit_log order by created_at desc limit 1"))[0].s, 'failed');
  const x = await p.sendPanelReply(input(), STAFF, t.deps({ send: async () => { throw new Error('boom'); } }));
  assert.equal(x.body.state, 'uncertain');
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

test('rate limit: 20 per chat per hour, 120 per staff per hour; duplicate retry is not limited', async () => {
  const t = await setup();
  let last;
  for (let i = 0; i < 20; i++) { last = input(); assert.equal((await p.sendPanelReply(last, STAFF, t.deps())).body.state, 'sent'); }
  assert.deepEqual(await p.sendPanelReply(input(), STAFF, t.deps()), { http: 429, body: { error: 'rate_limited' } });
  assert.equal((await p.sendPanelReply(last, STAFF, t.deps())).body.state, 'duplicate');
  assert.equal(t.sent.length, 20);
  // Per staff: 120 rows by this staff member in the last hour across other chats.
  await t.q("insert into institute_wa_chats(chat_phone,chat_id) values('972507654321','972507654321@c.us')");
  await t.q("insert into institute_wa_chats(chat_phone,chat_id) values('972500000001','972500000001@c.us')");
  await t.q(`insert into institute_wa_messages(chat_phone,direction,status,body,type,mode,meta) select '972500000001','staff','sent','x','chat','on',$1 from generate_series(1,100)`, [{ via: 'panel', staff_id: STAFF.id }]);
  assert.deepEqual(await p.sendPanelReply(input({ chat_phone: '972507654321' }), STAFF, t.deps()), { http: 429, body: { error: 'rate_limited' } });
  assert.equal((await p.sendPanelReply(input({ chat_phone: '972507654321' }), { id: '22222222-2222-4222-8222-222222222222', full_name: 'אחר' }, t.deps())).body.state, 'sent');
});

test('webhook echo of a panel reply: one row, no bot reply, no extra takeover; redelivery is a duplicate', async () => {
  const t = await setup();
  const i = input();
  const r = await p.sendPanelReply(i, STAFF, t.deps());
  const pausedBefore = (await t.chat()).paused_until.toISOString();
  const e = echo({ referenceId: p.panelReference(i.client_id), body: i.text });
  assert.deepEqual(await processEvent(e, t.wdeps), { action: 'panel_echo' });
  assert.deepEqual(await processEvent(e, t.wdeps), { action: 'duplicate' });
  // message_received twin with the same provider id
  assert.deepEqual(await processEvent({ ...e, event: 'message_received' }, t.wdeps), { action: 'duplicate' });
  const rows = await t.q('select id,direction,status,provider_id,meta from institute_wa_messages');
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].id, rows[0].status, rows[0].provider_id, rows[0].meta.echo_confirmed], [r.body.message_id, 'sent', e.providerId, true]);
  assert.equal((await t.chat()).paused_until.toISOString(), pausedBefore);
  assert.equal(t.modelCalls.length, 0);
  assert.equal(t.sent.filter(m => m.bot).length, 0);
  // The family answers during the takeover: logged and flagged, the bot stays silent.
  const fam = g.parseEvent({ event_type: 'message_received', instanceId: '173060', data: { id: 'false_fam_1', from: `${FAMILY}@c.us`, to: '972544020043@c.us', type: 'chat', body: 'תודה', fromMe: false } });
  assert.deepEqual(await processEvent(fam, t.wdeps), { action: 'skipped', reason: 'paused' });
  assert.equal(t.modelCalls.length, 0);
});

test('echo without referenceId is matched by body; uncertain becomes sent; phone-typed staff still takes over', async () => {
  const t = await setup();
  t.setSend('timeout');
  const i = input({ text: 'נחזור אליכם  היום.' });
  const r = await p.sendPanelReply(i, STAFF, t.deps());
  assert.equal(r.body.state, 'uncertain');
  assert.deepEqual(await processEvent(echo({ body: 'נחזור אליכם היום.' }), t.wdeps), { action: 'panel_echo' });
  assert.equal((await t.q('select status from institute_wa_messages where id=$1', [r.body.message_id]))[0].status, 'sent');
  assert.equal((await p.sendPanelReply(i, STAFF, t.deps())).body.prior_state, 'sent');
  // A different text typed on the phone is a normal staff takeover row.
  const phone = await processEvent(echo({ body: 'כתבתי מהטלפון' }), t.wdeps);
  assert.equal(phone.action, 'staff_takeover');
  const rows = await t.q("select direction,status,meta->>'via' via from institute_wa_messages order by created_at");
  assert.deepEqual(rows.map(x => `${x.direction}:${x.status}:${x.via}`), ['staff:sent:panel', 'staff:received:null']);
});

test('echo of a reply recorded as failed confirms it and takes over', async () => {
  const t = await setup();
  t.setSend('fail');
  const i = input();
  const r = await p.sendPanelReply(i, STAFF, t.deps());
  assert.equal(r.http, 502);
  assert.equal((await t.chat()).paused_until, null);
  assert.deepEqual(await processEvent(echo({ referenceId: p.panelReference(i.client_id), body: i.text }), t.wdeps), { action: 'panel_echo' });
  const c = await t.chat();
  assert.equal(c.paused_reason, 'staff_takeover');
  assert.equal((await t.q('select status from institute_wa_messages'))[0].status, 'sent');
  // An unknown mkpanel reference falls back to the normal staff path (recorded once, takeover).
  assert.equal((await processEvent(echo({ referenceId: 'mkpanel-ffffffffffffffffffffffffffffffff', body: 'אחר' }), t.wdeps)).action, 'staff_takeover');
});
