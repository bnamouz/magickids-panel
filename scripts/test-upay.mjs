// UPAY card payments, phase 1: config gating, hosted-form fields, lookup parsing, the paid/mismatch decision, and the
// database flow (throttle, mark-paid-once, replay guard) against the real migration on PostgreSQL (PGlite). No network.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'fs'; import ts from 'typescript'; import { createRequire } from 'module';
import { PGlite } from '@electric-sql/pglite';
const require=createRequire(import.meta.url);
function compile(file,overrides={}){const m={exports:{}};new Function('require','module','exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)((n)=>overrides[n]??require(n),m,m.exports);return m.exports;}

const KEY='test-only-not-a-real-key-123';
const ENV={UPAY_ENABLED:'1',UPAY_MERCHANT_EMAIL:'magickids@magickidsinstitute.com',UPAY_API_KEY:KEY};
const upay=compile('lib/payments/upay.ts');
const ok=(list)=>({results:[{header:{errorcode:'20001000',errormessage:'LOGIN_OK'},result:{}},{header:{errorcode:'31000000',errormessage:'GETTRANSACTIONS_OK'},result:{mainaction:'TRANSACTIONSINFO',minoraction:'GETTRANSACTIONS',sendertransactions:list}}]});
const tx=(o={})=>({cashierid:'123456789',transferstatus:'S',amount:'1',currency:null,productdescription:'MK-ABCDEFGHJK עסקת ניסיון',...o});
const fakeFetch=(body,{status=200,calls=[]}={})=>Object.assign(async(url,init)=>{calls.push({url,init});return new Response(typeof body==='string'?body:JSON.stringify(body),{status});},{calls});

test('config: off unless UPAY_ENABLED=1 with merchant email and key; username defaults to the merchant email', () => {
  assert.equal(upay.upayConfig({}),null);
  assert.equal(upay.upayConfig({...ENV,UPAY_ENABLED:'0'}),null);
  assert.equal(upay.upayConfig({...ENV,UPAY_API_KEY:' '}),null);
  assert.equal(upay.upayConfig({...ENV,UPAY_MERCHANT_EMAIL:''}),null);
  assert.deepEqual(upay.upayConfig(ENV),{merchantEmail:'magickids@magickidsinstitute.com',apiUsername:'magickids@magickidsinstitute.com',apiKey:KEY});
  assert.equal(upay.upayConfig({...ENV,UPAY_API_USERNAME:'api-user'}).apiUsername,'api-user');
});

test('reference: MK- plus 10 base32 characters, unique', () => {
  const seen=new Set(); for(let i=0;i<2000;i++){const r=upay.newPaymentReference();assert.match(r,/^MK-[A-Z2-7]{10}$/);seen.add(r);} assert.equal(seen.size,2000);
  assert.equal(upay.isPaymentReference('MK-ABCDEFGHJK'),true); for (const bad of ['MK-abcdefghjk','MK-ABCDEFGHJ1','MK-261127-AB12','x',null,undefined]) assert.equal(upay.isPaymentReference(bad),false,String(bad));
});

test('hosted form: exact fields, reference in paymentdetails, no documents, no secret', () => {
  const urls=upay.callbackUrls('https://app.example.test/','MK-ABCDEFGHJK');
  assert.deepEqual(urls,{returnUrl:'https://app.example.test/api/payments/upay/return?ref=MK-ABCDEFGHJK',ipnUrl:'https://app.example.test/api/payments/upay/ipn?ref=MK-ABCDEFGHJK'});
  const f=upay.buildHostedFormFields({reference:'MK-ABCDEFGHJK',amount:1,description:'עסקת ניסיון\nשורה',...urls},upay.upayConfig(ENV));
  assert.deepEqual(f,{email:'magickids@magickidsinstitute.com',amount:'1',returnurl:urls.returnUrl,ipnurl:urls.ipnUrl,paymentdetails:'MK-ABCDEFGHJK עסקת ניסיון שורה',maxpayments:'1',livesystem:'1',commissionreduction:'',createinvoiceandreceipt:'0',createinvoice:'0',createreceipt:'0',refername:'UPAY',lang:'HE',currency:'NIS'});
  assert.equal(JSON.stringify(f).includes(KEY),false);
  assert.equal(upay.formatAmount(1.5),'1.50'); assert.throws(()=>upay.formatAmount(0)); assert.throws(()=>upay.formatAmount(NaN));
  assert.throws(()=>upay.buildHostedFormFields({reference:'bad',amount:1,description:'',...urls},upay.upayConfig(ENV)),/invalid_reference/);
});

test('lookup: LOGIN + GETTRANSACTIONS batch, form-encoded, filtered by reference; parses sendertransactions strictly', async () => {
  const f=fakeFetch(ok([tx()]));
  const r=await upay.verifyByReference('MK-ABCDEFGHJK',{fetchImpl:f,env:ENV});
  assert.equal(r.ok,true); assert.deepEqual(r.transactions,[{cashierid:'123456789',transferstatus:'S',amount:1,currency:null,productdescription:'MK-ABCDEFGHJK עסקת ניסיון'}]);
  const {url,init}=f.calls[0]; assert.equal(url,'https://app.upay.co.il/API6/clientsecure/json.php'); assert.equal(init.method,'POST');
  assert.equal(init.headers['content-type'],'application/x-www-form-urlencoded');
  const msgs=JSON.parse(new URLSearchParams(init.body).get('msgs'));
  assert.deepEqual(msgs[0].request,{mainaction:'CONNECTION',minoraction:'LOGIN',encoding:'json',parameters:{email:'magickids@magickidsinstitute.com',key:KEY}});
  assert.deepEqual(msgs[1].request,{mainaction:'TRANSACTIONSINFO',minoraction:'GETTRANSACTIONS',encoding:'json',parameters:{paymentdetails:'MK-ABCDEFGHJK'}});
  assert.deepEqual(msgs[0].header,{refername:'UPAY',livesystem:1,language:'HE'});
  assert.equal(JSON.stringify(r).includes(KEY),false); // the key never comes back in a result
});

test('lookup errors: not configured, login denied, lookup error, bad JSON, HTTP error, timeout, malformed transaction', async () => {
  assert.deepEqual(await upay.verifyByReference('MK-ABCDEFGHJK',{fetchImpl:fakeFetch(ok([])),env:{}}),{ok:false,error:'not_configured'});
  const denied={results:[{header:{errorcode:'130',errormessage:'PERMISSION_DENIED'}},{header:{errorcode:'130'}}]};
  assert.deepEqual(await upay.verifyByReference('MK-ABCDEFGHJK',{fetchImpl:fakeFetch(denied),env:ENV}),{ok:false,error:'login_failed'});
  const bad={results:[{header:{errorcode:'20001000'}},{header:{errorcode:'1030'}}]};
  assert.deepEqual(await upay.verifyByReference('MK-ABCDEFGHJK',{fetchImpl:fakeFetch(bad),env:ENV}),{ok:false,error:'lookup_failed'});
  assert.deepEqual(await upay.verifyByReference('MK-ABCDEFGHJK',{fetchImpl:fakeFetch('<html>'),env:ENV}),{ok:false,error:'bad_response'});
  assert.deepEqual(await upay.verifyByReference('MK-ABCDEFGHJK',{fetchImpl:fakeFetch({}),env:ENV}),{ok:false,error:'bad_response'});
  assert.deepEqual(await upay.verifyByReference('MK-ABCDEFGHJK',{fetchImpl:fakeFetch(ok([]),{status:500}),env:ENV}),{ok:false,error:'http_error'});
  const slow=async(_u,init)=>new Promise((_,rej)=>init.signal.addEventListener('abort',()=>rej(init.signal.reason)));
  assert.deepEqual(await upay.verifyByReference('MK-ABCDEFGHJK',{fetchImpl:slow,env:ENV,timeoutMs:20}),{ok:false,error:'timeout'});
  assert.deepEqual(await upay.verifyByReference('MK-ABCDEFGHJK',{fetchImpl:async()=>{throw new TypeError('fetch failed');},env:ENV}),{ok:false,error:'network'});
  assert.deepEqual(await upay.verifyByReference('MK-ABCDEFGHJK',{fetchImpl:fakeFetch(ok([{cashierid:'abc',amount:'1'}])),env:ENV}),{ok:false,error:'bad_response'});
  assert.deepEqual(await upay.verifyByReference('MK-ABCDEFGHJK',{fetchImpl:fakeFetch(ok('x')),env:ENV}),{ok:false,error:'bad_response'});
  const empty=await upay.verifyByReference('MK-ABCDEFGHJK',{fetchImpl:fakeFetch({results:[{header:{errorcode:'20001000'}},{header:{errorcode:'31000000'},result:{}}]}),env:ENV});
  assert.equal(empty.ok,true); assert.deepEqual(empty.transactions,[]); // success code without a list = no match yet
  assert.deepEqual(await upay.verifyByReference('not-a-ref',{fetchImpl:fakeFetch(ok([])),env:ENV}),{ok:false,error:'lookup_failed'});
});

test('decision: paid only with exactly one S transaction carrying the reference and the expected amount', () => {
  const row={reference:'MK-ABCDEFGHJK',expected_amount:'1.00',purpose:'test'};
  assert.equal(upay.decidePayment(row,[tx()]).status,'paid');
  assert.equal(upay.decidePayment(row,[tx({currency:'NIS'})]).status,'paid'); assert.equal(upay.decidePayment(row,[tx({currency:'ILS'})]).status,'paid');
  assert.deepEqual(upay.decidePayment(row,[]),{status:'pending',reason:'no_transaction'});
  assert.deepEqual(upay.decidePayment(row,[tx({productdescription:'MK-ZZZZZZZZZZ other'})]),{status:'pending',reason:'no_transaction'});
  assert.deepEqual(upay.decidePayment(row,[tx({transferstatus:'P'})]),{status:'pending',reason:'not_final'});
  assert.deepEqual(upay.decidePayment(row,[tx({transferstatus:'A'})]),{status:'pending',reason:'not_final'}); // A is not treated as paid
  assert.equal(upay.decidePayment(row,[tx({transferstatus:'R'})]).status,'failed');
  assert.equal(upay.decidePayment(row,[tx({transferstatus:'R'}),tx({cashierid:'2',transferstatus:'S'})]).status,'paid'); // declined, then paid
  assert.equal(upay.decidePayment(row,[tx({amount:0.5})]).reason,'amount'); assert.equal(upay.decidePayment(row,[tx({amount:null})]).reason,'amount');
  assert.equal(upay.decidePayment(row,[tx({amount:100})]).reason,'amount');
  assert.equal(upay.decidePayment(row,[tx({currency:'USD'})]).reason,'currency');
  assert.deepEqual(upay.NULL_CURRENCY_ACCEPTED_FOR,['test']);
  assert.equal(upay.decidePayment({...row,purpose:'test'},[tx()]).status,'paid');
  for (const purpose of ['adhd_payment','prescription_renewal',undefined]) assert.equal(upay.decidePayment({...row,purpose},[tx()]).reason,'currency_unknown',String(purpose));
  assert.equal(upay.decidePayment({...row,purpose:'adhd_payment'},[tx({currency:'NIS'})]).status,'paid');
  assert.equal(upay.decidePayment(row,[tx(),tx({cashierid:'987'})]).reason,'multiple_paid');
});

test('sanitize: drops secret-like keys and keeps only the last 4 digits of card-like numbers', () => {
  const s=upay.sanitizeUpay({key:'k',sessionid:'s',cardnumber:'4580123412341234',cvv:'123',note:'card 4580 1234 1234 1234 ok',nested:{password:'p',transactionid:'123456789'}});
  assert.deepEqual(s,{note:'card ****1234 ok',nested:{transactionid:'123456789'}});
});

// ---- database flow on the real migration ----
const pg=new PGlite();
await pg.exec('create role anon; create role authenticated; create role service_role;');
await pg.exec(fs.readFileSync('supabase/migrations/20261129120000_upay_payments.sql','utf8'));
const enc=(v)=>v!==null&&typeof v==='object'?JSON.stringify(v):v;
const db={from(table){let cols='*',single=false,filters=[],order='',limit='',updates=null,insert=null;
  const q={select(v='*'){cols=v;return q;},insert(v){insert=v;return q;},update(v){updates=v;return q;},eq(k,v){filters.push([k,'=',v]);return q;},in(k,v){filters.push([k,'in',v]);return q;},
    order(k,o){order=` order by ${k} ${o?.ascending===false?'desc':'asc'}`;return q;},limit(n){limit=` limit ${Number(n)}`;return q;},single(){single=true;return q;},maybeSingle(){single=true;return q;},
    then(res,rej){return (async()=>{try{const p=[];const P=(v)=>{p.push(enc(v));return '$'+p.length;};
      const where=filters.map(([k,op,v])=>op==='in'?`${k} in (${v.map(P).join(',')})`:`${k}=${P(v)}`).join(' and ');
      let sql;
      if(insert){const ks=Object.keys(insert);sql=`insert into ${table} (${ks.join(',')}) values (${ks.map((k)=>P(insert[k])).join(',')}) returning ${cols}`;}
      else if(updates){sql=`update ${table} set ${Object.entries(updates).map(([k,v])=>`${k}=${P(v)}`).join(',')}${where?' where '+where:''} returning ${cols}`;}
      else sql=`select ${cols} from ${table}${where?' where '+where:''}${order}${limit}`;
      const r=await pg.query(sql,p);const rows=r.rows.map((row)=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,v instanceof Date?v.toISOString():v])));
      return {data:single?rows[0]??null:rows,error:null};}catch(error){return {data:null,error:{code:error.code,message:'db'}};}})().then(res,rej);}};return q;}};
