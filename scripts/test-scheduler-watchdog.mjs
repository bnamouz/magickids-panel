// Scheduler hardening: the real migrations on PostgreSQL (PGlite) with pg_cron/pg_net replaced by stand-in tables,
// and the watchdog logic against the same database. No network, no e-mail.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'fs'; import ts from 'typescript'; import { createRequire } from 'module';
import { PGlite } from '@electric-sql/pglite';
const require=createRequire(import.meta.url);
function compile(file,overrides={}){const m={exports:{}};new Function('require','module','exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)((n)=>overrides[n]??require(n),m,m.exports);return m.exports;}

const first=fs.readFileSync('supabase/migrations/20261211200000_scheduler_tickets.sql','utf8');
const sql=fs.readFileSync('supabase/migrations/20261212210000_scheduler_watchdog.sql','utf8');
const pg=new PGlite();
// As in Supabase: the service role bypasses row level security (the table has RLS on and no policies).
await pg.exec('create role anon; create role authenticated; create role service_role bypassrls;');
// Stand-ins for pg_net and pg_cron: the columns the health function reads.
await pg.exec(`create schema net; create table net._http_response(id bigint primary key, status_code integer, timed_out boolean, error_msg text, content text, created timestamptz default now());
create sequence net.req; create function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb, timeout_milliseconds integer default 5000)
returns bigint language sql as $$ select nextval('net.req') $$;
create schema cron; create table cron.job(jobid bigint generated always as identity primary key, jobname text, active boolean default true);`);
await pg.exec(first.replace(/^create extension .*;$/gm,''));
// What this Supabase project does on its own: default privileges give service_role everything on a new public table
// and every role execute on a new public function.
await pg.exec('grant all on public.scheduler_tickets to service_role;');
await pg.exec(sql);

const JOB='upay-reconcile';
const health=async(job=JOB)=>(await pg.query('select public.scheduler_health($1) as h',[job])).rows[0].h;
const reset=()=>pg.exec('delete from public.scheduler_tickets; delete from net._http_response; delete from cron.job;');
// One scheduled call `min` minutes ago: accepted or not, answered with `status` (null: no answer stored), or timed out.
const run=async(min,{used=true,status=200,timedOut=false,job=JOB}={})=>{
  const id=(await pg.query('select public.scheduler_call($1,$2) as id',[job,'/api/cron/'+job])).rows[0].id;
  await pg.query(`update public.scheduler_tickets set created_at = now() - make_interval(mins => $2), used_at = case when $3 then now() - make_interval(mins => $2) end where request_id = $1`,[id,min,used]);
  if(status!==null||timedOut) await pg.query('insert into net._http_response(id,status_code,timed_out) values ($1,$2,$3)',[id,status,timedOut]);
};
const lib=compile('lib/cron/scheduler-watchdog.ts',{'@/lib/supabase':{getSupabaseAdmin:()=>{throw new Error('real database must not be used');}},'@/lib/therapists/mail':{emailOnce:async()=>{throw new Error('real e-mail must not be used');}}});
const db=()=>({rpc:async(fn,args)=>{assert.equal(fn,'scheduler_health');assert.deepEqual(args,{p_job:JOB});return {data:await health(args.p_job),error:null};}});
const mailer=()=>{const sent=[],seen=new Set();return {sent,email:async(id,to,subject,body)=>{if(seen.has(id))return 'accepted';seen.add(id);sent.push({id,to,subject,body});return 'accepted';}};};

test('migration: schedules nothing; service_role keeps only select and update on the tickets table', async () => {
  assert.doesNotMatch(sql,/cron\.schedule\(|create extension|net\.http_/);
  const grants=(await pg.query("select grantee, privilege_type from information_schema.role_table_grants where table_name='scheduler_tickets' and grantee in ('anon','authenticated','service_role') order by 1,2")).rows;
  assert.deepEqual(grants,[{grantee:'service_role',privilege_type:'SELECT'},{grantee:'service_role',privilege_type:'UPDATE'}]);
  await run(1,{used:false});
  await pg.exec('set role service_role');
  try {
    await assert.rejects(()=>pg.query("insert into public.scheduler_tickets(job, token_hash) values ('upay-reconcile', repeat('a',64))"),/permission denied/);
    await assert.rejects(()=>pg.query('delete from public.scheduler_tickets'),/permission denied/);
    await assert.rejects(()=>pg.query('truncate public.scheduler_tickets'),/permission denied/);
    // What the application does: mark one ticket used and read its id back.
    const u=await pg.query('update public.scheduler_tickets set used_at = now() where used_at is null returning id'); assert.equal(u.rows.length,1);
  } finally { await pg.exec('reset role'); }
});

test('scheduler_health: only the service role may call it; fixed search_path; job names are checked', async () => {
  const x=async(role)=>(await pg.query("select has_function_privilege($1,'public.scheduler_health(text)','execute') as x",[role])).rows[0].x;
  assert.equal(await x('service_role'),true); assert.equal(await x('anon'),false); assert.equal(await x('authenticated'),false);
  const fn=(await pg.query("select prosecdef, proconfig, provolatile from pg_proc where proname='scheduler_health'")).rows[0];
  assert.equal(fn.prosecdef,true); assert.deepEqual(fn.proconfig,['search_path=""']); assert.equal(fn.provolatile,'s');
  for (const job of ['','UPAY','a b',"x' or 1=1 --",null]) await assert.rejects(()=>pg.query('select public.scheduler_health($1)',[job]),/bad job/,String(job));
  // Callable by the service role even where it cannot read the scheduler's own tables (security definer).
  await pg.exec('set role service_role');
  try { assert.equal(typeof (await health()).scheduled,'boolean'); }
  finally { await pg.exec('reset role'); }
});

test('scheduler_health: reports each link of the chain, per job, and exposes no ticket or answer body', async () => {
  await reset();
  assert.deepEqual(await health(),{scheduled:false,ticket_age_s:null,used_age_s:null,ok_age_s:null,last_status:null});
  await pg.exec("insert into cron.job(jobname,active) values ('upay-reconcile',false),('other-job',true)");
  assert.equal((await health()).scheduled,false); // an inactive job, or another job's schedule, does not count
  await pg.exec("update cron.job set active=true where jobname='upay-reconcile'");
  await run(50); await run(40,{status:502}); await run(20,{used:false,status:403}); await run(10,{timedOut:true,status:null}); await run(2,{status:null});
  await run(1,{job:'other-job'}); // another job's success is not this job's success
  const h=await health(); const near=(v,min)=>assert.ok(Math.abs(v-min*60)<=5,`${v} vs ${min} min`);
  assert.equal(h.scheduled,true); near(h.ticket_age_s,2); near(h.used_age_s,2); near(h.ok_age_s,50);
  assert.equal(h.last_status,null); // the newest call has no answer yet
  assert.deepEqual(Object.keys(h).sort(),['last_status','ok_age_s','scheduled','ticket_age_s','used_age_s']);
});

test('assessScheduler: names the first broken link; 30 minutes is the limit', () => {
  const ok={scheduled:true,ticket_age_s:60,used_age_s:60,ok_age_s:60,last_status:200};
  assert.equal(lib.assessScheduler(ok),'ok');
  assert.equal(lib.assessScheduler({...ok,ok_age_s:1800}),'ok');
  assert.equal(lib.assessScheduler({...ok,ok_age_s:1801,last_status:502}),'failing');
  assert.equal(lib.assessScheduler({...ok,scheduled:false}),'not_scheduled');
  assert.equal(lib.assessScheduler({...ok,ticket_age_s:null,used_age_s:null,ok_age_s:null}),'no_runs');
  assert.equal(lib.assessScheduler({...ok,ticket_age_s:4000,used_age_s:4000,ok_age_s:4000}),'no_runs');
  assert.equal(lib.assessScheduler({...ok,used_age_s:null,ok_age_s:null}),'not_accepted');
  assert.equal(lib.assessScheduler({...ok,used_age_s:2400,ok_age_s:2400}),'not_accepted');
  assert.equal(lib.assessScheduler({...ok,ok_age_s:null}),'failing');
  for (const bad of [null,undefined,'x',{},{...ok,scheduled:'yes'},{...ok,ok_age_s:'1'},{...ok,ticket_age_s:undefined},{...ok,last_status:NaN}]) assert.equal(lib.isSchedulerHealth(bad),false);
  assert.equal(lib.isSchedulerHealth(ok),true);
});

test('watchdog: healthy sends nothing; the heartbeat is pinged only when a https URL is configured', async () => {
  await reset(); await pg.exec("insert into cron.job(jobname) values ('upay-reconcile')"); await run(25,{status:502}); await run(5);
  const m=mailer(), pings=[]; const fetchOk=async(url,init)=>{pings.push([url,init.method]);return {ok:true};};
  assert.deepEqual(await lib.runSchedulerWatchdog({db,email:m.email,env:{},fetch:fetchOk}),{healthy:true,reason:'ok',heartbeat:'off'});
  assert.deepEqual(await lib.runSchedulerWatchdog({db,email:m.email,env:{SCHEDULER_HEARTBEAT_URL:'http://plain.example/x'},fetch:fetchOk}),{healthy:true,reason:'ok',heartbeat:'off'});
  assert.deepEqual(pings,[]);
  const out=await lib.runSchedulerWatchdog({db,email:m.email,env:{SCHEDULER_HEARTBEAT_URL:'https://hb.example/ping/abc'},fetch:fetchOk});
  assert.deepEqual(out,{healthy:true,reason:'ok',heartbeat:'sent'}); assert.deepEqual(pings,[['https://hb.example/ping/abc','GET']]);
  assert.equal(JSON.stringify(out).includes('hb.example'),false); // the URL is never returned
  assert.equal((await lib.runSchedulerWatchdog({db,email:m.email,env:{SCHEDULER_HEARTBEAT_URL:'https://hb.example/ping/abc'},fetch:async()=>({ok:false})})).heartbeat,'failed');
  assert.equal((await lib.runSchedulerWatchdog({db,email:m.email,env:{SCHEDULER_HEARTBEAT_URL:'https://hb.example/ping/abc'},fetch:async()=>{throw new Error('down');}})).heartbeat,'failed');
  assert.deepEqual(m.sent,[]);
});

test('watchdog: not healthy sends one e-mail to the owner per six-hour window, never the heartbeat', async () => {
  const m=mailer(); let pinged=false; const env={SCHEDULER_HEARTBEAT_URL:'https://hb.example/ping/abc'}; const f=async()=>{pinged=true;return {ok:true};};
  const at=(iso)=>()=>new Date(iso); const go=(iso)=>lib.runSchedulerWatchdog({db,email:m.email,env,fetch:f,now:at(iso)});
  await reset(); await pg.exec("insert into cron.job(jobname) values ('upay-reconcile')"); await run(45); await run(35,{status:502}); await run(15,{status:502}); await run(5,{status:502});
  assert.deepEqual(await go('2026-12-13T07:05:00Z'),{healthy:false,reason:'failing',alert:'accepted'});
  await go('2026-12-13T07:15:00Z'); await go('2026-12-13T11:55:00Z');
  assert.equal(m.sent.length,1); assert.equal(m.sent[0].id,'scheduler-alert:upay-reconcile:2026-12-13:1');
  assert.equal(m.sent[0].to,'bnamouz@gmail.com'); assert.equal(m.sent[0].subject,lib.WATCHDOG.subject);
  assert.match(m.sent[0].body,/קוד התשובה האחרון: 502/); assert.match(m.sent[0].body,/לכל היותר פעם ב־6 שעות/);
  await go('2026-12-13T12:05:00Z'); assert.equal(m.sent.length,2); assert.equal(m.sent[1].id,'scheduler-alert:upay-reconcile:2026-12-13:2');
  assert.equal(pinged,false);
  // each broken link has its own wording
  await reset(); assert.equal((await go('2026-12-14T00:00:00Z')).reason,'not_scheduled'); assert.match(m.sent.at(-1).body,/התזמון אינו מוגדר או אינו פעיל/);
  await pg.exec("insert into cron.job(jobname) values ('upay-reconcile')"); await run(90);
  assert.equal((await go('2026-12-14T06:00:00Z')).reason,'no_runs'); assert.match(m.sent.at(-1).body,/לא הפעיל את הבדיקה/);
  await run(5,{used:false,status:403});
  assert.equal((await go('2026-12-14T12:00:00Z')).reason,'not_accepted'); assert.match(m.sent.at(-1).body,/השרת לא קיבל אף אחת מהן/);
  for (const s of m.sent) { assert.doesNotMatch(s.body,/[0-9a-f]{64}/); assert.doesNotMatch(s.body,/hb\.example/); }
});

test('watchdog: an unknown state (database error, missing function, malformed answer) sends nothing and is reported', async () => {
  const m=mailer(); const expect={healthy:false,reason:'check_failed',alert:'none'};
  assert.deepEqual(await lib.runSchedulerWatchdog({db:()=>({rpc:async()=>({data:null,error:{message:'function not found'}})}),email:m.email}),expect);
  assert.deepEqual(await lib.runSchedulerWatchdog({db:()=>({rpc:async()=>{throw new Error('network');}}),email:m.email}),expect);
  assert.deepEqual(await lib.runSchedulerWatchdog({db:()=>({rpc:async()=>({data:{scheduled:true},error:null})}),email:m.email}),expect);
  assert.deepEqual(m.sent,[]);
  // the e-mail provider failing does not throw either
  const out=await lib.runSchedulerWatchdog({db:()=>({rpc:async()=>({data:{scheduled:false,ticket_age_s:null,used_age_s:null,ok_age_s:null,last_status:null},error:null})}),email:async()=>{throw new Error('gmail');}});
  assert.deepEqual(out,{healthy:false,reason:'not_scheduled',alert:'unknown'});
});

test('test e-mail: fixed id, destination, subject and body', async () => {
  const m=mailer(); assert.equal(await lib.sendWatchdogTestEmail({email:m.email}),'accepted'); await lib.sendWatchdogTestEmail({email:m.email});
  assert.deepEqual(m.sent,[{id:'scheduler-alert-test:v1',to:'bnamouz@gmail.com',subject:lib.WATCHDOG.testSubject,body:lib.WATCHDOG.testBody}]);
});

test('route, workflow and Vercel cron: authenticated callers only, no request input, daily schedule', () => {
  const route=fs.readFileSync('app/api/cron/scheduler-watchdog/route.ts','utf8');
  assert.match(route,/if \(!reconcileAuth\(req\) && !\(await consumeSchedulerTicket\(req, 'scheduler-watchdog'\)\)\) \{/);
  assert.match(route,/if \(await consumeSchedulerTicket\(req, 'scheduler-watchdog-test'\)\) return NextResponse\.json\(\{ test: await sendWatchdogTestEmail\(\) \}/);
  assert.match(route,/return NextResponse\.json\(\{ error: 'forbidden' \}, \{ status: 403 \}\);/);
  assert.match(route,/status: out\.healthy \? 200 : 503/);
  assert.doesNotMatch(route,/searchParams|req\.json|req\.text|req\.body|formData/);
  const crons=JSON.parse(fs.readFileSync('vercel.json','utf8')).crons;
  assert.deepEqual(crons.filter(c=>c.path==='/api/cron/scheduler-watchdog'),[{path:'/api/cron/scheduler-watchdog',schedule:'0 4 * * *'}]);
  for (const c of crons) assert.match(c.schedule,/^\d+ \d+ \* \* [\d*,-]+$/,c.path); // the plan allows daily crons only
  const wf=fs.readFileSync('.github/workflows/upay-reconcile.yml','utf8');
  assert.match(wf,/x-reconcile-secret: \$SECRET" https:\/\/app\.magickidsinstitute\.com\/api\/cron\/scheduler-watchdog\)/);
  assert.match(wf,/\[ "\$code" = "200" \] \|\| exit 1/);
});
