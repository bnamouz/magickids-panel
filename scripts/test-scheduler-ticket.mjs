// Database scheduler tickets: the real migration on PostgreSQL (PGlite) with pg_cron/pg_net replaced by a stub that
// records the outgoing request, and the endpoint-side check against the same database. No network.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'fs'; import ts from 'typescript'; import { createRequire } from 'module';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
const require=createRequire(import.meta.url);
function compile(file,overrides={}){const m={exports:{}};new Function('require','module','exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)((n)=>overrides[n]??require(n),m,m.exports);return m.exports;}

const MIG='supabase/migrations/20261211200000_scheduler_tickets.sql';
const sql=fs.readFileSync(MIG,'utf8');
const pg=new PGlite();
await pg.exec('create role anon; create role authenticated; create role service_role;');
// Stand-in for pg_net: same call signature, records what would be sent.
await pg.exec(`create schema net; create table net.sent(id bigint generated always as identity primary key, url text, body jsonb, headers jsonb, timeout_milliseconds integer);
create function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb, headers jsonb default '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds integer default 5000)
returns bigint language sql as $$ insert into net.sent(url, body, headers, timeout_milliseconds) values (url, body, headers, timeout_milliseconds) returning id $$;`);
const ext=sql.match(/^create extension .*;$/gm)??[];
await pg.exec(sql.replace(/^create extension .*;$/gm,''));

// Minimal stand-in for the supabase-js builder used by consumeSchedulerTicket, running against the same database.
const fakeDb=(opts={})=>({from(table){const set=[],where=[],args=[];const p=(v)=>{args.push(v);return `$${args.length}`;};const b={
  update(v){for(const [k,x] of Object.entries(v)) set.push(`${k}=${p(x)}`);return b;},
  eq(k,v){where.push(`${k}=${p(v)}`);return b;}, is(k,v){assert.equal(v,null);where.push(`${k} is null`);return b;}, gte(k,v){where.push(`${k}>=${p(v)}`);return b;},
  async select(cols){ if(opts.fail) return {data:null,error:{message:'down'}}; if(opts.throw) throw new Error('network'); (opts.calls??[]).push(table);
    const r=await pg.query(`update ${table} set ${set.join(',')} where ${where.join(' and ')} returning ${cols}`,args); return {data:r.rows,error:null}; }};return b;}});
const lib=compile('lib/cron/scheduler-ticket.ts',{'@/lib/supabase':{getSupabaseAdmin:()=>fakeDb()}});
const h=(o)=>({headers:{get:(n)=>o[n]??null}});
const call=async(job='upay-reconcile',path='/api/cron/upay-reconcile')=>{const id=(await pg.query('select public.scheduler_call($1,$2) as id',[job,path])).rows[0].id;return (await pg.query('select * from net.sent where id=$1',[id])).rows[0];};

test('migration: enables pg_cron and pg_net, schedules nothing, table closed to anon/authenticated, function closed to everyone but the owner', async () => {
  assert.deepEqual(ext,['create extension if not exists pg_cron;','create extension if not exists pg_net with schema extensions;']);
  assert.doesNotMatch(sql,/cron\.schedule\(/);
  const rls=(await pg.query("select relrowsecurity from pg_class where oid='public.scheduler_tickets'::regclass")).rows[0]; assert.equal(rls.relrowsecurity,true);
  const grants=(await pg.query("select grantee, privilege_type from information_schema.role_table_grants where table_name='scheduler_tickets' and grantee in ('anon','authenticated','service_role') order by 1,2")).rows;
  assert.deepEqual(grants,[{grantee:'service_role',privilege_type:'SELECT'},{grantee:'service_role',privilege_type:'UPDATE'}]);
  for (const role of ['anon','authenticated','service_role']) {
    const r=(await pg.query("select has_function_privilege($1,'public.scheduler_call(text,text,integer)','execute') as x",[role])).rows[0]; assert.equal(r.x,false,role);
  }
  const fn=(await pg.query("select prosecdef, proconfig from pg_proc where proname='scheduler_call'")).rows[0]; assert.equal(fn.prosecdef,true); assert.deepEqual(fn.proconfig,['search_path=""']);
});

test('scheduler_call: POST to this application only, 70 s timeout, a fresh one-time ticket whose hash (not the ticket) is stored', async () => {
  const a=await call(), b=await call();
  assert.equal(a.url,'https://app.magickidsinstitute.com/api/cron/upay-reconcile'); assert.equal(a.timeout_milliseconds,70000); assert.deepEqual(a.body,{});
  assert.deepEqual(Object.keys(a.headers).sort(),['Content-Type','x-scheduler-ticket']);
  const ta=a.headers['x-scheduler-ticket'], tb=b.headers['x-scheduler-ticket']; assert.match(ta,/^[0-9a-f]{64}$/); assert.notEqual(ta,tb);
  const row=(await pg.query('select * from public.scheduler_tickets where request_id=$1',[a.id])).rows[0];
  assert.equal(row.job,'upay-reconcile'); assert.equal(row.used_at,null);
  assert.equal(row.token_hash,createHash('sha256').update(ta).digest('hex')); assert.equal(row.token_hash,lib.schedulerTicketHash(ta));
  assert.equal(JSON.stringify((await pg.query('select * from public.scheduler_tickets')).rows).includes(ta),false);
});

test('scheduler_call: rejects other hosts, other paths, bad job names and bad timeouts; removes tickets older than two days', async () => {
  for (const path of ['https://evil.example/api/cron/x','/api/admin/moxo','/api/cron/','/api/cron/x?y=1','/api/cron/a/b','//evil.example/api/cron/x',null])
    await assert.rejects(()=>pg.query('select public.scheduler_call($1,$2)',['upay-reconcile',path]),/bad path/,String(path));
  for (const job of ['','UPAY','a b',null]) await assert.rejects(()=>pg.query('select public.scheduler_call($1,$2)',[job,'/api/cron/upay-reconcile']),/bad job/,String(job));
  for (const ms of [0,999,300001]) await assert.rejects(()=>pg.query('select public.scheduler_call($1,$2,$3)',['upay-reconcile','/api/cron/upay-reconcile',ms]),/bad timeout/);
  await pg.query("update public.scheduler_tickets set created_at = now() - interval '3 days' where id = (select min(id) from public.scheduler_tickets)");
  const before=Number((await pg.query('select count(*) as n from public.scheduler_tickets')).rows[0].n);
  await call(); assert.equal(Number((await pg.query('select count(*) as n from public.scheduler_tickets')).rows[0].n),before); // one removed, one added
});

test('endpoint check: a ticket works once, only for its job, only for five minutes', async () => {
  const t=(await call()).headers['x-scheduler-ticket'];
  assert.equal(await lib.consumeSchedulerTicket(h({'x-scheduler-ticket':t}),'booking-reminders'),false); // other job
  assert.equal(await lib.consumeSchedulerTicket(h({'x-scheduler-ticket':t}),'upay-reconcile'),true);
  assert.equal(await lib.consumeSchedulerTicket(h({'x-scheduler-ticket':t}),'upay-reconcile'),false);    // replay
  const used=(await pg.query('select used_at from public.scheduler_tickets where token_hash=$1',[lib.schedulerTicketHash(t)])).rows[0]; assert.ok(used.used_at);
  const old=(await call()).headers['x-scheduler-ticket'];
  const later=()=>new Date(Date.now()+lib.SCHEDULER_TICKET.maxAgeMs+60_000);
  assert.equal(await lib.consumeSchedulerTicket(h({'x-scheduler-ticket':old}),'upay-reconcile',{now:later}),false); // too old
  assert.equal(await lib.consumeSchedulerTicket(h({'x-scheduler-ticket':old}),'upay-reconcile'),true);
});

test('endpoint check: missing, malformed or unknown tickets never reach or pass the database; database errors mean no', async () => {
  const calls=[]; const db=()=>fakeDb({calls});
  for (const v of [undefined,'','x','A'.repeat(64),'a'.repeat(63),'a'.repeat(65),"a' or 1=1 --"]) assert.equal(await lib.consumeSchedulerTicket(h({'x-scheduler-ticket':v}),'upay-reconcile',{db}),false,String(v));
  assert.deepEqual(calls,[]);
  assert.equal(await lib.consumeSchedulerTicket(h({'x-scheduler-ticket':'a'.repeat(64)}),'upay-reconcile',{db}),false); assert.deepEqual(calls,['scheduler_tickets']);
  const good=(await call()).headers['x-scheduler-ticket'];
  assert.equal(await lib.consumeSchedulerTicket(h({'x-scheduler-ticket':good}),'upay-reconcile',{db:()=>fakeDb({fail:true})}),false);
  assert.equal(await lib.consumeSchedulerTicket(h({'x-scheduler-ticket':good}),'upay-reconcile',{db:()=>fakeDb({throw:true})}),false);
  assert.equal(await lib.consumeSchedulerTicket(h({authorization:`Bearer ${good}`,'x-reconcile-secret':good}),'upay-reconcile',{db}),false); // only its own header
  assert.equal(await lib.consumeSchedulerTicket(h({'x-scheduler-ticket':good}),'upay-reconcile',{db}),true); // still unused after the failures
});

test('route: the ticket is an additional way in, checked only after the secrets, and nothing else changed', () => {
  const route=fs.readFileSync('app/api/cron/upay-reconcile/route.ts','utf8');
  assert.match(route,/if \(!reconcileAuth\(req\) && !\(await consumeSchedulerTicket\(req, 'upay-reconcile'\)\)\) return NextResponse\.json\(\{ error: 'forbidden' \}, \{ status: 403 \}\);/);
  assert.doesNotMatch(route,/searchParams/);
});