let lookupFetch=fakeFetch(ok([]));
const upayWithFetch={...upay,verifyByReference:(ref,o)=>upay.verifyByReference(ref,{...o,env:ENV,fetchImpl:o?.fetchImpl??lookupFetch})};
for (const [k,v] of Object.entries(ENV)) process.env[k]=v;
const svc=compile('lib/payments/upay-service.ts',{'@/lib/supabase':{getSupabaseAdmin:()=>db},'@/lib/payments/upay':upayWithFetch});
const get=async(ref)=>(await pg.query('select * from upay_payments where reference=$1',[ref])).rows[0];
const later=(row,ms=11000)=>new Date(new Date(row.last_verify_at??Date.now()).getTime()+ms);

test('migration: constraints, RLS on, nothing granted to anon/authenticated', async () => {
  await assert.rejects(()=>pg.query("insert into upay_payments(reference,purpose,expected_amount) values('bad','test',1)"));
  await assert.rejects(()=>pg.query("insert into upay_payments(reference,purpose,expected_amount) values('MK-AAAAAAAAAA','other',1)"));
  await assert.rejects(()=>pg.query("insert into upay_payments(reference,purpose,expected_amount,status) values('MK-AAAAAAAAAA','test',1,'paid')")); // paid needs a cashierid
  const rls=(await pg.query("select relrowsecurity from pg_class where relname='upay_payments'")).rows[0].relrowsecurity; assert.equal(rls,true);
  assert.equal((await pg.query("select count(*)::int n from pg_policies where tablename='upay_payments'")).rows[0].n,0);
  const grants=(await pg.query("select grantee from information_schema.role_table_grants where table_name='upay_payments' and grantee in ('anon','authenticated')")).rows; assert.deepEqual(grants,[]);
});

