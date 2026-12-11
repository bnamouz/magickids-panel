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

test('stage 3 null-currency permission is distinct from the existing ADHD permission', () => {
  for (const purpose of ['payment_link', 'prescription_renewal']) {
    assert.equal(upay.nullCurrencyAccepted(purpose, {}), false);
    assert.equal(upay.nullCurrencyAccepted(purpose, { UPAY_ACCEPT_NULL_CURRENCY: '1' }), false);
    assert.equal(upay.nullCurrencyAccepted(purpose, { UPAY_STAGE3_ACCEPT_NULL_CURRENCY: '1' }), true);
  }
  assert.equal(upay.nullCurrencyAccepted('adhd_payment', { UPAY_STAGE3_ACCEPT_NULL_CURRENCY: '1' }), false);
  assert.equal(upay.nullCurrencyAccepted('adhd_payment', { UPAY_ACCEPT_NULL_CURRENCY: '1' }), true);
  assert.equal(upay.nullCurrencyAccepted('test', {}), true);
});

// ---- database flow on the real migration ----
const pg=new PGlite();
await pg.exec('create role anon; create role authenticated; create role service_role;');
await pg.exec(fs.readFileSync('supabase/migrations/20261129120000_upay_payments.sql','utf8'));
const enc=(v)=>v!==null&&typeof v==='object'?JSON.stringify(v):v;
const db={async rpc(fn,args){try{const ks=Object.keys(args);const r=await pg.query(`select ${fn}(${ks.map((k,i)=>`${k}=>$${i+1}`).join(',')}) as r`,ks.map((k)=>args[k]));return {data:r.rows[0].r,error:null};}catch(error){return {data:null,error:{code:error.code,message:'db'}};}},
  from(table){let cols='*',single=false,filters=[],order='',limit='',updates=null,insert=null,del=false,head=false,count=false;
  const q={select(v='*',o){cols=v;if(o?.head)head=true;if(o?.count)count=true;return q;},insert(v){insert=v;return q;},update(v){updates=v;return q;},delete(){del=true;return q;},
    eq(k,v){filters.push([k,'=',v]);return q;},in(k,v){filters.push([k,'in',v]);return q;},gt(k,v){filters.push([k,'>',v]);return q;},lt(k,v){filters.push([k,'<',v]);return q;},
    is(k,v){filters.push([k,'is',v]);return q;},not(k,op,v){filters.push([k,'not '+op,v]);return q;},
    order(k,o){order+=`${order?',':' order by'} ${k} ${o?.ascending===false?'desc':'asc'}${o?.nullsFirst?' nulls first':''}`;return q;},limit(n){limit=` limit ${Number(n)}`;return q;},single(){single=true;return q;},maybeSingle(){single=true;return q;},
    then(res,rej){return (async()=>{try{const p=[];const P=(v)=>{p.push(enc(v));return '$'+p.length;};
      const where=filters.map(([k,op,v])=>op==='in'?(v.length?`${k} in (${v.map(P).join(',')})`:'false'):op==='is'?`${k} is null`:op==='not is'?`${k} is not null`:op==='not in'?`${k} not in (${String(v).replace(/[()]/g,'').split(',').map(P).join(',')})`:`${k}${op}${P(v)}`).join(' and ');
      let sql;
      if(insert){const ks=Object.keys(insert);sql=`insert into ${table} (${ks.join(',')}) values (${ks.map((k)=>P(insert[k])).join(',')}) returning ${cols}`;}
      else if(updates){sql=`update ${table} set ${Object.entries(updates).map(([k,v])=>`${k}=${P(v)}`).join(',')}${where?' where '+where:''} returning ${cols}`;}
      else if(del){sql=`delete from ${table}${where?' where '+where:''} returning *`;}
      else if(head&&count){const r=await pg.query(`select count(*)::int n from ${table}${where?' where '+where:''}`,p);return {data:null,count:r.rows[0].n,error:null};}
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
  const route=compile('app/api/payments/upay/ipn/route.ts',{'next/server':{},'@/lib/payments/adhd-card':{afterCallback:async()=>null},'@/lib/payments/stage3':{settleStage3:async()=>null},'@/lib/store/settle':{settleStore:async()=>null},'@/lib/payments/upay-service':{collectParams:svc.collectParams,handleCallback:async(_s,m)=>{seen.push(m.params);return {outcome:'x'};}}});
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


// ================= stage 2: parent card payments for ADHD prepayments =================
const base=fs.readFileSync('supabase/migrations/20261018120000_adhd_payment_requests.sql','utf8').split('insert into storage.buckets')[0];
await pg.exec("create table audit_log (id bigserial primary key, actor_id uuid, actor_type text not null check (actor_type in ('user','system','parent','teacher','external')), action text, entity_type text, entity_id uuid, metadata jsonb, created_at timestamptz default now());");
await pg.exec(base);
await pg.exec(fs.readFileSync('supabase/migrations/20261130090000_adhd_card_payments.sql','utf8'));
await pg.exec(fs.readFileSync('supabase/migrations/20261206160000_adhd_payment_moxo_stages.sql','utf8'));
const SECRET='x'.repeat(40); process.env.BOOKING_HASH_SECRET=SECRET;
await pg.exec("create table clinic_notifications (id text primary key, state text not null default 'pending' check(state in ('pending','sending','accepted','failed','unknown')), provider_id text, updated_at timestamptz not null default now());");
// notifyOnce stand-in with the real outbox semantics (claim pending/failed once); 'crash' simulates the process dying.
const sent=[]; let notifyResult='accepted'; let crash=null;
const notify={notifyOnce:async(id,phone,message)=>{
  if(crash==='before_send') throw new Error('crash');
  await pg.query("insert into clinic_notifications(id) values($1) on conflict do nothing",[id]);
  const c=await pg.query("update clinic_notifications set state='sending' where id=$1 and state in ('pending','failed') returning id",[id]);
  if(!c.rows.length) return (await pg.query("select state from clinic_notifications where id=$1",[id])).rows[0].state;
  if(crash==='while_sending') throw new Error('crash');
  sent.push({id,phone,message});await new Promise((r)=>setTimeout(r,5));
  const st=notifyResult==='accepted'||notifyResult==='failed'||notifyResult==='unknown'?notifyResult:'failed';
  await pg.query("update clinic_notifications set state=$2 where id=$1",[id,st]);
  if(crash==='after_accept') throw new Error('crash');
  return notifyResult;}};
const tokens=compile('lib/booking/payment-tokens.ts');
const approval=compile('lib/booking/adhd-approval.ts',{'@/lib/supabase':{getSupabaseAdmin:()=>db},'@/lib/moxo/notification':notify,'@/lib/booking/payment-tokens':tokens});
const prices=compile('lib/booking/payments.ts');
const card=compile('lib/payments/adhd-card.ts',{'@/lib/supabase':{getSupabaseAdmin:()=>db},'@/lib/booking/payments':prices,'@/lib/booking/adhd-approval':approval,'@/lib/payments/upay':upayWithFetch,'@/lib/payments/upay-service':svc});
process.env.UPAY_PARENT_CARD_ENABLED='1'; process.env.UPAY_ACCEPT_NULL_CURRENCY='1'; // live UPAY returns currency null for NIS; the owner opt-in is tested separately below
// UPAY mock that answers per reference from a table of transactions.
let upayTx=[]; const calls={n:0};
const perRef=async(_url,init)=>{calls.n++;const msgs=JSON.parse(new URLSearchParams(init.body).get('msgs'));const ref=msgs[1].request.parameters.paymentdetails;return new Response(JSON.stringify(ok(upayTx.filter((t)=>t.productdescription.includes(ref)))),{status:200});};
lookupFetch=perRef;
const input=(o={})=>({visitType:'assessment',fund:'clalit',moxo:true,childName:'ילד בדיקה',childId:'123456782',parentName:'הורה בדיקה',phone:'+972501234567',language:'ar',...o});
let ipN=0; const ctx=(o={})=>({ip:`10.0.0.${++ipN}`,baseUrl:'https://app.example.test',secret:SECRET,...o});
const reqRow=async(ref)=>(await pg.query('select r.* from adhd_payment_requests r join upay_payments p on p.id=r.upay_payment_id where p.reference=$1',[ref])).rows[0];
const paidTx=(ref,o={})=>tx({productdescription:`${ref} אבחון`,amount:'2360',cashierid:String(700000000+Math.floor(Math.random()*1e8)),...o});
const ipnHit=(ref)=>svc.handleCallback('ipn',{method:'POST',contentType:'application/x-www-form-urlencoded',params:{ref,transactionid:'1',fourdigits:'4242'}}).then((r)=>card.afterCallback(r.row));
const returnHit=(ref)=>svc.handleCallback('return',{method:'GET',contentType:null,params:{ref,fourdigits:'4242'}}).then((r)=>card.afterCallback(r.row));

test('card flag: off unless UPAY_PARENT_CARD_ENABLED=1 and UPAY configured; prices come from amountFor()', async () => {
  lookupFetch=perRef; // tests run after module setup; stage-1 tests replaced the mock
  assert.equal(card.parentCardEnabled({...ENV}),false); assert.equal(card.parentCardEnabled({...ENV,UPAY_PARENT_CARD_ENABLED:'true'}),false);
  assert.equal(card.parentCardEnabled({UPAY_PARENT_CARD_ENABLED:'1'}),false); assert.equal(card.parentCardEnabled({...ENV,UPAY_PARENT_CARD_ENABLED:'1'}),true);
  assert.deepEqual(card.adhdCardClientConfig({}),{cardEnabled:false,cardPrices:null});
  assert.deepEqual(card.adhdCardClientConfig({...ENV,UPAY_PARENT_CARD_ENABLED:'1'}),{cardEnabled:true,cardPrices:{assessment:1416,assessmentMoxo:2360,assessmentMoxoFirst:1888,followup:590}});
  process.env.UPAY_PARENT_CARD_ENABLED='0';
  try { await assert.rejects(()=>card.createCardCheckout(input(),ctx()),(e)=>e.code==='card_unavailable'); } finally { process.env.UPAY_PARENT_CARD_ENABLED='1'; }
  assert.equal((await pg.query("select count(*)::int n from adhd_payment_requests")).rows[0].n,0);
});

test('card create: server amount, hidden awaiting_card row linked to one UPAY row, same checkout on resubmit, no messages', async () => {
  const c=await card.createCardCheckout(input(),ctx());
  assert.equal(c.action,'https://app.upay.co.il/API6/clientsecure/redirectpage.php'); assert.match(c.reference,/^MK-[A-Z2-7]{10}$/);
  assert.equal(c.fields.amount,'2360'); assert.ok(c.fields.paymentdetails.startsWith(c.reference+' ')); assert.equal(c.fields.maxpayments,'1'); assert.equal(c.fields.lang,'HE');
  assert.equal(c.fields.returnurl,`https://app.example.test/api/payments/upay/return?ref=${c.reference}`);
  const r=await reqRow(c.reference); assert.equal(r.status,'awaiting_card'); assert.equal(r.payment_method,'card'); assert.equal(r.proof_path,null); assert.equal(r.booking_token_hash,null); assert.equal(r.amount_ils,2360);
  const p=(await pg.query('select * from upay_payments where reference=$1',[c.reference])).rows[0]; assert.equal(p.purpose,'adhd_payment'); assert.equal(p.target_id,r.id); assert.equal(Number(p.expected_amount),2360);
  const again=await card.createCardCheckout(input(),ctx()); assert.equal(again.reference,c.reference); assert.equal(again.reused,true);
  assert.equal((await pg.query("select count(*)::int n from adhd_payment_requests where card_pair_hash=$1",[r.card_pair_hash])).rows[0].n,1);
  const f=await card.createCardCheckout(input({visitType:'followup',moxo:true}),ctx()); assert.equal(f.fields.amount,'590'); // MOXO only applies to assessments
  assert.equal(sent.length,0); assert.ok(card.ADMIN_HIDDEN_STATUSES.includes('awaiting_card'));
  const st=await card.publicStatus(c.reference); assert.deepEqual(st,{status:'pending',visitType:'assessment',notified:false});
});

const clearIngress=()=>pg.query('delete from card_ingress_hits');
const rowsFor=async(where,args=[])=>(await pg.query(`select count(*)::int n from adhd_payment_requests where ${where}`,args)).rows[0].n;
test('card create limits: ingress budget before any read or write, per IP, phone, child, pair and global; staff reset', async () => {
  await clearIngress();
  const ip='10.9.9.9';
  for (let i=0;i<5;i++) await card.createCardCheckout(input({childId:String(200000000+i),phone:`+97250111000${i}`}),ctx({ip}));
  await assert.rejects(()=>card.createCardCheckout(input({childId:'299999999',phone:'+972501119999'}),ctx({ip})),(e)=>e.code==='rate_limited'&&e.status===429);
  assert.equal(await rowsFor("child_id='299999999'"),0);
  // Reuse also spends budget: the same parent+child resubmitting is limited per request, not per stored checkout.
  await clearIngress();
  const pair=input({childId:'311111111',phone:'+972502220000'});
  const first=await card.createCardCheckout(pair,ctx());
  for (let i=0;i<2;i++) assert.equal((await card.createCardCheckout(pair,ctx())).reference,first.reference);
  await assert.rejects(()=>card.createCardCheckout(pair,ctx()),(e)=>e.code==='rate_limited');
  assert.equal(await rowsFor("child_id='311111111'"),1);
  // One phone, varying children: the phone budget stops it (4/h) although every pair is new.
  await clearIngress();
  for (let i=0;i<4;i++) await card.createCardCheckout(input({childId:String(320000000+i),phone:'+972502220001'}),ctx());
  await assert.rejects(()=>card.createCardCheckout(input({childId:'320000009',phone:'+972502220001'}),ctx()),(e)=>e.code==='rate_limited');
  assert.equal(await rowsFor("phone='+972502220001'"),4);
  // Staff recovery clears that parent's phone/child buckets (not IP/global); the same phone format variants map to one bucket.
  const reset=await card.resetCardLimits('050-2220001','320000009',{secret:SECRET}); assert.equal(reset.ok,true); assert.ok(reset.cleared>=2);
  assert.equal(reset.buckets.length,3); assert.ok(reset.buckets.every((b)=>/^[a-z]+:[0-9a-f]{12}$/.test(b))); assert.equal(JSON.stringify(reset).includes('2220001'),false);
  await card.createCardCheckout(input({childId:'320000009',phone:'+972502220001'}),ctx());
  // One child, varying phones: the child budget stops it.
  await clearIngress();
  for (let i=0;i<4;i++) await card.createCardCheckout(input({childId:'330000000',phone:`+97250333000${i}`}),ctx());
  await assert.rejects(()=>card.createCardCheckout(input({childId:'330000000',phone:'+972503330099'}),ctx()),(e)=>e.code==='rate_limited');
  // Refused requests write no rows and do not spend the global budget.
  const g=(await pg.query("select coalesce(sum(hits),0)::int n from card_ingress_hits where bucket='global'")).rows[0].n; assert.equal(g,4); // child section: 4 accepted, the refused one stopped before 'global'
  // Global hourly budget (100) across distinct IPs/parents.
  await clearIngress();
  await pg.query("insert into card_ingress_hits(bucket,window_s,window_start,hits) values('global',3600,to_timestamp(floor(extract(epoch from now())/3600)*3600),100)");
  await assert.rejects(()=>card.createCardCheckout(input({childId:'340000000',phone:'+972503400000'}),ctx()),(e)=>e.code==='rate_limited');
  assert.equal(await rowsFor("child_id='340000000'"),0);
  await clearIngress();
  assert.equal(await rowsFor("upay_payment_id is null"),0);
});

test('card create: concurrent submits of one parent+child converge on one attempt and one checkout', async () => {
  await clearIngress();
  const x=input({childId:'350000000',phone:'+972503500000'});
  const res=await Promise.allSettled([1,2,3].map(()=>card.createCardCheckout(x,ctx())));
  const ok=res.filter((r)=>r.status==='fulfilled').map((r)=>r.value.reference);
  assert.ok(ok.length>=1); assert.equal(new Set(ok).size,1);
  assert.equal(await rowsFor("child_id='350000000'"),1);
  assert.equal((await pg.query("select count(*)::int n from upay_payments p join adhd_payment_requests r on r.id=p.target_id where r.child_id='350000000'")).rows[0].n,1);
  await clearIngress();
  // A different visit for the same parent+child retires the old attempt (hidden) and opens a new one.
  const f=await card.createCardCheckout({...x,visitType:'followup'},ctx()); assert.notEqual(f.reference,ok[0]);
  assert.equal((await reqRow(ok[0])).status,'card_expired'); assert.equal((await reqRow(f.reference)).status,'awaiting_card');
  await clearIngress();
});

test('verified card payment: approved exactly once although return, IPN, status poll and reconciler race', async () => {
  const c=await card.createCardCheckout(input({childId:'400000001',phone:'+972503330001',language:'en'}),ctx());
  upayTx.push(paidTx(c.reference,{cashierid:'192969565'}));
  await pg.query("update upay_payments set created_at=now()-interval '10 minutes' where reference=$1",[c.reference]);
  const before=sent.length;
  const res=await Promise.all([returnHit(c.reference),ipnHit(c.reference),card.publicStatus(c.reference),card.reconcileCardPayments(),ipnHit(c.reference)]);
  assert.equal(sent.length-before,1,'one WhatsApp'); const msg=sent.at(-1); assert.equal(msg.phone,'+972503330001'); assert.match(msg.message,/#pay=[0-9a-f]{48}/); assert.match(msg.id,/^adhd-pay:.*:approved:/);
  const r=await reqRow(c.reference); assert.equal(r.status,'approved'); assert.ok(r.booking_token_hash); assert.ok(r.card_approved_at); assert.equal(r.card_notify_state,'accepted'); assert.equal(r.reviewed_by,null);
  const token=msg.message.match(/#pay=([0-9a-f]{48})/)[1]; assert.equal(tokens.tokenHash(token),r.booking_token_hash);
  const audits=(await pg.query("select * from audit_log where entity_id=$1",[r.id])).rows; assert.equal(audits.length,1); assert.equal(audits[0].actor_type,'system'); assert.equal(audits[0].action,'adhd_payment_card_approved');
  assert.equal(audits[0].metadata.upay_cashierid,'192969565');
  // Later replays change nothing.
  await returnHit(c.reference); await ipnHit(c.reference); await card.reconcileCardPayments();
  assert.equal(sent.length-before,1); assert.equal((await reqRow(c.reference)).booking_token_hash,r.booking_token_hash);
  const st=await card.publicStatus(c.reference); assert.deepEqual(st,{status:'paid',visitType:'assessment',notified:true});
  assert.equal(JSON.stringify(st).includes('400000001')||JSON.stringify(st).includes('+97250'),false);
  const d=(await card.loadCardDetails([r.id]))[r.id]; assert.equal(d.upayStatus,'paid'); assert.equal(d.cashierId,'192969565'); assert.equal(d.last4,'4242'); assert.equal(d.autoApproved,true); assert.equal(d.whatsapp,'accepted');
});

test('card amount tampering: a wrong amount at UPAY or a changed snapshot goes to card_review, never approved', async () => {
  const before=sent.length;
  const a=await card.createCardCheckout(input({childId:'400000002',phone:'+972503330002'}),ctx());
  upayTx.push(paidTx(a.reference,{amount:'1'}));
  await returnHit(a.reference); let r=await reqRow(a.reference); assert.equal(r.status,'card_review'); assert.equal(r.booking_token_hash,null);
  assert.deepEqual(await card.publicStatus(a.reference),{status:'pending',visitType:'assessment',notified:false});
  const b=await card.createCardCheckout(input({childId:'400000003',phone:'+972503330003'}),ctx());
  await pg.query("update adhd_payment_requests set amount_ils=1416 where upay_payment_id=(select id from upay_payments where reference=$1)",[b.reference]); // snapshot no longer matches moxo=true
  upayTx.push(paidTx(b.reference)); await ipnHit(b.reference);
  r=await reqRow(b.reference); assert.equal(r.status,'card_review'); assert.equal(sent.length,before);
  assert.equal(upay.toAgorot('2360.00'),236000); assert.equal(upay.toAgorot('2359.999'),null); assert.equal(upay.toAgorot(0),null); assert.equal(upay.toAgorot('1e3'),null); assert.equal(upay.toAgorot(2360),236000);
});

test('card replay: a UPAY transaction already credited to one request cannot approve another', async () => {
  const before=sent.length;
  const a=await card.createCardCheckout(input({childId:'400000004',phone:'+972503330004'}),ctx());
  const b=await card.createCardCheckout(input({childId:'400000005',phone:'+972503330005'}),ctx());
  upayTx.push(paidTx(`${a.reference} ${b.reference}`,{productdescription:`${a.reference} ${b.reference}`,cashierid:'555000111'}));
  await returnHit(a.reference); assert.equal((await reqRow(a.reference)).status,'approved');
  await returnHit(b.reference); const r=await reqRow(b.reference); assert.equal(r.status,'card_review'); assert.equal(r.booking_token_hash,null);
  assert.equal(sent.length-before,1);
});

test('card wrong reference: unknown refs and look-alike descriptions never match', async () => {
  const before=sent.length;
  assert.equal(await card.publicStatus('MK-QQQQQQQQQQ'),null); assert.equal(await card.publicStatus('not-a-ref'),null);
  const t=(await svc.createPayment({purpose:'test',amount:1,description:'x',createdBy:null,baseUrl:'https://app.example.test'})).row;
  assert.equal(await card.publicStatus(t.reference),null); // test payments are not ADHD
  const a=await card.createCardCheckout(input({childId:'400000006',phone:'+972503330006'}),ctx());
  upayTx.push(tx({productdescription:`${a.reference}X אבחון`,amount:'2360',cashierid:'555000222'}),tx({productdescription:`X${a.reference} אבחון`,amount:'2360',cashierid:'555000223'}));
  await returnHit(a.reference); assert.equal((await reqRow(a.reference)).status,'awaiting_card');
  assert.equal(upay.hasReference(`${a.reference} x`,a.reference),true); assert.equal(upay.hasReference(`${a.reference}x`,a.reference),false);
  assert.equal((await card.afterCallback(null)),null); assert.equal(sent.length,before);
});

test('card null currency: manual review unless UPAY_ACCEPT_NULL_CURRENCY=1', async () => {
  delete process.env.UPAY_ACCEPT_NULL_CURRENCY;
  const before=sent.length;
  const a=await card.createCardCheckout(input({childId:'400000007',phone:'+972503330007'}),ctx());
  upayTx.push(paidTx(a.reference,{currency:null}));
  await returnHit(a.reference); let r=await reqRow(a.reference); assert.equal(r.status,'card_review');
  const p=(await pg.query('select raw_lookup from upay_payments where reference=$1',[a.reference])).rows[0]; assert.equal(p.raw_lookup.decision.reason,'currency_unknown'); assert.equal(p.raw_lookup.observed_currency,null);
  process.env.UPAY_ACCEPT_NULL_CURRENCY='1';
  try {
    const b=await card.createCardCheckout(input({childId:'400000008',phone:'+972503330008'}),ctx());
    upayTx.push(paidTx(b.reference,{currency:null})); await returnHit(b.reference); assert.equal((await reqRow(b.reference)).status,'approved');
    const c2=await card.createCardCheckout(input({childId:'400000009',phone:'+972503330009'}),ctx());
    upayTx.push(paidTx(c2.reference,{currency:'USD'})); await returnHit(c2.reference); assert.equal((await reqRow(c2.reference)).status,'card_review');
  } finally { process.env.UPAY_ACCEPT_NULL_CURRENCY='1'; }
  assert.equal(sent.length-before,1);
  assert.equal(upay.nullCurrencyAccepted('prescription_renewal',{UPAY_ACCEPT_NULL_CURRENCY:'1'}),false); assert.equal(upay.nullCurrencyAccepted('test',{}),true);
});

test('card unpaid and declined: pending, then failed; no token and no message', async () => {
  const before=sent.length;
  const a=await card.createCardCheckout(input({childId:'400000010',phone:'+972503330010'}),ctx());
  assert.equal((await card.publicStatus(a.reference)).status,'pending');
  upayTx.push(paidTx(a.reference,{transferstatus:'R'}));
  await pg.query("update upay_payments set last_verify_at=null where reference=$1",[a.reference]);
  assert.equal((await card.publicStatus(a.reference)).status,'failed');
  const r=await reqRow(a.reference); assert.equal(r.status,'awaiting_card'); assert.equal(r.booking_token_hash,null); assert.equal(sent.length,before);
  // Retry on the same checkout succeeds later.
  upayTx.push(paidTx(a.reference)); await pg.query("update upay_payments set last_verify_at=null where reference=$1",[a.reference]);
  assert.equal((await card.publicStatus(a.reference)).status,'paid'); assert.equal(sent.length-before,1);
});

test('reconciliation: lost callbacks, paid-but-unapproved, stuck WhatsApp step, expiry, late payment, budgets', async () => {
  const before=sent.length;
  // (a) Parent closed the tab, no callbacks at all: found by the reconciler.
  const a=await card.createCardCheckout(input({childId:'400000011',phone:'+972503330011'}),ctx());
  upayTx.push(paidTx(a.reference));
  let out=await card.reconcileCardPayments(); assert.equal((await reqRow(a.reference)).status,'awaiting_card'); // too fresh (2 min grace)
  await pg.query("update upay_payments set created_at=now()-interval '5 minutes' where reference=$1",[a.reference]);
  out=await card.reconcileCardPayments(); assert.ok(out.checked>=1); assert.ok(out.approved>=1); assert.equal((await reqRow(a.reference)).status,'approved');
  // (b) Marked paid but the process died before approving.
  const b=await card.createCardCheckout(input({childId:'400000012',phone:'+972503330012'}),ctx());
  await pg.query("update upay_payments set status='paid', upay_cashierid='888777666', paid_at=now(), verified_at=now() where reference=$1",[b.reference]);
  out=await card.reconcileCardPayments(); assert.equal((await reqRow(b.reference)).status,'approved');
  // (c) Process died around the WhatsApp: covered in detail by the crash-recovery test below.
  // (d) Old unpaid attempt expires (hidden), a late payment is still approved.
  const d=await card.createCardCheckout(input({childId:'400000014',phone:'+972503330014'}),ctx());
  await pg.query("update adhd_payment_requests set created_at=now()-interval '25 hours' where upay_payment_id=(select id from upay_payments where reference=$1)",[d.reference]);
  await pg.query("update upay_payments set created_at=now()-interval '25 hours', last_verify_at=now() where reference=$1",[d.reference]);
  out=await card.reconcileCardPayments(); assert.equal((await reqRow(d.reference)).status,'card_expired');
  upayTx.push(paidTx(d.reference)); await pg.query("update upay_payments set last_verify_at=null where reference=$1",[d.reference]);
  await card.reconcileCardPayments(); assert.equal((await reqRow(d.reference)).status,'approved');
  // (e) Anonymous callers exhausted their budget; the trusted reconciler still verifies.
  const e=await card.createCardCheckout(input({childId:'400000015',phone:'+972503330015'}),ctx());
  await pg.query("update upay_payments set verify_attempts=30, created_at=now()-interval '10 minutes', last_verify_at=now()-interval '6 minutes' where reference=$1",[e.reference]);
  upayTx.push(paidTx(e.reference));
  assert.equal((await svc.handleCallback('ipn',{method:'GET',contentType:null,params:{ref:e.reference}})).outcome,'attempts_exhausted');
  await card.reconcileCardPayments(); assert.equal((await reqRow(e.reference)).status,'approved');
  // Mismatch is never cleared by the reconciler.
  const m=await card.createCardCheckout(input({childId:'400000016',phone:'+972503330016'}),ctx());
  upayTx.push(paidTx(m.reference,{amount:'5'})); await returnHit(m.reference); await card.reconcileCardPayments();
  assert.equal((await reqRow(m.reference)).status,'card_review');
  // Cadence: every 5 min in the first hour, then hourly; nothing in the first 2 minutes.
  const now=new Date('2026-12-01T10:00:00Z'); const at=(min)=>new Date(now.getTime()-min*60000).toISOString();
  assert.equal(card.reconcileDue({created_at:at(1),last_verify_at:null},now),false); assert.equal(card.reconcileDue({created_at:at(3),last_verify_at:null},now),true);
  assert.equal(card.reconcileDue({created_at:at(30),last_verify_at:at(4)},now),false); assert.equal(card.reconcileDue({created_at:at(30),last_verify_at:at(5)},now),true);
  assert.equal(card.reconcileDue({created_at:at(120),last_verify_at:at(30)},now),false); assert.equal(card.reconcileDue({created_at:at(120),last_verify_at:at(61)},now),true);
  assert.ok(sent.length-before>=4);
});

test('reconciler starvation: settled rows are never rescanned; stuck and due rows are found despite many older ones', async () => {
  await clearIngress();
  const seed=async(n,{settled,tag})=>pg.query(`with p as (insert into upay_payments(reference,purpose,target_id,expected_amount,status,upay_cashierid,paid_at,verified_at,created_at,target_settled_at)
      select 'MK-'||$2||lpad(translate(g::text,'0123456789','ABCDEFGHIJ'),3,'A'),'adhd_payment',gen_random_uuid(),2360,'paid',(810000000+g+$3)::text,now(),now(),now()-interval '2 days',${settled?'now()':'null'} from generate_series(1,$1::int) g returning id,target_id)
    insert into adhd_payment_requests (id,visit_type,fund,moxo,amount_ils,payment_method,child_name,child_id,parent_name,phone,language,status,ip_hash,upay_payment_id,card_approved_at,booking_token_hash,card_notify_state)
      select target_id,'assessment','clalit',true,2360,'card','ab','123456789','cd','+972501234567','he','approved','h',id,now(),md5(id::text)||md5(target_id::text),'accepted' from p`,[n,tag,settled?0:1000]);
  await seed(100,{settled:true,tag:'SEEDSET'}); await seed(100,{settled:false,tag:'SEEDOLD'});
  const s=await card.createCardCheckout(input({childId:'360000000',phone:'+972503600000'}),ctx());
  await pg.query("update upay_payments set status='paid', upay_cashierid='870000001', paid_at=now(), verified_at=now() where reference=$1",[s.reference]);
  const before=sent.length;
  for (let i=0;i<6&&(await reqRow(s.reference)).status!=='approved';i++) await card.reconcileCardPayments();
  assert.equal((await reqRow(s.reference)).status,'approved'); assert.equal(sent.length-before,1);
  // The unsettled-but-terminal rows were settled along the way (no WhatsApp), so they stop being scanned.
  for (let i=0;i<4;i++) await card.reconcileCardPayments();
  assert.equal((await pg.query("select count(*)::int n from upay_payments where reference like 'MK-SEED%' and target_settled_at is null")).rows[0].n,0);
  assert.equal(sent.length-before,1);
  // 200 older open rows that are not due, 25 orphaned due rows, one newer due row: the due row is checked within two runs.
  await pg.query(`insert into upay_payments(reference,purpose,target_id,expected_amount,created_at,last_verify_at)
    select 'MK-OPENNOT'||lpad(translate(g::text,'0123456789','ABCDEFGHIJ'),3,'A'),'adhd_payment',gen_random_uuid(),2360,now()-interval '20 hours',now() from generate_series(1,200) g`);
  await pg.query(`insert into upay_payments(reference,purpose,target_id,expected_amount,created_at)
    select 'MK-ORPHANS'||lpad(translate(g::text,'0123456789','ABCDEFGHIJ'),3,'A'),'adhd_payment',gen_random_uuid(),2360,now()-interval '30 minutes' from generate_series(1,25) g`);
  const d=await card.createCardCheckout(input({childId:'360000001',phone:'+972503600001'}),ctx());
  await pg.query("update upay_payments set created_at=now()-interval '5 minutes' where reference=$1",[d.reference]);
  upayTx.push(paidTx(d.reference));
  for (let i=0;i<2&&(await reqRow(d.reference)).status!=='approved';i++) await card.reconcileCardPayments();
  assert.equal((await reqRow(d.reference)).status,'approved');
  await pg.query("update upay_payments set status='failed', last_verify_at=now() where reference like 'MK-OPENNOT%' or reference like 'MK-ORPHANS%'");
});

test('approval WhatsApp crash recovery: same outbox id and link, no resend after an uncertain or accepted send', async () => {
  await clearIngress();
  const paidNow=async(childId,phone)=>{const c=await card.createCardCheckout(input({childId,phone}),ctx()); upayTx.push(paidTx(c.reference)); return c;};
  const age=(ref)=>pg.query("update adhd_payment_requests set card_notify_claimed_at=now()-interval '5 minutes' where upay_payment_id=(select id from upay_payments where reference=$1)",[ref]);
  try {
    // Provider accepted, then the process died before recording it.
    let c=await paidNow('370000001','+972503700001'); crash='after_accept'; let n=sent.length;
    await returnHit(c.reference); crash=null; assert.equal(sent.length-n,1);
    let r=await reqRow(c.reference); assert.equal(r.status,'approved'); assert.equal(r.card_notify_state,'pending'); assert.ok(r.card_notify_token.startsWith('v1.'));
    assert.ok(!r.card_notify_token.includes(sent.at(-1).message.match(/#pay=([0-9a-f]{48})/)[1])); // sealed, not plain
    const h=r.booking_token_hash;
    await card.reconcileCardPayments(); assert.equal((await reqRow(c.reference)).card_notify_state,'pending'); // lease not over yet
    await age(c.reference); await card.reconcileCardPayments();
    r=await reqRow(c.reference); assert.equal(sent.length-n,1,'no second send'); assert.equal(r.booking_token_hash,h); assert.equal(r.card_notify_state,'accepted'); assert.equal(r.card_notify_token,null);
    // Died before anything was sent: resumed once, same outbox id, same token as stored at approval.
    c=await paidNow('370000002','+972503700002'); crash='before_send'; n=sent.length;
    await returnHit(c.reference); crash=null; assert.equal(sent.length,n);
    r=await reqRow(c.reference); assert.equal(r.card_notify_state,'pending');
    await age(c.reference); await Promise.all([card.reconcileCardPayments(),card.reconcileCardPayments()]);
    assert.equal(sent.length-n,1); const m=sent.at(-1); assert.equal(m.id,r.card_notify_id);
    assert.equal(tokens.tokenHash(m.message.match(/#pay=([0-9a-f]{48})/)[1]),r.booking_token_hash);
    r=await reqRow(c.reference); assert.equal(r.card_notify_state,'accepted'); assert.equal(r.card_notify_token,null);
    // Died while the provider call was in flight (outbox 'sending'): never repeated, staff see 'unknown'.
    c=await paidNow('370000003','+972503700003'); crash='while_sending'; n=sent.length;
    await returnHit(c.reference); crash=null; await age(c.reference); await card.reconcileCardPayments();
    r=await reqRow(c.reference); assert.equal(sent.length,n); assert.equal(r.card_notify_state,'unknown'); assert.equal(r.card_notify_token,null);
    // A definite failure is recorded for staff at once and is not retried automatically.
    c=await paidNow('370000004','+972503700004'); notifyResult='failed'; n=sent.length;
    await returnHit(c.reference); notifyResult='accepted';
    r=await reqRow(c.reference); assert.equal(r.card_notify_state,'failed'); assert.equal(r.card_notify_token,null);
    await age(c.reference); await card.reconcileCardPayments(); assert.equal(sent.length-n,1);
    assert.equal((await card.loadCardDetails([r.id]))[r.id].whatsapp,'failed');
  } finally { crash=null; notifyResult='accepted'; }
  await assert.rejects(()=>pg.query("update adhd_payment_requests set card_notify_token='v1.x' where card_notify_state='accepted' and payment_method='card'"));
});

test('card_review write failure is retried, not settled; lease and query errors are reported', async () => {
  await clearIngress();
  await pg.exec("create function block_review() returns trigger language plpgsql as $$ begin if new.status='card_review' and new.child_id='390000001' then raise exception 'blocked'; end if; return new; end $$; create trigger block_review before update on adhd_payment_requests for each row execute function block_review();");
  const a=await card.createCardCheckout(input({childId:'390000001',phone:'+972503900001'}),ctx());
  upayTx.push(paidTx(a.reference,{amount:'7'}));
  try {
    await returnHit(a.reference);
    assert.equal((await reqRow(a.reference)).status,'awaiting_card'); assert.equal((await get(a.reference)).target_settled_at,null);
  } finally { await pg.exec('drop trigger block_review on adhd_payment_requests; drop function block_review();'); }
  const out=await card.reconcileCardPayments(); assert.ok(out.review>=1);
  assert.equal((await reqRow(a.reference)).status,'card_review'); assert.ok((await get(a.reference)).target_settled_at);
  await pg.exec('alter table upay_cron_leases rename to upay_cron_leases_x');
  try { await assert.rejects(()=>card.reconcileCardPayments(),/lease_unavailable/); } finally { await pg.exec('alter table upay_cron_leases_x rename to upay_cron_leases'); }
  await pg.exec('alter table card_ingress_hits rename to card_ingress_hits_x');
  try { const o=await card.reconcileCardPayments(); assert.equal(o.locked,false); } finally { await pg.exec('alter table card_ingress_hits_x rename to card_ingress_hits'); }
  const route=fs.readFileSync('app/api/cron/upay-reconcile/route.ts','utf8'); assert.match(route,/out\.errors \+ stage3\.errors \+ store\.errors > 0 \? 502 : 200/);
});

test('unlinked attempts and the run lease: linked or dropped by the reconciler; one run at a time', async () => {
  await clearIngress();
  const a=await card.createCardCheckout(input({childId:'380000001',phone:'+972503800001'}),ctx());
  const ra=await reqRow(a.reference);
  await pg.query("update adhd_payment_requests set upay_payment_id=null, created_at=now()-interval '5 minutes' where id=$1",[ra.id]);
  await pg.query("insert into adhd_payment_requests (id,visit_type,fund,moxo,amount_ils,payment_method,child_name,child_id,parent_name,phone,language,status,ip_hash,card_pair_hash,created_at) values (gen_random_uuid(),'assessment','clalit',false,1416,'card','ab','380000002','cd','+972503800002','he','awaiting_card','h',repeat('a',64),now()-interval '5 minutes')");
  const out=await card.reconcileCardPayments(); assert.ok(out.linked>=1); assert.ok(out.dropped>=1);
  assert.equal((await reqRow(a.reference)).id,ra.id); assert.equal(await rowsFor("child_id='380000002'"),0);
  // A fresh unlinked attempt (another request is still creating it) makes a resubmit wait instead of duplicating.
  const b=await card.createCardCheckout(input({childId:'380000003',phone:'+972503800003'}),ctx());
  const rb=await reqRow(b.reference); await pg.query("update adhd_payment_requests set upay_payment_id=null where id=$1",[rb.id]);
  await assert.rejects(()=>card.createCardCheckout(input({childId:'380000003',phone:'+972503800003'}),ctx()),(e)=>e.code==='unavailable');
  await pg.query("update adhd_payment_requests set created_at=now()-interval '5 minutes' where id=$1",[rb.id]);
  assert.equal((await card.createCardCheckout(input({childId:'380000003',phone:'+972503800003'}),ctx())).reference,b.reference); // recovered, same checkout
  // Lease: a run in progress elsewhere makes this one skip.
  await pg.query("update upay_cron_leases set holder=gen_random_uuid(), expires_at=now()+interval '1 minute'");
  assert.equal((await card.reconcileCardPayments()).locked,true);
  await pg.query("update upay_cron_leases set expires_at=now()-interval '1 second'");
  assert.equal((await card.reconcileCardPayments()).locked,false);
  assert.equal((await pg.query("select expires_at < now() as free from upay_cron_leases")).rows[0].free,true); // released
  await clearIngress();
});

const checkRoute=compile('app/api/booking/adhd/payment/check/route.ts',{'next/server':{NextResponse:{json:(b,i)=>({body:b,status:i?.status??200})}},'@/lib/supabase':{getSupabaseAdmin:()=>db},'@/lib/booking/payment-tokens':tokens});
const check=(payToken)=>checkRoute.POST({headers:{get:(n)=>n==='origin'?'https://app.example.test':null},nextUrl:{origin:'https://app.example.test'},json:async()=>({payToken})});
const tokenOf=(m)=>m.message.match(/#pay=([0-9a-f]{48})/)[1];
test('booking link expiry: 14 days from approval, boundary, legacy links without expiry, new link restarts it', async () => {
  await clearIngress();
  assert.equal(tokens.BOOKING_TOKEN_TTL_DAYS,14); assert.equal(tokens.BOOKING_TOKEN_TTL_MS,14*864e5);
  const t=new Date('2026-12-01T10:00:00Z');
  assert.equal(tokens.tokenExpired(t.toISOString(),t),true); assert.equal(tokens.tokenExpired(t.toISOString(),new Date(t.getTime()-1)),false);
  assert.equal(tokens.tokenExpired(null,t),false); assert.equal(tokens.tokenExpired(undefined,t),false);
  const c=await card.createCardCheckout(input({childId:'391000001',phone:'+972503910001',language:'he'}),ctx());
  upayTx.push(paidTx(c.reference)); await returnHit(c.reference);
  let r=await reqRow(c.reference); const msg=sent.at(-1); const tok=tokenOf(msg);
  assert.match(msg.message,/הקישור בתוקף למשך 14 ימים\./);
  const ttl=new Date(r.booking_token_expires_at).getTime()-new Date(r.reviewed_at).getTime(); assert.equal(ttl,14*864e5);
  assert.equal((await check(tok)).status,200);
  await pg.query("update adhd_payment_requests set booking_token_expires_at=now()+interval '5 seconds' where id=$1",[r.id]); assert.equal((await check(tok)).status,200);
  await pg.query("update adhd_payment_requests set booking_token_expires_at=now()-interval '1 millisecond' where id=$1",[r.id]);
  let x=await check(tok); assert.equal(x.status,410); assert.deepEqual(x.body,{error:'payment_expired'});
  // Legacy: approved before this change, no expiry: keeps working exactly as before.
  await pg.query("update adhd_payment_requests set booking_token_expires_at=null where id=$1",[r.id]); assert.equal((await check(tok)).status,200);
  // A booked row is reported as used, expiry or not.
  // Staff "send new link" on an expired approved row (same call as the admin route: from 'approved'): new token, 14 days again.
  await pg.query("update adhd_payment_requests set booking_token_expires_at=now()-interval '1 day' where id=$1",[r.id]);
  r=await reqRow(c.reference);
  const a=await approval.approveRequest(r,{from:['pending','approved','card_review'],actor:{id:null,type:'user'},action:'adhd_payment_approved',durable:true});
  assert.equal(a.ok,true); const r2=await reqRow(c.reference);
  assert.ok(new Date(r2.booking_token_expires_at).getTime()>Date.now()+13.9*864e5); assert.notEqual(r2.booking_token_hash,r.booking_token_hash);
  assert.equal((await check(tokenOf(sent.at(-1)))).status,200); assert.equal((await check(tok)).status,403); // old link gone
  // All three languages carry the validity sentence; Arabic switches to أيام for 3–10.
  assert.match(approval.approvedText('ar','followup','L'),/الرابط صالح لمدة 14 يومًا\./); assert.match(approval.approvedText('ar','followup','L',7),/لمدة 7 أيام\./);
  assert.match(approval.approvedText('en','assessment','L'),/L\nThe link is valid for 14 days\.\nThe assessment cannot/);
  // The booking submit enforces the same rule (source check: lib/booking/server.ts is exercised by the Maccabi/booking suites).
  const srv=fs.readFileSync('lib/booking/server.ts','utf8');
  assert.match(srv,/booking_token_expires_at'\)\.eq\('booking_token_hash'/); assert.match(srv,/pr\.data\.status === 'approved' && tokenExpired\(pr\.data\.booking_token_expires_at\)\) throw new BookingError\('payment_expired', 410\)/);
  const adm=fs.readFileSync('app/api/admin/adhd-payments/route.ts','utf8'); assert.match(adm,/booking_token_expires_at: null/); assert.match(adm,/const from = \['pending', 'approved', 'card_review'\]/);
});

test('retention: blanks only card attempts expired unpaid for 30+ days; late-paid, review and bank rows untouched', async () => {
  await clearIngress();
  assert.equal(card.CARD_RETENTION_MS,30*864e5);
  const mk=async(childId,phone)=>{const c=await card.createCardCheckout(input({childId,phone}),ctx());return {c,r:await reqRow(c.reference)};};
  const old=(id,status,days)=>pg.query(`update adhd_payment_requests set status=$2, updated_at=now()-($3||' days')::interval where id=$1`,[id,status,String(days)]);
  const e1=await mk('392000001','+972503920001'); await old(e1.r.id,'card_expired',31);
  const e2=await mk('392000002','+972503920002'); await old(e2.r.id,'card_expired',29);
  const lp=await mk('392000003','+972503920003'); await old(lp.r.id,'card_expired',31);
  await pg.query("update upay_payments set status='paid', upay_cashierid='893000001', paid_at=now(), verified_at=now() where reference=$1",[lp.c.reference]); // late payment
  const rv=await mk('392000004','+972503920004'); await pg.query("update upay_payments set status='mismatch' where reference=$1",[rv.c.reference]); await old(rv.r.id,'card_review',31);
  await pg.query("insert into adhd_payment_requests (id,visit_type,fund,moxo,amount_ils,payment_method,child_name,child_id,parent_name,phone,language,proof_path,proof_type,status,ip_hash,updated_at) values (gen_random_uuid(),'assessment','clalit',false,1416,'bank','bank kid','392000005','bank parent','+972503920005','he','ret.pdf','application/pdf','rejected','h',now()-interval '90 days')");
  const n=sent.length;
  const out=await card.reconcileCardPayments(); assert.ok(out.redacted>=1);
  const g=async(ref)=>reqRow(ref);
  const x1=await g(e1.c.reference); assert.deepEqual([x1.child_name,x1.child_id,x1.parent_name,x1.phone,x1.card_pair_hash],['','','','',null]); assert.ok(x1.card_redacted_at); assert.equal(x1.status,'card_expired');
  assert.ok(await get(e1.c.reference),'UPAY row kept');
  assert.equal((await g(e2.c.reference)).child_name,'ילד בדיקה');
  const x3=await g(lp.c.reference); assert.equal(x3.card_redacted_at,null); assert.equal(x3.phone,'+972503920003'); assert.equal(x3.status,'approved'); // late payment approved, not blanked
  const x4=await g(rv.c.reference); assert.equal(x4.card_redacted_at,null); assert.equal(x4.status,'card_review');
  assert.equal((await pg.query("select child_name from adhd_payment_requests where child_id='392000005'")).rows[0].child_name,'bank kid');
  assert.equal(sent.length-n,1); // only the late-paid approval
  // The same parent can start again (pair index and counters unaffected); the admin list and status still work.
  const again=await card.createCardCheckout(input({childId:'392000001',phone:'+972503920001'}),ctx()); assert.notEqual(again.reference,e1.c.reference);
  await card.loadRecentCardAttempts(); assert.equal((await card.publicStatus(e1.c.reference)).status,'pending');
  // A payment that still arrives on a blanked attempt goes to staff review, never a WhatsApp to an empty phone.
  upayTx.push(paidTx(e1.c.reference)); await pg.query("update upay_payments set last_verify_at=null where reference=$1",[e1.c.reference]); await returnHit(e1.c.reference);
  assert.equal((await g(e1.c.reference)).status,'card_review'); assert.equal(sent.length-n,1);
  await assert.rejects(()=>pg.query("update adhd_payment_requests set status='approved', booking_token_hash=repeat('b',64) where id=$1",[e1.r.id])); // schema forbids approving a blanked row
  await assert.rejects(()=>pg.query("update adhd_payment_requests set child_name='' where id=$1",[e2.r.id])); // blank only with card_redacted_at
  await assert.rejects(()=>pg.query("update adhd_payment_requests set card_redacted_at=now(), child_name='' where child_id='392000005'")); // never bank rows
  // The staff queue marks a post-redaction payment: details deleted, identify the payer in UPAY, no link from this row.
  const det=(await card.loadCardDetails([e1.r.id]))[e1.r.id]; assert.equal(det.redacted,true); assert.equal(det.reference,e1.c.reference); assert.ok(det.cashierId);
  const page=fs.readFileSync('app/admin/adhd-payments/page.tsx','utf8');
  assert.match(page,/detail\?\.redacted && <p role="note"[^>]*>\{labels\.adminCardOrphanNote\}/); assert.match(page,/noLink=\{!!detail\?\.redacted\}/);
  assert.match(page,/base\(\)\.in\('status', \['pending', 'card_review'\]\)/); // waiting rows fetched on their own, never pushed out by newer rows
  assert.match(fs.readFileSync('components/admin/PaymentReview.tsx','utf8'),/\{!noLink && \(canReview/);
  assert.match(fs.readFileSync('lib/booking/payment-copy.ts','utf8'),/adminCardOrphanNote: 'פרטי הבקשה נמחקו לפי מדיניות שמירת המידע לפני שהתשלום התקבל\. לפני הטיפול יש לזהות את המשלם\/ת במסוף UPAY לפי מספר העסקה, האסמכתה או שניהם; משורה זו לא ניתן לשלוח קישור\.'/);
  // Limit reset requires its audit entry.
  await pg.exec('alter table audit_log rename to audit_log_x');
  try { const r=await card.resetCardLimits('+972503920001','392000001',{secret:SECRET}); assert.deepEqual(r,{ok:false,error:'audit'}); } finally { await pg.exec('alter table audit_log_x rename to audit_log'); }
  assert.ok((await pg.query("select count(*)::int n from card_ingress_hits where bucket like 'pair:%'")).rows[0].n>=1);
  await clearIngress();
});

test('retention: fresh UPAY lookup before blanking; paid-at-UPAY, unavailable and interleaved payments are never blanked', async () => {
  await clearIngress();
  const mk=async(childId,phone)=>{const c=await card.createCardCheckout(input({childId,phone}),ctx());const r=await reqRow(c.reference);
    await pg.query("update adhd_payment_requests set status='card_expired', updated_at=now()-interval '33 days' where id=$1",[r.id]);return {c,r};};
  const kept=async(x)=>{const r=await reqRow(x.c.reference); return r.card_redacted_at===null && r.phone!=='';};
  // Stale local state: still 'created' here, but UPAY has the payment (callback lost, outside every other horizon).
  const st=await mk('392100001','+972503921001'); upayTx.push(paidTx(st.c.reference));
  // Lookup unavailable for one reference.
  const un=await mk('392100002','+972503921002');
  // Not final at UPAY (ambiguous).
  const pe=await mk('392100003','+972503921003'); upayTx.push(paidTx(pe.c.reference,{transferstatus:'P'}));
  // Declined only: counts as unpaid.
  const dc=await mk('392100004','+972503921004'); upayTx.push(paidTx(dc.c.reference,{transferstatus:'R'}));
  const before=calls.n, n=sent.length;
  const down=async(u,init)=>{const msgs=JSON.parse(new URLSearchParams(init.body).get('msgs'));if(msgs[1].request.parameters.paymentdetails===un.c.reference)return new Response('x',{status:503});return perRef(u,init);};
  const out=await card.reconcileCardPayments({fetchImpl:down});
  assert.ok(calls.n-before>=3,'fresh lookups made');
  assert.ok(await kept(st)); const s1=await reqRow(st.c.reference); assert.equal(s1.status,'approved'); assert.equal(sent.length-n,1); // normal fulfilment
  assert.ok(await kept(un)); assert.equal((await reqRow(un.c.reference)).status,'card_expired');
  assert.ok(await kept(pe));
  assert.equal(await kept(dc),false); assert.equal((await reqRow(dc.c.reference)).phone,'');
  assert.ok(out.retention_skipped>=2); assert.equal(out.errors,0);
  // Unavailable lookup: retried on a later run and blanked once UPAY answers "no transaction".
  await pg.query("update upay_payments set last_verify_at=null where reference=$1",[un.c.reference]);
  await card.reconcileCardPayments(); assert.equal(await kept(un),false);
  // Interleaving: the payment is marked paid after this run's lookup but before the blanking call; the locked re-check skips it.
  const il=await mk('392100005','+972503921005');
  const realRpc=db.rpc;
  db.rpc=async(fn,args)=>{ if(fn==='card_redact_expired') await pg.query("update upay_payments set status='paid', upay_cashierid='894000005', paid_at=now(), verified_at=now() where reference=$1 and status in ('created','failed')",[il.c.reference]); return realRpc.call(db,fn,args); };
  try { const o2=await card.reconcileCardPayments(); assert.equal(o2.redacted,0); } finally { db.rpc=realRpc; }
  assert.ok(await kept(il));
  // Direct guard checks: a lookup from before this run, or a non-unpaid lookup reason, is not enough.
  const g2=await mk('392100006','+972503921006'); const cut=new Date(Date.now()-card.CARD_RETENTION_MS).toISOString();
  const pid=(await get(g2.c.reference)).id;
  await pg.query(`update upay_payments set last_verify_at=now()-interval '1 hour', raw_lookup='{"decision":{"status":"pending","reason":"no_transaction"}}' where id=$1`,[pid]);
  assert.equal((await pg.query('select public.card_redact_expired($1,$2::uuid[],now()-interval \'1 minute\') n',[cut,[pid]])).rows[0].n,0);
  await pg.query(`update upay_payments set last_verify_at=now(), raw_lookup='{"decision":{"status":"pending","reason":"not_final"}}' where id=$1`,[pid]);
  assert.equal((await pg.query('select public.card_redact_expired($1,$2::uuid[],now()-interval \'1 minute\') n',[cut,[pid]])).rows[0].n,0);
  await pg.query(`update upay_payments set raw_lookup='{"decision":{"status":"pending","reason":"no_transaction"}}' where id=$1`,[pid]);
  assert.equal((await pg.query('select public.card_redact_expired($1,$2::uuid[],now()-interval \'1 minute\') n',[cut,[pid]])).rows[0].n,1);
  const mig=fs.readFileSync('supabase/migrations/20261130090000_adhd_card_payments.sql','utf8'); assert.match(mig,/in \('no_transaction','declined'\)\n\s+for update;/);
  await clearIngress();
});

test('retention: fair rotation, rows that keep being skipped cannot starve later rows', async () => {
  assert.equal(card.RETENTION_BATCH,20);
  const blocked=[];
  for (let i=0;i<20;i++){ await clearIngress(); const c=await card.createCardCheckout(input({childId:String(392200000+i),phone:`+9725039220${String(i).padStart(2,'0')}`}),ctx());
    const r=await reqRow(c.reference); await pg.query("update adhd_payment_requests set status='card_expired', updated_at=now()-interval '100 days' where id=$1",[r.id]);
    upayTx.push(paidTx(c.reference,{transferstatus:'P'})); blocked.push(c.reference); }
  await clearIngress();
  const last=await card.createCardCheckout(input({childId:'392200099',phone:'+972503922099'}),ctx()); const lr=await reqRow(last.reference);
  await pg.query("update adhd_payment_requests set status='card_expired', updated_at=now()-interval '34 days' where id=$1",[lr.id]);
  await card.reconcileCardPayments();
  assert.notEqual((await reqRow(last.reference)).phone,''); // first run: the 20 oldest
  for (const ref of blocked) assert.ok((await reqRow(ref)).card_retention_checked_at,'stamped');
  await card.reconcileCardPayments();
  const x=await reqRow(last.reference); assert.equal(x.phone,''); assert.ok(x.card_redacted_at); // second run reaches row 21
  for (const ref of blocked) assert.notEqual((await reqRow(ref)).phone,''); // not-final payments are never blanked
  await clearIngress();
});

test('migrated schema still accepts what the live code (main c461971) writes: bank/Bit proof flow, approve, reject, booking lookup', async () => {
  const id=(await pg.query('select gen_random_uuid() id')).rows[0].id, id2=(await pg.query('select gen_random_uuid() id')).rows[0].id;
  for (const [x,m] of [[id,'bank'],[id2,'bit']]) {
    await pg.query("insert into adhd_payment_requests (id,visit_type,fund,moxo,amount_ils,payment_method,child_name,child_id,parent_name,phone,language,proof_path,proof_type,status,ip_hash) values ($1,'assessment','clalit',false,1416,$2,'ילד','123456782','הורה','+972501234567','he',$3,'image/png','uploading','h')",[x,m,`live/${x}.png`]);
    await pg.query("update adhd_payment_requests set status='pending', updated_at=now() where id=$1 and status='uploading'",[x]);
  }
  await pg.query("update adhd_payment_requests set status='approved', booking_token_hash=$2, reviewed_at=now(), reviewed_by=null, review_note=null, updated_at=now() where id=$1 and status in ('pending','approved')",[id,'c'.repeat(64)]);
  await pg.query("update adhd_payment_requests set status='approved', booking_token_hash=$2, reviewed_at=now(), updated_at=now() where id=$1 and status in ('pending','approved')",[id,'d'.repeat(64)]); // live "send new link"
  await pg.query("update adhd_payment_requests set status='rejected', booking_token_hash=null, reviewed_at=now(), updated_at=now() where id=$1 and status='pending'",[id2]);
  const live=(await pg.query("select id,status,visit_type,booking_id,booking_token_expires_at from adhd_payment_requests where booking_token_hash=$1",['d'.repeat(64)])).rows[0];
  assert.equal(live.status,'approved'); assert.equal(live.booking_token_expires_at,null); // legacy link: never expires
  await pg.query("update adhd_payment_requests set status='booked', booking_id=gen_random_uuid(), booked_at=now() where id=$1",[id]);
  await pg.query("select id,visit_type,fund,moxo,amount_ils,payment_method,child_name,child_id,parent_name,phone,status,review_note,created_at,reviewed_at,booked_at from adhd_payment_requests where status<>'uploading' order by created_at desc limit 300");
});

test('admin card re-check: trusted path, approves a found payment, reports details; not for bank rows', async () => {
  const a=await card.createCardCheckout(input({childId:'400000017',phone:'+972503330017'}),ctx());
  const r=await reqRow(a.reference);
  let c=await card.adminCardRecheck(r.id); assert.equal(c.outcome,'pending'); assert.equal(c.status,'awaiting_card'); assert.equal(c.card.reference,a.reference);
  upayTx.push(paidTx(a.reference,{cashierid:'999888777'}));
  c=await card.adminCardRecheck(r.id); assert.equal(c.outcome,'throttled'); // still 10 s apart
  await pg.query("update upay_payments set last_verify_at=now()-interval '11 seconds', verify_attempts=30 where reference=$1",[a.reference]);
  c=await card.adminCardRecheck(r.id); assert.equal(c.outcome,'approved'); assert.equal(c.status,'approved'); assert.equal(c.card.cashierId,'999888777'); assert.equal(c.card.autoApproved,true);
  await pg.query("insert into adhd_payment_requests (id,visit_type,fund,moxo,amount_ils,payment_method,child_name,child_id,parent_name,phone,language,proof_path,proof_type,status,ip_hash) values (gen_random_uuid(),'assessment','clalit',false,1416,'bank','ab','123456789','cd','+972501234567','he','x.pdf','application/pdf','pending','h')");
  const bank=(await pg.query("select id from adhd_payment_requests where payment_method='bank' limit 1")).rows[0];
  assert.equal(await card.adminCardRecheck(bank.id),null);
  const attempts=await card.loadRecentCardAttempts(); assert.ok(attempts.every((x)=>['awaiting_card','card_expired'].includes(x.status))); assert.ok(attempts.length>0);
});

test('MOXO stages: the first stage alone adds 472; the server stores, prices and checks the stages', async () => {
  assert.equal(prices.amountFor('assessment',true),2360); assert.equal(prices.amountFor('assessment',true,'both'),2360); assert.equal(prices.amountFor('assessment',true,'first'),1888);
  assert.equal(prices.amountFor('assessment',true,null),2360,'a request from before the choice is priced for both stages');
  assert.equal(prices.amountFor('assessment',false,'first'),1416); assert.equal(prices.amountFor('followup',true,'first'),590);
  assert.equal(prices.moxoPrice('both'),944); assert.equal(prices.moxoPrice('first'),472);
  const kid={childId:'410000011',phone:'+972503340011'};
  const c=await card.createCardCheckout(input({...kid,moxoStages:'first'}),ctx());
  assert.equal(c.fields.amount,'1888'); assert.ok(c.fields.paymentdetails.includes('MOXO שלב ראשון'));
  let r=await reqRow(c.reference); assert.equal(r.moxo,true); assert.equal(r.moxo_stages,'first'); assert.equal(r.amount_ils,1888);
  const again=await card.createCardCheckout(input({...kid,moxoStages:'first'}),ctx()); assert.equal(again.reference,c.reference); assert.equal(again.reused,true);
  // Choosing both stages instead retires the first attempt and opens a new one at the full price.
  const both=await card.createCardCheckout(input({...kid,moxoStages:'both'}),ctx());
  assert.notEqual(both.reference,c.reference); assert.equal(both.fields.amount,'2360'); assert.ok(!both.fields.paymentdetails.includes('שלב ראשון'));
  assert.equal((await reqRow(c.reference)).status,'card_expired'); assert.equal((await reqRow(both.reference)).moxo_stages,'both');
  // A page loaded before the choice existed sends no stages: both, as before.
  const old=await card.createCardCheckout(input({childId:'410000012',phone:'+972503340012'}),ctx());
  assert.equal(old.fields.amount,'2360'); assert.equal((await reqRow(old.reference)).moxo_stages,'both');
  // Stages without a MOXO test, or on a follow-up visit, are ignored.
  const none=await card.createCardCheckout(input({childId:'410000013',phone:'+972503340013',moxo:false,moxoStages:'first'}),ctx());
  assert.equal(none.fields.amount,'1416'); assert.equal((await reqRow(none.reference)).moxo_stages,null);
  const fu=await card.createCardCheckout(input({childId:'410000015',phone:'+972503340015',visitType:'followup',moxoStages:'first'}),ctx());
  assert.equal(fu.fields.amount,'590'); r=await reqRow(fu.reference); assert.equal(r.moxo,false); assert.equal(r.moxo_stages,null);
  // A verified payment of the first-stage price approves the request.
  const paid=await card.createCardCheckout(input({childId:'410000014',phone:'+972503340014',moxoStages:'first'}),ctx());
  upayTx.push(paidTx(paid.reference,{amount:'1888'})); await returnHit(paid.reference);
  r=await reqRow(paid.reference); assert.equal(r.status,'approved'); assert.ok(r.booking_token_hash);
  // The first-stage price never approves a request for both stages, also when the snapshot was lowered.
  const cheat=await card.createCardCheckout(input({childId:'410000016',phone:'+972503340016',moxoStages:'both'}),ctx());
  await pg.query("update adhd_payment_requests set amount_ils=1888 where upay_payment_id=(select id from upay_payments where reference=$1)",[cheat.reference]);
  upayTx.push(paidTx(cheat.reference,{amount:'1888'})); await returnHit(cheat.reference);
  r=await reqRow(cheat.reference); assert.equal(r.status,'card_review'); assert.equal(r.booking_token_hash,null);
  // A request from before the choice (MOXO without stages) is still approved at the price of both stages.
  const legacy=await card.createCardCheckout(input({childId:'410000017',phone:'+972503340017'}),ctx());
  await pg.query("update adhd_payment_requests set moxo_stages=null where upay_payment_id=(select id from upay_payments where reference=$1)",[legacy.reference]);
  upayTx.push(paidTx(legacy.reference)); await returnHit(legacy.reference);
  assert.equal((await reqRow(legacy.reference)).status,'approved');
  // Schema: only the two values, and never without a MOXO test.
  await assert.rejects(()=>pg.query("update adhd_payment_requests set moxo_stages='second' where upay_payment_id=(select id from upay_payments where reference=$1)",[both.reference]));
  await assert.rejects(()=>pg.query("update adhd_payment_requests set moxo_stages='first' where upay_payment_id=(select id from upay_payments where reference=$1)",[none.reference]));
  // Routes and pages carry the choice; old pages default to both stages.
  const cardRoute=fs.readFileSync('app/api/booking/adhd/payment/card/route.ts','utf8'), proofRoute=fs.readFileSync('app/api/booking/adhd/payment/route.ts','utf8');
  for (const src of [cardRoute,proofRoute]) assert.match(src,/moxoStages: z\.enum\(MOXO_STAGES\)\.default\('both'\)/);
  assert.match(proofRoute,/moxo_stages: stages, amount_ils: amountFor\(b\.visitType, moxo, stages\)/);
  assert.match(fs.readFileSync('app/api/booking/adhd/payment/check/route.ts','utf8'),/moxoStages: r\.data\.moxo \? r\.data\.moxo_stages : null/);
  const page=fs.readFileSync('components/booking/PaymentRequest.tsx','utf8');
  assert.match(page,/useState<'none' \| MoxoStages>\('none'\)/,'no MOXO test is chosen by default');
  assert.match(page,/\['none', 'both', 'first'\] as const/); assert.match(page,/moxoStages: moxoChoice/); assert.match(page,/data\.set\('moxoStages', moxoChoice\)/);
  const copy=compile('lib/booking/payment-copy.ts').paymentCopy;
  for (const lang of ['he','ar','en']) {
    const t=copy[lang];
    for (const k of ['moxoNone','moxoBoth','moxoFirst','moxoStagesAsk','moxoBothPaid','moxoFirstPaid']) assert.ok(t[k]&&t[k].length>3,`${lang}.${k}`);
    assert.ok(t.moxoBothPaid.includes('944')&&t.moxoFirstPaid.includes('472')&&t.moxoBoth.includes('800')&&t.moxoFirst.includes('400'),lang);
    assert.ok(!t.moxoMaccabiNote.includes('944'),`${lang}: the prices are on the two choices, not in the note`);
  }
});

test('card schema: proof only for bank/Bit, card-only statuses, approved card rows must be linked', async () => {
  const ins=(o)=>pg.query(`insert into adhd_payment_requests (id,visit_type,fund,moxo,amount_ils,payment_method,child_name,child_id,parent_name,phone,language,proof_path,proof_type,status,ip_hash,upay_payment_id) values (gen_random_uuid(),'assessment','clalit',false,1416,$1,'ab','123456789','cd','+972501234567','he',$2,$3,$4,'h',$5)`,[o.method,o.proof??null,o.proof?'application/pdf':null,o.status,o.pay??null]);
  await assert.rejects(()=>ins({method:'bank',status:'pending'})); // bank needs a proof
  await assert.rejects(()=>ins({method:'card',proof:'p1.pdf',status:'awaiting_card'})); // card never has one
  await assert.rejects(()=>ins({method:'card',status:'pending'})); // card rows never enter the manual proof queue
  await assert.rejects(()=>ins({method:'card',status:'approved'})); // approved card row needs its UPAY payment
  await assert.rejects(()=>ins({method:'bank',proof:'p2.pdf',status:'awaiting_card'}));
  await ins({method:'card',status:'awaiting_card'}); await ins({method:'bank',proof:'p3.pdf',status:'pending'});
  const p=(await pg.query("select id from upay_payments where purpose='adhd_payment' limit 1")).rows[0];
  await assert.rejects(()=>ins({method:'card',status:'card_review',pay:p.id})); // a UPAY payment links to one request only
  const t=(await pg.query("select target_id from upay_payments where purpose='adhd_payment' limit 1")).rows[0];
  await assert.rejects(()=>pg.query("insert into upay_payments(reference,purpose,target_id,expected_amount) values('MK-AAAAAAAAAB','adhd_payment',$1,1)",[t.target_id]));
});

test('reconcile endpoint auth: own secret or Vercel CRON_SECRET, timing-safe, nothing else', () => {
  const h=(o)=>({headers:{get:(n)=>o[n]??null}}); const S='s'.repeat(40);
  assert.equal(card.reconcileAuth(h({}),{UPAY_RECONCILE_SECRET:S}),false);
  assert.equal(card.reconcileAuth(h({'x-reconcile-secret':S}),{UPAY_RECONCILE_SECRET:S}),true);
  assert.equal(card.reconcileAuth(h({'x-reconcile-secret':S+'x'}),{UPAY_RECONCILE_SECRET:S}),false);
  assert.equal(card.reconcileAuth(h({'x-reconcile-secret':'short'}),{UPAY_RECONCILE_SECRET:'short'}),false);
  assert.equal(card.reconcileAuth(h({authorization:`Bearer ${S}`}),{CRON_SECRET:S}),true);
  assert.equal(card.reconcileAuth(h({authorization:`Bearer ${S}`}),{}),false);
  assert.equal(card.reconcileAuth(h({'x-campaign-secret':S}),{CLINIC_CAMPAIGN_SECRET:S}),false);
  const route=fs.readFileSync('app/api/cron/upay-reconcile/route.ts','utf8'); assert.match(route,/if \(!reconcileAuth\(req\) && !\(await consumeSchedulerTicket\(req, 'upay-reconcile'\)\)\) return NextResponse\.json\(\{ error: 'forbidden' \}, \{ status: 403 \}\);/); assert.doesNotMatch(route,/searchParams/);
});

test('card routes: create schema is strict and same-origin; status returns coarse fields only; return goes to the parent page', () => {
  const r=fs.readFileSync('app/api/booking/adhd/payment/card/route.ts','utf8');
  assert.match(r,/req\.headers\.get\('origin'\) !== req\.nextUrl\.origin/); assert.match(r,/moxo: z\.boolean\(\)/); assert.match(r,/consent: z\.literal\(true\), website: z\.literal\(''\)/); assert.match(r,/\.strict\(\)/);
  assert.doesNotMatch(r.slice(r.indexOf('const schema'),r.indexOf('.strict()')),/amount/i); // the client never sends an amount
  assert.doesNotMatch(r,/req\.text\(|req\.json\(/); assert.match(r,/getReader\(\)/); assert.match(r,/size > MAX_BODY/); // bounded stream read
  assert.doesNotMatch(r,/x-real-ip|x-forwarded-for/i); assert.match(r,/ip: req\.ip \|\| 'unknown'/);
  const wf=fs.readFileSync('.github/workflows/upay-reconcile.yml','utf8'); assert.match(wf,/--fail-with-body/); assert.match(wf,/exit 1/);
  const st=fs.readFileSync('app/api/booking/adhd/payment/card/status/route.ts','utf8'); assert.match(st,/reply\(\{ status: s\.status, visitType: s\.visitType, notified: s\.notified \}\)/); assert.match(st,/no-referrer/);
  const ret=fs.readFileSync('app/api/payments/upay/return/route.ts','utf8'); assert.match(ret,/\/book\/adhd\/paid\?ref=/);
  const proof=fs.readFileSync('app/api/booking/adhd/payment/route.ts','utf8'); assert.match(proof,/method: z\.enum\(\['bank', 'bit'\]\)/); // bank/Bit flow unchanged
});