test('flow: create → return with ref → verified paid once; replays and IPN afterwards change nothing', async () => {
  const c=await svc.createPayment({purpose:'test',amount:1,description:'עסקת ניסיון',createdBy:null,baseUrl:'https://app.example.test'});
  const ref=c.row.reference; assert.equal(c.action,'https://app.upay.co.il/API6/clientsecure/redirectpage.php'); assert.ok(c.fields.paymentdetails.startsWith(ref)); assert.equal(c.fields.returnurl,`https://app.example.test/api/payments/upay/return?ref=${ref}`);
  lookupFetch=fakeFetch(ok([tx({productdescription:`${ref} עסקת ניסיון`,cashierid:'555001'})]));
  const r=await svc.handleCallback('return',{method:'GET',contentType:null,params:{ref,transactionid:'555001',cardnumber:'4580123412341234',status:'ok'}});
  assert.equal(r.outcome,'paid'); let row=await get(ref);
  assert.equal(row.status,'paid'); assert.equal(row.upay_cashierid,'555001'); assert.equal(row.upay_transfer_status,'S'); assert.ok(row.paid_at); assert.equal(row.verify_attempts,1);
  assert.deepEqual(row.raw_return.param_names,['ref','transactionid','cardnumber','status']); assert.deepEqual(row.raw_return.values,{ref,transactionid:'555001',status:'ok'}); assert.equal(JSON.stringify(row).includes('4580123412341234'),false); // card number: name only
  assert.equal(row.raw_lookup.observed_currency,null); assert.equal(svc.adminSummary(row).observed_currency,'null');
  assert.equal(JSON.stringify(row).includes(KEY),false);
  const calls=lookupFetch.calls.length; const paidAt=row.paid_at.toISOString();
  const again=await svc.handleCallback('ipn',{method:'POST',contentType:'application/x-www-form-urlencoded',params:svc.collectParams(new URLSearchParams(`ref=${ref}`),'transactionid=555001&ref=MK-ZZZZZZZZZZ','application/x-www-form-urlencoded')});
  assert.equal(again.outcome,'already_final'); assert.equal(lookupFetch.calls.length,calls); // no UPAY call once paid
  row=await get(ref); assert.equal(row.raw_ipn.count,1); assert.equal(row.raw_ipn.values.ref,ref); assert.equal(row.raw_ipn.values.transactionid,'555001'); assert.equal(row.paid_at.toISOString(),paidAt); assert.equal(row.status,'paid');
  const s=svc.adminSummary(row); assert.equal(s.ipn_received,true); assert.deepEqual(s.ipn_param_names.sort(),['ref','transactionid']); assert.equal(s.status,'paid');
});

test('replay: a UPAY transaction already credited to one row cannot pay another (unique cashierid → mismatch)', async () => {
  const a=(await svc.createPayment({purpose:'test',amount:1,description:'x',createdBy:null,baseUrl:'https://app.example.test'})).row;
  const b=(await svc.createPayment({purpose:'test',amount:1,description:'x',createdBy:null,baseUrl:'https://app.example.test'})).row;
  lookupFetch=fakeFetch(ok([tx({productdescription:`${a.reference} ${b.reference}`,cashierid:'777001'})]));
  assert.equal((await svc.handleCallback('return',{method:'GET',contentType:null,params:{ref:a.reference}})).outcome,'paid');
  const r=await svc.handleCallback('return',{method:'GET',contentType:null,params:{ref:b.reference}});
  assert.equal(r.outcome,'mismatch'); const row=await get(b.reference); assert.equal(row.status,'mismatch'); assert.equal(row.raw_lookup.decision.reason,'cashier_reused'); assert.equal(row.upay_cashierid,null);
});

test('throttle: at most one UPAY lookup per reference per 10 s, capped attempts, concurrent callbacks call UPAY once', async () => {
  const row0=(await svc.createPayment({purpose:'test',amount:1,description:'x',createdBy:null,baseUrl:'https://app.example.test'})).row;
  lookupFetch=fakeFetch(ok([]));
  const now=new Date();
  const both=await Promise.all([svc.verifyPayment(row0,{now}),svc.verifyPayment(row0,{now})]);
  assert.deepEqual(both.map((x)=>x.outcome).sort(),['pending','throttled']); assert.equal(lookupFetch.calls.length,1);
  let row=await get(row0.reference); assert.equal(row.status,'created'); assert.equal(row.verify_attempts,1);
  assert.equal((await svc.verifyPayment(row,{now:new Date(now.getTime()+5000)})).outcome,'throttled'); assert.equal(lookupFetch.calls.length,1);
  assert.equal((await svc.verifyPayment(row,{now:later(row)})).outcome,'pending'); assert.equal(lookupFetch.calls.length,2);
  await pg.query('update upay_payments set verify_attempts=$1, last_verify_at=null where id=$2',[svc.VERIFY_MAX_ATTEMPTS,row0.id]);
  row=await get(row0.reference); assert.equal((await svc.verifyPayment(row)).outcome,'attempts_exhausted'); assert.equal(lookupFetch.calls.length,2);
});

test('amount tampering and declines: mismatch for the wrong amount; failed then paid on retry', async () => {
  const m=(await svc.createPayment({purpose:'test',amount:1,description:'x',createdBy:null,baseUrl:'https://app.example.test'})).row;
  lookupFetch=fakeFetch(ok([tx({productdescription:m.reference,amount:'0.10',cashierid:'888001'})]));
  assert.equal((await svc.verifyPayment(m)).outcome,'mismatch'); let row=await get(m.reference); assert.equal(row.status,'mismatch'); assert.equal(row.raw_lookup.decision.reason,'amount');
  assert.equal((await svc.verifyPayment(row,{now:later(row)})).outcome,'already_final'); // mismatch waits for a person
  const f=(await svc.createPayment({purpose:'test',amount:1,description:'x',createdBy:null,baseUrl:'https://app.example.test'})).row;
  lookupFetch=fakeFetch(ok([tx({productdescription:f.reference,transferstatus:'R',cashierid:'888002'})]));
  assert.equal((await svc.verifyPayment(f)).outcome,'failed'); row=await get(f.reference); assert.equal(row.status,'failed'); assert.equal(row.upay_transfer_status,'R');
  lookupFetch=fakeFetch(ok([tx({productdescription:f.reference,transferstatus:'R',cashierid:'888002'}),tx({productdescription:f.reference,cashierid:'888003'})]));
  assert.equal((await svc.verifyPayment(row,{now:later(row)})).outcome,'paid'); assert.equal((await get(f.reference)).upay_cashierid,'888003');
});

test('callbacks: unknown or missing references do nothing; UPAY id alone only finds an already verified row; errors are recorded', async () => {
  const before=lookupFetch.calls.length;
  assert.equal((await svc.handleCallback('ipn',{method:'GET',contentType:null,params:{}})).outcome,'unknown_reference');
  assert.equal((await svc.handleCallback('ipn',{method:'GET',contentType:null,params:{ref:'MK-QQQQQQQQQQ'}})).outcome,'unknown_reference');
  assert.equal((await svc.handleCallback('ipn',{method:'GET',contentType:null,params:{transactionid:'999999'}})).outcome,'unknown_reference');
  assert.equal(lookupFetch.calls.length,before); // no UPAY call for unknown rows
  assert.equal((await svc.handleCallback('ipn',{method:'GET',contentType:null,params:{transactionid:'555001'}})).outcome,'already_final');
  const e=(await svc.createPayment({purpose:'test',amount:1,description:'x',createdBy:null,baseUrl:'https://app.example.test'})).row;
  // Reference echoed inside another parameter (if UPAY drops our query string).
  lookupFetch=fakeFetch('oops',{status:502});
  assert.equal((await svc.handleCallback('return',{method:'GET',contentType:null,params:{paymentdetails:`${e.reference} עסקת ניסיון`}})).outcome,'lookup_error');
  const row=await get(e.reference); assert.equal(row.status,'created'); assert.equal(row.raw_lookup.error,'http_error'); assert.equal(row.raw_return.count,1);
  await assert.rejects(()=>svc.createPayment({purpose:'test',amount:1,description:'x',createdBy:null,baseUrl:'http://evil.example'}),/invalid_base_url/);
});

test('collectParams: query wins over body, JSON and form bodies, size caps', () => {
  assert.deepEqual(svc.collectParams(new URLSearchParams('ref=MK-ABCDEFGHJK'),'{"ref":"MK-ZZZZZZZZZZ","transactionid":12}','application/json'),{ref:'MK-ABCDEFGHJK',transactionid:'12'});
  assert.deepEqual(svc.collectParams(new URLSearchParams(''),'a=1&b=2',null),{a:'1',b:'2'});
  assert.deepEqual(svc.collectParams(new URLSearchParams(''),'{not json',"application/json"),{}); // no raw _body
  assert.equal(svc.collectParams(new URLSearchParams(''),'x='+'9'.repeat(5000),null).x.length,1000);
});

test('not configured: no lookup and no row can be created', async () => {
  const saved=process.env.UPAY_ENABLED; process.env.UPAY_ENABLED='0';
  try {
    await assert.rejects(()=>svc.createPayment({purpose:'test',amount:1,description:'x',createdBy:null,baseUrl:'https://app.example.test'}),/not_configured/);
    const row=(await pg.query("select * from upay_payments where status='created' limit 1")).rows[0];
    assert.equal((await svc.verifyPayment({...row,last_verify_at:null})).outcome,'not_configured');
  } finally { process.env.UPAY_ENABLED=saved; }
});

test('routes and admin gating (source checks)', () => {
  const admin=fs.readFileSync('app/api/admin/upay/test/route.ts','utf8');
  assert.match(admin,/s\?\.role === 'admin'/); assert.match(admin,/req\.headers\.get\('origin'\) !== req\.nextUrl\.origin/); assert.match(admin,/const TEST_AMOUNT = 1;/);
  assert.match(fs.readFileSync('app/admin/upay-test/page.tsx','utf8'),/staff\.role !== 'admin'/);
  const ipn=fs.readFileSync('app/api/payments/upay/ipn/route.ts','utf8'); assert.match(ipn,/export const GET = handle;/); assert.match(ipn,/export const POST = handle;/); assert.match(ipn,/status: 200/);
  const ret=fs.readFileSync('app/api/payments/upay/return/route.ts','utf8'); assert.match(ret,/NextResponse\.redirect\(/);
  const lib=fs.readFileSync('lib/payments/upay.ts','utf8'); assert.equal(/console\./.test(lib)||/console\./.test(fs.readFileSync('lib/payments/upay-service.ts','utf8')),false); // nothing logged
});

test('strict callback storage: nested secrets, numeric PAN, camelCase tokens, oversized values', async () => {
  const body=JSON.stringify({ref:'MK-ZZZZZZZZZZ',result:{session:'S1',details:{cardExpiry:'12/29',cvv:'123'},key:KEY},cardnumber:4580123412341234,
    accessToken:'TOK-SECRET',apiKey:'AK-SECRET',CVV:'321',Expiry:'11/30',transactionid:4580123412341234,amount:1,errormessage:'x'.repeat(5000),list:[{token:'T'}],status:'ok '+'4580-1234-1234-1234'});
  const params=svc.collectParams(new URLSearchParams('ref=MK-ABCDEFGHJK&data='+encodeURIComponent('{"cvv":"999","key":"QK"}')),body,'application/json');
  assert.equal(params.ref,'MK-ABCDEFGHJK'); assert.equal(params.result,''); assert.equal(params.list,''); // nested: name only, never stringified
  const rec=svc.callbackRecord(0,{method:'POST',contentType:'application/json',params},new Date());
  assert.deepEqual(rec.param_names,['ref','data','result','cardnumber','accessToken','apiKey','CVV','Expiry','transactionid','amount','errormessage','list','status']);
  assert.deepEqual(Object.keys(rec.values).sort(),['amount','errormessage','ref','status','transactionid']);
  assert.equal(rec.values.transactionid,'****1234'); assert.equal(rec.values.status,'ok ****1234'); assert.equal(rec.values.errormessage.length,200);
  const js=JSON.stringify(rec);
  for (const bad of [KEY,'S1','12/29','"123"','321','11/30','TOK-SECRET','AK-SECRET','"T"','999','QK','4580123412341234','1234-1234']) assert.equal(js.includes(bad),false,bad);
  const many=Object.fromEntries(Array.from({length:100},(_,i)=>['p'+i+'x'.repeat(200),'v']));
  const big=svc.collectParams(new URLSearchParams(Object.entries(many)),'',null); assert.equal(Object.keys(big).length,0); // names over 80 chars are dropped
  const capped=svc.callbackRecord(0,{method:'GET',contentType:null,params:Object.fromEntries(Array.from({length:100},(_,i)=>['p'+i,'v']))},new Date()); assert.equal(capped.param_names.length,60); assert.deepEqual(capped.values,{});
});

test('raw_lookup keeps only the explicit transaction fields', async () => {
  const r0=(await svc.createPayment({purpose:'test',amount:1,description:'x',createdBy:null,baseUrl:'https://app.example.test'})).row;
  lookupFetch=fakeFetch(ok([{...tx({productdescription:`${r0.reference} 4580123412341234`,cashierid:'999201',transferstatus:'P'}),cardnumber:'4580123412341234',cardexpiry:'12/29',sessionid:'SID',extra:{key:KEY}}]));
  await svc.verifyPayment(r0); const row=await get(r0.reference);
  assert.deepEqual(Object.keys(row.raw_lookup.transactions[0]).sort(),['amount','cashierid','currency','productdescription','transferstatus']);
  const js=JSON.stringify(row.raw_lookup); for (const bad of ['4580123412341234','12/29','SID',KEY]) assert.equal(js.includes(bad),false,bad);
});

test('separate budgets: anonymous callbacks exhaust their attempts, the trusted admin re-check still marks paid', async () => {
  assert.deepEqual([0,9,10,19,20,29].map((n)=>svc.verifyInterval(n)),[10000,10000,60000,60000,300000,300000]); assert.equal(svc.verifyInterval(29,true),10000);
  const r0=(await svc.createPayment({purpose:'test',amount:1,description:'x',createdBy:null,baseUrl:'https://app.example.test'})).row;
  lookupFetch=fakeFetch(ok([])); let t=new Date();
  for (let i=0;i<svc.VERIFY_MAX_ATTEMPTS;i++) { const row=await get(r0.reference); const v=await svc.handleCallback('ipn',{method:'GET',contentType:null,params:{ref:r0.reference}},{now:t}); assert.equal(v.outcome,'pending',`attempt ${i}`); t=new Date(t.getTime()+svc.verifyInterval(row.verify_attempts+1)+1000); }
  assert.equal(lookupFetch.calls.length,svc.VERIFY_MAX_ATTEMPTS);
  assert.equal((await svc.handleCallback('return',{method:'GET',contentType:null,params:{ref:r0.reference}},{now:t})).outcome,'attempts_exhausted');
  lookupFetch=fakeFetch(ok([tx({productdescription:r0.reference,cashierid:'999101'})]));
  let row=await get(r0.reference);
  assert.equal((await svc.verifyPayment(row,{now:new Date(new Date(row.last_verify_at).getTime()+5000),force:true})).outcome,'throttled'); // still 10 s apart
  assert.equal((await svc.verifyPayment(row,{now:t,force:true})).outcome,'paid');
  row=await get(r0.reference); assert.equal(row.status,'paid'); assert.equal(row.upay_cashierid,'999101');
  const admin=fs.readFileSync('app/api/admin/upay/test/route.ts','utf8'); assert.match(admin,/verifyPayment\(row, \{ force: true \}\)/);
  assert.doesNotMatch(fs.readFileSync('lib/payments/upay-service.ts','utf8').match(/export async function handleCallback[\s\S]*?\n}\n/)[0],/force/);
});

test('IPN body: streamed with a hard 16 KB cap, no Content-Length trust, always 200', async () => {
  const route=compile('app/api/payments/upay/ipn/route.ts',{'next/server':{},'@/lib/payments/upay-service':{collectParams:svc.collectParams,handleCallback:async(_s,m)=>{seen.push(m.params);return {outcome:'x'};}}});
  const seen=[];
  const mk=(body,headers={})=>{const r=new Request('https://app.example.test/api/payments/upay/ipn?ref=MK-ABCDEFGHJK',{method:'POST',body,headers,duplex:'half'});r.nextUrl=new URL(r.url);return r;};
  let res=await route.POST(mk('transactionid=1&amount=1',{'content-type':'application/x-www-form-urlencoded'})); assert.equal(res.status,200); assert.equal(await res.text(),'OK');
  assert.deepEqual(seen.pop(),{ref:'MK-ABCDEFGHJK',transactionid:'1',amount:'1'});
  let pulled=0; const stream=new ReadableStream({pull(c){pulled++; if(pulled>100) return c.close(); c.enqueue(new TextEncoder().encode('a='+'x'.repeat(8000)+'&'));}});
  res=await route.POST(mk(stream,{'content-type':'application/x-www-form-urlencoded','content-length':'10'})); assert.equal(res.status,200);
  assert.deepEqual(seen.pop(),{ref:'MK-ABCDEFGHJK'}); assert.ok(pulled<=4,`pulled ${pulled}`); // stopped reading early, body ignored
  res=await route.GET(mk(undefined)); assert.equal(res.status,200);
});

test('migration grants the service role explicitly', () => {
  assert.match(fs.readFileSync('supabase/migrations/20261129120000_upay_payments.sql','utf8'),/grant select, insert, update, delete on table public\.upay_payments to service_role;/);
});
