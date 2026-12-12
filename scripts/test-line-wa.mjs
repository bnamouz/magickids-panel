import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
const require = createRequire(import.meta.url), root = path.resolve(import.meta.dirname, '..');
const cache = new Map();
function compile(relative, overrides = {}) {
  if (cache.has(relative)) return cache.get(relative);
  const filename = path.join(root, relative), source = fs.readFileSync(filename, 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  cache.set(relative, module.exports);
  new Function('require', 'module', 'exports', js)(name => {
    if (name in overrides) return overrides[name];
    if (name.startsWith('@/') || name.startsWith('./')) {
      const base = name.startsWith('@/') ? name.slice(2) : path.relative(root, path.resolve(path.dirname(filename), name));
      return compile(fs.existsSync(path.join(root, base + '.ts')) ? base + '.ts' : base + '/index.ts', overrides);
    }
    return require(name);
  }, module, module.exports);
  cache.set(relative, module.exports);
  return module.exports;
}
const ig = compile('lib/institute-wa/guards.ts');
const lg = compile('lib/line-wa/guards.ts');
const clinic = compile('lib/line-wa/clinic.ts');
const personal = compile('lib/line-wa/personal.ts');
const cal = compile('lib/line-wa/calendar.ts');
const { processLineEvent, SYSTEM_REF_PREFIX } = compile('lib/line-wa/process.ts');

const OWN = { clinic: '972543496656@c.us', personal: '972509955137@c.us' };
let seq = 0;
const payload = ({ line = 'clinic', event = 'message_received', from, to, fromMe = false, body = 'שלום', type = 'chat', id, pushname = 'דנה כהן', referenceId, media } = {}) => {
  from ??= fromMe ? OWN[line] : '972501234567@c.us';
  to ??= fromMe ? '972501234567@c.us' : OWN[line];
  return { event_type: event, instanceId: '194403', referenceId, data: { id: id ?? `${fromMe}_${fromMe ? to : from}_${++seq}`, from, to, author: '', pushname, type, body, fromMe, media, time: 1 } };
};
const ev = (o = {}) => ig.parseEvent(payload(o));
const cfg = (line, over = {}) => ({ ...lg.readLineConfig(line, {}), ...over });

// ---------- Pure guards ----------
test('config: per-line env vars, default shadow, bounded caps', () => {
  assert.equal(lg.readLineConfig('clinic', {}).mode, 'shadow');
  assert.equal(lg.readLineConfig('personal', {}).mode, 'shadow');
  assert.equal(lg.readLineConfig('clinic', { CLINIC_WA_AUTOREPLY: 'on' }).mode, 'on');
  assert.equal(lg.readLineConfig('clinic', { PERSONAL_WA_AUTOREPLY: 'on' }).mode, 'shadow');
  assert.equal(lg.readLineConfig('personal', { PERSONAL_WA_AUTOREPLY: 'OFF' }).mode, 'off');
  assert.equal(lg.readLineConfig('personal', { INSTITUTE_WA_AUTOREPLY: 'on' }).mode, 'shadow');
  const c = lg.readLineConfig('clinic', { CLINIC_WA_CHAT_CAP: '999', CLINIC_WA_IGNORE: '0521111111' });
  assert.equal(c.chatCap, 5); assert.equal(c.takeoverHours, 12); assert.deepEqual(c.ignore, ['972521111111']);
  assert.equal(lg.readLineConfig('personal', {}).chatCap, 2);
});

test('loop guards: groups, @lid, status, all three own numbers, envelopes, wrong line', () => {
  for (const line of ['clinic', 'personal']) {
    const c = cfg(line, { ignore: ['972521111111'] });
    const r = (o) => lg.lineIgnoreReason(ev({ line, ...o }), line, c);
    assert.equal(r({}), null);
    assert.equal(r({ from: '120363000000@g.us' }), 'non_direct');
    assert.equal(r({ from: 'status@broadcast' }), 'non_direct');
    assert.equal(r({ from: '120363@newsletter' }), 'non_direct');
    assert.equal(r({ from: '163969486553100@lid' }), 'non_direct');
    assert.equal(r({ from: '972501234567@lid' }), 'non_direct');
    for (const own of ['972544020043', '972509955137', '972543496656']) {
      assert.equal(r({ from: `${own}@c.us` }), 'internal_number', `${line} inbound from ${own}`);
      assert.equal(r({ fromMe: true, to: `${own}@c.us` }), 'internal_number', `${line} outgoing to ${own}`);
    }
    assert.equal(r({ from: '972521111111@c.us' }), 'internal_number');
    assert.equal(r({ body: 'שלום' + ig.BOT_MARKER }), 'bot_envelope');
    assert.equal(r({ body: '💬 *הודעה חדשה* מ...' }), 'bot_envelope');
    assert.equal(r({ pushname: 'מכון ילדי הקסם' }), 'internal_name');
    assert.equal(r({ pushname: 'מרפאת ד״ר נמוז' }), 'internal_name');
    assert.equal(r({ event: 'message_ack' }), 'not_message_event');
  }
  // An event for the other line's number is never handled here.
  assert.equal(lg.lineIgnoreReason(ev({ line: 'clinic', to: '972509955137@c.us' }), 'clinic', cfg('clinic')), 'wrong_line');
  assert.equal(lg.lineIgnoreReason(ev({ line: 'personal', fromMe: true, from: '972543496656@c.us' }), 'personal', cfg('personal')), 'wrong_line');
});

test('clinic routing: urgent, institute hand-off, blood tests, doctor requests, appointment changes', () => {
  const k = (t) => clinic.routeClinic(t).kind;
  assert.equal(k('הילד לא נושם טוב, דחוף'), 'urgent');
  assert.equal(k('ابني عنده ضيق نفس'), 'urgent');
  assert.equal(k('רציתי לשאול על בדיקת MOXO'), 'institute');
  assert.equal(k('بدي اسأل عن فحص موكسو'), 'institute');
  assert.equal(k('אבחון קשב וריכוז לבן שלי'), 'institute');
  assert.deepEqual(clinic.routeClinic('מתי יש בדיקות דם?'), { kind: 'blood', detail: false });
  assert.deepEqual(clinic.routeClinic('צריך לצום לפני בדיקת דם?'), { kind: 'blood', detail: true });
  assert.deepEqual(clinic.routeClinic('قديش سعر فحص الدم؟'), { kind: 'blood', detail: true });
  assert.deepEqual(clinic.routeClinic('צריך הפניה לבדיקות דם'), { kind: 'blood', detail: true });
  assert.deepEqual(clinic.routeClinic('אפשר מרשם חוזר לאנטיביוטיקה?'), { kind: 'doctor', requestKind: 'prescription' });
  assert.deepEqual(clinic.routeClinic('بدي وصفة للدوا'), { kind: 'doctor', requestKind: 'prescription' });
  assert.deepEqual(clinic.routeClinic('צריך אישור מחלה לגן'), { kind: 'doctor', requestKind: 'letter' });
  assert.deepEqual(clinic.routeClinic('צריך טופס 17'), { kind: 'doctor', requestKind: 'referral' });
  assert.equal(k('אני רוצה לבטל את התור של מחר'), 'appointment_change');
  assert.equal(k('بدي ألغي الدور'), 'appointment_change');
  assert.equal(k('תתקשרו אליי בבקשה'), 'callback');
  assert.equal(k('יש לו חום 39 כמה אקמול לתת?'), 'medical');
  assert.equal(k('رح ابعتلك عن الحرارة'), 'medical');
  assert.equal(k('יש תור פנוי מחר?'), 'booking');
  assert.equal(k('بدي احجز دور'), 'booking');
  assert.equal(k('מתי אתם פתוחים?'), 'hours');
  assert.equal(k('שלום, תודה רבה'), 'general');
  assert.equal(clinic.clinicFlagReason({ kind: 'institute' }), 'institute_handoff');
  assert.equal(clinic.clinicFlagReason({ kind: 'doctor', requestKind: 'form' }), 'doctor_request: form');
  assert.equal(clinic.clinicFlagReason({ kind: 'booking' }), null);
  assert.equal(clinic.clinicFlagReason({ kind: 'blood', detail: false }), null);
});

test('clinic texts: hours from the booking engine, blood tests Wednesday only, no prices or HMO rules', () => {
  const he = clinic.hoursMessage('he');
  assert.match(he, /ראשון: סגור/);
  assert.match(he, /שני: 10:00–15:30/);
  assert.match(he, /שלישי: 16:00–20:00/);
  assert.match(he, /רביעי: 10:00–13:30 \(בדיקות דם 07:30–09:00\)/);
  assert.match(he, /תופיק זיאד 21, שפרעם/);
  assert.match(he, /04-871-7911/);
  assert.match(clinic.hoursMessage('ar'), /توفيق زياد 21/);
  // Staff overrides are shown.
  const now = new Date('2026-12-08T10:00:00Z');
  assert.match(clinic.hoursMessage('he', { '2026-12-09': { closed: true } }, now), /שינויים בימים הקרובים:\nרביעי 9\.12: סגור/);
  assert.match(clinic.CLINIC_TEMPLATES.bloodHours.he, /רביעי בין 07:30 ל־09:00/);
  const all = JSON.stringify(clinic.CLINIC_TEMPLATES) + clinic.hoursMessage('he') + clinic.hoursMessage('ar') + JSON.stringify(personal.PERSONAL_TEMPLATES);
  assert.doesNotMatch(all, /₪|ש"ח|ש״ח|שקל|شيكل|מכבי|כללית|מאוחדת|לאומית|مكابي|كلاليت|קופ[הת]/);
  assert.match(clinic.CLINIC_TEMPLATES.institute.he, /054-402-0043/);
  assert.match(clinic.clinicSystemPrompt('he', false), /לעולם אין לנקוב במחירים או בכללי קופות חולים/);
  // Wednesday evening is the institute (ADHD clinic), not pediatrics; Tuesday evening stays pediatrics.
  assert.match(he, /רביעי בערב \(16:00–20:00\) הרופא נמצא במכון.*054-402-0043/);
  assert.match(clinic.hoursMessage('ar'), /الأربعاء المسا \(16:00–20:00\).*054-402-0043/);
  assert.doesNotMatch(he, /רביעי: [^\n]*16:00/);
  assert.equal(clinic.routeClinic('אתם פתוחים ברביעי בערב?').kind, 'hours');
  assert.equal(clinic.routeClinic('فاتحين الأربعاء المسا؟').kind, 'hours');
  assert.equal(clinic.routeClinic('יש תור ביום רביעי ב-16:00?').kind, 'hours');
  const prompt = clinic.clinicSystemPrompt('he', false);
  assert.match(prompt, /ביום רביעי 16:00–20:00 הרופא במכון/);
  assert.match(prompt, /יום שלישי 16:00–20:00 הוא כן מרפאת ילדים/);
  assert.match(prompt, /בדיקות דם: רק ביום רביעי 07:30–09:00/);
  assert.doesNotMatch(clinic.CLINIC_TEMPLATES.bloodHours.he + clinic.CLINIC_TEMPLATES.bloodQuestion.he, /צום|זכא|הפני|מחיר/);
  // Slots: future only, one per day, max three.
  const slots = ['2026-12-08T10:05:00Z', '2026-12-08T15:00:00Z', '2026-12-08T15:10:00Z', '2026-12-10T15:00:00Z', '2026-12-11T08:00:00Z', '2026-12-12T08:00:00Z'];
  assert.deepEqual(clinic.pickSlots(slots, now), ['2026-12-08T15:00:00Z', '2026-12-10T15:00:00Z', '2026-12-11T08:00:00Z']);
  assert.equal(clinic.formatSlot('2026-12-08T15:00:00Z', 'he'), 'יום ג׳ 8.12 בשעה 17:00');
  assert.match(clinic.bookingMessage('he', ['2026-12-08T15:00:00Z']), /book\/pediatrics\?lang=he/);
});

test('clinic model output is validated; URLs removed; invalid → null', () => {
  assert.equal(clinic.validateClinicModel('not json'), null);
  assert.equal(clinic.validateClinicModel({ reply: '' }), null);
  assert.deepEqual(clinic.validateClinicModel({ reply: 'בכיף. https://evil.example' }), { reply: 'בכיף.', needs_staff: false, reason: '' });
});

test('personal classification: clinical vs personal, insistence', () => {
  assert.equal(personal.personalTopic('יש לבן שלי חום מאתמול'), 'clinic');
  assert.equal(personal.personalTopic('בדي دور عند الدكتور'.replace('בדي', 'بدي')), 'clinic');
  assert.equal(personal.personalTopic('רציתי לשאול על MOXO'), 'institute');
  assert.equal(personal.personalTopic('הילד לא נושם'), 'urgent');
  assert.equal(personal.personalTopic('מה נשמע אחי? באים מחר לארוחה?'), null);
  assert.equal(personal.personalTopic('كيفك يا دكتور، شو الأخبار'), null);
  assert.equal(personal.personalTopic('יום הולדת שמח!'), null);
  assert.equal(personal.isInsistence('אני רוצה לדבר עם הרופא בעצמו'), true);
  assert.equal(personal.isInsistence('بدي احكي مع الدكتور شخصيا'), true);
  assert.equal(personal.isInsistence('מה שלומך?'), false);
  assert.equal(personal.validatePersonalClass('{"topic":"personal"}'), 'personal');
  assert.equal(personal.validatePersonalClass('{"topic":"x"}'), null);
});

test('calendar task: no message text, last four digits only', () => {
  const t = cal.buildCalendarTask({ line: 'clinic', chatPhone: '972501234567', name: 'דנה כהן', reason: 'doctor_request', kind: 'prescription' });
  assert.equal(t.phone_last4, '4567');
  assert.equal(t.first_name, 'דנה');
  assert.equal(t.summary, 'וואטסאפ מרפאה: בקשה לרופא (מרשם/מכתב/הפניה/טופס) · מרשם · דנה · 4567');
  assert.equal(cal.calendarReason('doctor_request: letter'), 'doctor_request');
  assert.equal(cal.calendarReason('owner_requested'), 'owner_requested');
  assert.equal(cal.calendarReason('urgent'), null);
});

// ---------- Full processing against the real migration (PGlite) ----------
async function setup(line, { patients = [] } = {}) {
  const pg = new PGlite();
  await pg.exec('create role anon; create role authenticated; create role service_role;');
  await pg.exec(fs.readFileSync(path.join(root, 'supabase/migrations/20261208170000_line_wa_bots.sql'), 'utf8'));
  await pg.exec(fs.readFileSync(path.join(root, 'supabase/migrations/20261211180000_line_wa_distress.sql'), 'utf8'));
  const q = async (sql, params = []) => (await pg.query(sql, params)).rows;
  const iso = (v) => v?.toISOString?.() ?? v ?? null;
  const store = {
    async claim(row) {
      const prev = (await q('select chat_phone,paused_until,needs_staff,language,bot_stopped_at from line_wa_chats where line=$1 and chat_phone=$2', [line, row.chat_phone]))[0] ?? null;
      await q(`insert into line_wa_chats(line,chat_phone,chat_id,name,last_inbound_at,last_preview) values($1,$2,$3,nullif($4,''),case when $5='inbound' then now() end,$6)
        on conflict(line,chat_phone) do update set name=coalesce(excluded.name,line_wa_chats.name), last_inbound_at=coalesce(excluded.last_inbound_at,line_wa_chats.last_inbound_at)`, [line, row.chat_phone, row.chat_id, row.name, row.direction, row.body.slice(0, 200)]);
      try {
        const [m] = await q('insert into line_wa_messages(line,chat_phone,direction,status,provider_id,body,type,mode,meta) values($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id', [line, row.chat_phone, row.direction, row.status, row.provider_id, row.body, row.type, row.mode, row.meta]);
        return { status: 'claimed', id: m.id, previous: prev && { ...prev, paused_until: iso(prev.paused_until), bot_stopped_at: iso(prev.bot_stopped_at) } };
      } catch (e) { if (e.code === '23505') return { status: 'duplicate' }; throw e; }
    },
    recentBot: (c) => q("select id,reference_id,body from line_wa_messages where line=$1 and chat_phone=$2 and direction='bot' and created_at>now()-interval '30 minutes'", [line, c]),
    async botRepliedSince(c, minutes) { return (await q("select count(*)::int n from line_wa_messages where line=$1 and chat_phone=$2 and direction='bot' and status in ('shadow','sending','sent','uncertain') and created_at>now()-make_interval(mins=>$3)", [line, c, minutes]))[0].n > 0; },
    async updateMessage(id, p) { await q('update line_wa_messages set status=coalesce($2,status), send_id=coalesce($3,send_id), meta=meta||$4, body=coalesce($5,body) where id=$1', [id, p.status ?? null, p.send_id ?? null, p.meta ?? {}, p.body ?? null]); },
    history: (c, n, ex) => q("select direction,body,status from (select * from line_wa_messages where line=$1 and chat_phone=$2 and id<>$4 and direction in ('inbound','bot','staff') order by created_at desc limit $3) x order by created_at", [line, c, n, ex]),
    async pause(c, until, reason) { await q('update line_wa_chats set paused_until=$3, paused_reason=$4 where line=$1 and chat_phone=$2 and (paused_until is null or paused_until < $3)', [line, c, until.toISOString(), reason]); if (reason === 'staff_takeover') await q('update line_wa_chats set needs_staff=false, handled_at=now() where line=$1 and chat_phone=$2 and needs_staff', [line, c]); },
    async flag(c, reason) { await q('update line_wa_chats set needs_staff=true, staff_reason=$3 where line=$1 and chat_phone=$2', [line, c, reason]); },
    async stop(c) { await q('update line_wa_chats set bot_stopped_at=now() where line=$1 and chat_phone=$2 and bot_stopped_at is null', [line, c]); },
    async reserve(a) { return (await q('select line_wa_reserve_reply($1,$2,$3,$4,$5,$6,$7,$8,$9) as r', [line, a.chat_phone, a.body, a.mode, a.type, a.chatCap, a.globalCap, a.windowMinutes, a.meta]))[0].r; },
    async isPatient(c) { return patients.includes(c); },
    async calendarTask(t) {
      try { const [r] = await q('insert into wa_calendar_tasks(line,chat_phone,first_name,phone_last4,reason,summary,mode,priority) values($1,$2,$3,$4,$5,$6,$7,$8) returning id', [t.line, t.chat_phone, t.first_name, t.phone_last4, t.reason, t.summary, t.mode, t.priority]); return { id: r.id }; }
      catch (e) { if (e.code === '23505') return null; throw e; }
    },
    async markTaskSynced(id, g) { await q('update wa_calendar_tasks set synced_at=now(), google_task_id=$2 where id=$1', [id, g]); },
  };
  const sent = [], ownerTasks = [];
  const send = async (m) => { sent.push(m); return { ok: true, id: String(1000 + sent.length) }; };
  let modelCalls = 0, classifierCalls = 0, modelOut = { reply: 'בשמחה, נשמח לעזור.', needs_staff: false, reason: '' }, classOut = 'clinic';
  const deps = (over = {}) => ({
    line, store, send, config: cfg(line, { mode: 'on' }), now: () => new Date('2026-12-08T10:00:00Z'),
    clinicModel: async (m) => { modelCalls++; assert.equal(m[0].role, 'system'); return modelOut; },
    personalClassifier: async () => { classifierCalls++; return classOut; },
    slots: async () => ['2026-12-08T15:00:00Z', '2026-12-10T15:00:00Z'],
    overrides: async () => ({}),
    ownerTask: async (t) => { ownerTasks.push(t); return { taskId: 'g1' }; },
    ...over,
  });
  return { q, store, sent, ownerTasks, deps, setModel: (m) => { modelOut = m; }, setClass: (c) => { classOut = c; }, calls: () => ({ model: modelCalls, classifier: classifierCalls }) };
}
const chat = (t, phone = '972501234567') => t.q('select * from line_wa_chats where chat_phone=$1', [phone]).then(r => r[0]);

test('clinic dedupe: same provider id replies once; sends only to the writer with mkbot reference', async () => {
  const t = await setup('clinic');
  const p = payload({ id: 'DUP1', body: 'יש תור פנוי?' });
  assert.equal((await processLineEvent(ig.parseEvent(p), t.deps())).action, 'sent');
  assert.equal((await processLineEvent(ig.parseEvent(p), t.deps())).action, 'duplicate');
  assert.equal((await processLineEvent(ig.parseEvent({ ...p, event_type: 'message_create' }), t.deps())).action, 'duplicate');
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].toPhone, '+972501234567');
  assert.match(t.sent[0].referenceId, /^mkbot-[0-9a-f]{32}$/);
  assert.match(t.sent[0].body, /book\/pediatrics/);
  assert.match(t.sent[0].body, /יום ג׳ 8\.12 בשעה 17:00/);
  assert.ok(t.sent[0].body.endsWith(ig.BOT_MARKER));
  assert.equal(t.calls().model, 0);
});

test('clinic modes: off logs only; shadow drafts and never sends', async () => {
  const t = await setup('clinic');
  assert.equal((await processLineEvent(ev({ from: '972501111111@c.us' }), t.deps({ config: cfg('clinic', { mode: 'off' }) }))).action, 'logged');
  assert.equal((await processLineEvent(ev({ from: '972502222222@c.us', body: 'מתי פתוחים?' }), t.deps({ config: cfg('clinic', { mode: 'shadow' }) }))).action, 'shadow');
  assert.equal(t.sent.length, 0);
  const rows = await t.q('select direction,status,mode,line from line_wa_messages order by created_at');
  assert.deepEqual(rows.map(x => `${x.line}:${x.direction}:${x.status}:${x.mode}`), ['clinic:inbound:received:off', 'clinic:inbound:received:shadow', 'clinic:bot:shadow:shadow']);
});

test('clinic loop proof: own echoes never answered, never pause; envelopes ignored', async () => {
  const t = await setup('clinic');
  await processLineEvent(ev({ body: 'מתי פתוחים?' }), t.deps());
  const reply = t.sent[0];
  assert.equal((await processLineEvent(ev({ event: 'message_create', fromMe: true, body: reply.body, referenceId: reply.referenceId }), t.deps())).action, 'bot_echo');
  assert.equal((await processLineEvent(ev({ event: 'message_create', fromMe: true, body: reply.body.replace(ig.BOT_MARKER, '') }), t.deps())).action, 'bot_echo');
  assert.equal((await processLineEvent(ev({ from: '972543496656@c.us', body: reply.body }), t.deps())).reason, 'internal_number');
  assert.equal((await processLineEvent(ev({ body: reply.body }), t.deps())).reason, 'bot_envelope');
  assert.equal((await chat(t)).paused_until, null);
  assert.equal(t.sent.length, 1);
});

test('clinic takeover: staff typing pauses 12h; automated mksys- sends do not', async () => {
  const t = await setup('clinic');
  await processLineEvent(ev({ body: 'מתי פתוחים?' }), t.deps());
  // A confirmation/reminder from the system: the bot keeps answering this chat.
  assert.equal((await processLineEvent(ev({ event: 'message_create', fromMe: true, body: 'תזכורת לתור מחר', referenceId: `${SYSTEM_REF_PREFIX}abc` }), t.deps())).action, 'system_send');
  assert.equal((await chat(t)).paused_until, null);
  assert.equal((await processLineEvent(ev({ body: 'יש תור פנוי?' }), t.deps())).action, 'sent');
  // Staff typing on the phone.
  const r = await processLineEvent(ev({ event: 'message_create', fromMe: true, body: 'שלום, כאן המזכירה' }), t.deps());
  assert.equal(r.action, 'staff_takeover');
  assert.equal(new Date(r.reason).toISOString(), '2026-12-08T22:00:00.000Z');
  const p = await processLineEvent(ev({ body: 'תודה' }), t.deps());
  assert.deepEqual([p.action, p.reason], ['skipped', 'paused']);
  assert.equal((await chat(t)).staff_reason, 'reply_while_paused');
  assert.equal(t.sent.length, 2);
});

test('clinic hand-offs: institute topics, doctor requests (+ owner task), blood questions, appointment changes', async () => {
  const t = await setup('clinic');
  const a = await processLineEvent(ev({ from: '972501000001@c.us', body: 'רציתי לקבוע בדיקת MOXO' }), t.deps());
  assert.equal(a.action, 'sent');
  assert.match(a.reply, /054-402-0043/);
  assert.equal((await chat(t, '972501000001')).staff_reason, 'institute_handoff');

  const d = await processLineEvent(ev({ from: '972501000002@c.us', body: 'אפשר מרשם חוזר בבקשה?', pushname: 'סמיר' }), t.deps());
  assert.match(d.reply, /את המרשם מוציא ד״ר נמוז בעצמו/);
  assert.equal((await chat(t, '972501000002')).staff_reason, 'doctor_request: prescription');
  const [task] = await t.q('select * from wa_calendar_tasks');
  assert.equal(task.reason, 'doctor_request'); assert.equal(task.phone_last4, '0002'); assert.equal(task.mode, 'on');
  assert.ok(task.synced_at); assert.equal(task.google_task_id, 'g1');
  assert.doesNotMatch(task.summary, /אפשר מרשם חוזר/);
  assert.equal(t.ownerTasks.length, 1);

  const b = await processLineEvent(ev({ from: '972501000003@c.us', body: 'צריך לבוא בצום לבדיקת דם?' }), t.deps());
  assert.match(b.reply, /רביעי בין 07:30 ל־09:00/);
  assert.match(b.reply, /צוות המרפאה יענה/);
  assert.doesNotMatch(b.reply, /צום|לצום/);
  assert.equal((await chat(t, '972501000003')).staff_reason, 'blood_test_question');

  const b2 = await processLineEvent(ev({ from: '972501000006@c.us', body: 'מתי בדיקות דם?' }), t.deps());
  assert.equal(b2.reply.replace(ig.BOT_MARKER, ''), clinic.CLINIC_TEMPLATES.bloodHours.he);
  assert.equal((await chat(t, '972501000006')).needs_staff, false);

  const c = await processLineEvent(ev({ from: '972501000004@c.us', body: 'بدي ألغي الدور تبع بكرا' }), t.deps());
  assert.match(c.reply, /حوّلت طلبكم بخصوص الدور/);
  assert.equal((await chat(t, '972501000004')).staff_reason, 'appointment_change');

  const u = await processLineEvent(ev({ from: '972501000005@c.us', body: 'דחוף! הילד מפרכס' }), t.deps());
  assert.match(u.reply, /101/);
  assert.equal(t.calls().model, 0);
  // Only ever replied to the chats that wrote.
  assert.ok(t.sent.every(m => /^\+97250100000\d$/.test(m.toPhone)));
});

test('clinic shadow: owner task only recorded, never created', async () => {
  const t = await setup('clinic');
  await processLineEvent(ev({ body: 'צריך מכתב לבית ספר', pushname: 'Lina' }), t.deps({ config: cfg('clinic', { mode: 'shadow' }) }));
  const [task] = await t.q('select mode,synced_at from wa_calendar_tasks');
  assert.deepEqual(task, { mode: 'shadow', synced_at: null });
  assert.equal(t.ownerTasks.length, 0);
  assert.equal(t.sent.length, 0);
});

test('clinic flagged chat stays silent on staff topics; model failure flags and sends nothing', async () => {
  const t = await setup('clinic');
  await processLineEvent(ev({ body: 'צריך טופס 17' }), t.deps());
  assert.equal((await processLineEvent(ev({ body: 'ועוד מרשם' }), t.deps())).reason, 'needs_staff');
  assert.equal((await t.q('select count(*)::int n from wa_calendar_tasks'))[0].n, 1);
  // Plain information still answered.
  assert.equal((await processLineEvent(ev({ body: 'מתי אתם פתוחים?' }), t.deps())).action, 'sent');
  const t2 = await setup('clinic');
  t2.setModel(null);
  const r = await processLineEvent(ev({ body: 'שלום, שאלה כללית' }), t2.deps());
  assert.deepEqual([r.action, r.reason], ['skipped', 'ai_failed']);
  assert.equal((await chat(t2)).staff_reason, 'ai_failed');
  assert.equal(t2.sent.length, 0);
});

test('clinic caps and burst guard; send timeout = uncertain, never resent', async () => {
  const t = await setup('clinic');
  const c = cfg('clinic', { mode: 'on', chatCap: 2 });
  assert.equal((await processLineEvent(ev({ body: 'יש תור פנוי?' }), t.deps({ config: c }))).action, 'sent');
  assert.equal((await processLineEvent(ev({ body: 'יש תור פנוי מחר?' }), t.deps({ config: c }))).reason, 'duplicate_reply');
  assert.equal((await processLineEvent(ev({ body: 'מתי פתוחים?' }), t.deps({ config: c }))).action, 'sent');
  assert.equal((await processLineEvent(ev({ body: 'שאלה כללית' }), t.deps({ config: c }))).reason, 'chat_cap');
  assert.equal((await chat(t)).staff_reason, 'auto_reply_cap');
  const t2 = await setup('clinic');
  const r = await processLineEvent(ev({ body: 'מתי פתוחים?' }), t2.deps({ send: async () => ({ ok: false, error: 'send_uncertain' }) }));
  assert.equal(r.action, 'uncertain');
  assert.equal((await chat(t2)).staff_reason, 'send_uncertain');
  const [bot] = await t2.q("select status from line_wa_messages where direction='bot'");
  assert.equal(bot.status, 'uncertain');
});

test('clinic voice notes are transcribed and answered like text', async () => {
  const t = await setup('clinic');
  const r = await processLineEvent(ev({ type: 'ptt', body: '', media: 'https://cdn.example/v.ogg' }), t.deps({ transcribe: async () => 'מתי אתם פתוחים?' }));
  assert.equal(r.action, 'sent');
  assert.match(r.reply, /שעות המרפאה/);
});

test('personal: friends, family and unknown non-clinical senders get complete silence, no flag, no model', async () => {
  const t = await setup('personal');
  for (const body of ['מה נשמע אחי? באים מחר?', 'كيفك يا دكتور، شو الأخبار', 'יום הולדת שמח!', 'בדיוק חזרתי מהעבודה']) {
    const r = await processLineEvent(ev({ line: 'personal', body }), t.deps());
    assert.deepEqual([r.action, r.reason], ['skipped', 'personal_silent'], body);
  }
  const r2 = await processLineEvent(ev({ line: 'personal', type: 'ptt', body: '', media: 'https://cdn.example/v.ogg' }), t.deps({ transcribe: async () => { throw new Error('must not transcribe friends'); } }));
  assert.equal(r2.reason, 'personal_non_text');
  assert.equal(t.sent.length, 0);
  assert.equal((await chat(t)).needs_staff, false);
  assert.deepEqual(t.calls(), { model: 0, classifier: 0 });
  assert.equal((await t.q("select count(*)::int n from line_wa_messages where direction='bot'"))[0].n, 0);
});

test('personal: clinical message → redirect to the clinic number; MOXO → institute; never forwarded', async () => {
  const t = await setup('personal');
  const r = await processLineEvent(ev({ line: 'personal', body: 'שלום דוקטור, לבן שלי יש חום מאתמול' }), t.deps());
  assert.equal(r.action, 'sent');
  assert.match(r.reply, /054-349-6656/);
  const m = await processLineEvent(ev({ line: 'personal', from: '972502000000@c.us', body: 'بدي اسأل عن فحص موكسو' }), t.deps());
  assert.match(m.reply, /054-402-0043/);
  assert.deepEqual(t.sent.map(s => s.toPhone), ['+972501234567', '+972502000000']);
  assert.equal((await chat(t)).needs_staff, false);
});

test('personal: known patient with a non-clinical text → classifier decides; personal/unsure/failure → silent', async () => {
  const t = await setup('personal', { patients: ['972501234567'] });
  t.setClass('personal');
  assert.equal((await processLineEvent(ev({ line: 'personal', body: 'תודה רבה על הכול' }), t.deps())).reason, 'personal_silent');
  t.setClass(null);
  assert.equal((await processLineEvent(ev({ line: 'personal', body: 'אפשר שאלה?' }), t.deps())).reason, 'personal_silent');
  t.setClass('clinic');
  assert.equal((await processLineEvent(ev({ line: 'personal', body: 'אפשר שאלה קטנה?' }), t.deps())).action, 'sent');
  assert.equal(t.sent.length, 1);
});

test('personal insistence: explicit, or asking again after a redirect → owner_requested, bot silent for good', async () => {
  const t = await setup('personal');
  await processLineEvent(ev({ line: 'personal', body: 'צריך מרשם לאנטיביוטיקה' }), t.deps());
  assert.equal(t.sent.length, 1);
  const again = await processLineEvent(ev({ line: 'personal', body: 'אבל צריך את המרשם היום' }), t.deps());
  assert.deepEqual([again.action, again.reason], ['skipped', 'owner_requested']);
  const c = await chat(t);
  assert.equal(c.staff_reason, 'owner_requested'); assert.ok(c.bot_stopped_at);
  const [task] = await t.q('select reason,line,phone_last4 from wa_calendar_tasks');
  assert.deepEqual(task, { reason: 'owner_requested', line: 'personal', phone_last4: '4567' });
  assert.equal(t.ownerTasks.length, 1);
  // Even a fresh clinical question no longer gets a reply.
  assert.equal((await processLineEvent(ev({ line: 'personal', body: 'יש לו חום' }), t.deps())).reason, 'stopped');
  assert.equal(t.sent.length, 1);

  const t2 = await setup('personal', { patients: ['972501234567'] });
  const r = await processLineEvent(ev({ line: 'personal', body: 'אני רוצה לדבר עם הרופא בעצמו' }), t2.deps());
  assert.equal(r.reason, 'owner_requested');
  assert.equal(t2.sent.length, 0);
  assert.equal((await chat(t2)).staff_reason, 'owner_requested');
  // A friend saying "only with you" without any clinical context stays silent and is not flagged.
  const t3 = await setup('personal');
  assert.equal((await processLineEvent(ev({ line: 'personal', body: 'רק איתך אני מדבר על זה' }), t3.deps())).reason, 'personal_silent');
  assert.equal((await chat(t3)).needs_staff, false);
});

test('personal: owner typing pauses that chat; replies during the pause are not flagged', async () => {
  const t = await setup('personal');
  assert.equal((await processLineEvent(ev({ line: 'personal', event: 'message_create', fromMe: true, body: 'אהלן' }), t.deps())).action, 'staff_takeover');
  const r = await processLineEvent(ev({ line: 'personal', body: 'יש לו חום' }), t.deps());
  assert.equal(r.reason, 'paused');
  assert.equal((await chat(t)).needs_staff, false);
  assert.equal(t.sent.length, 0);
});

test('lines are isolated: same phone on clinic and personal keeps separate chats', async () => {
  const pg = new PGlite();
  await pg.exec('create role anon; create role authenticated; create role service_role;');
  await pg.exec(fs.readFileSync(path.join(root, 'supabase/migrations/20261208170000_line_wa_bots.sql'), 'utf8'));
  await pg.exec("insert into line_wa_chats(line,chat_phone) values ('clinic','972501234567'),('personal','972501234567')");
  await pg.exec("insert into line_wa_messages(line,chat_phone,direction,provider_id,mode) values ('clinic','972501234567','inbound','X1','on'),('personal','972501234567','inbound','X1','on')");
  await assert.rejects(pg.exec("insert into line_wa_messages(line,chat_phone,direction,provider_id,mode) values ('clinic','972501234567','inbound','X1','on')"), /duplicate key/);
  await assert.rejects(pg.exec("insert into line_wa_chats(line,chat_phone) values ('institute','972501234567')"), /check constraint/);
  const r = (await pg.query("select line_wa_reserve_reply('personal','972501234567','x','on','chat',5,60,60,'{}') as r")).rows[0].r;
  assert.equal(r.result, 'ok');
  assert.equal((await pg.query("select count(*)::int n from line_wa_messages where line='clinic' and direction='bot'")).rows[0].n, 0);
});

// ---------- Knowledge base and privacy guard ----------
const privacy = compile('lib/line-wa/privacy.ts');
const site = compile('lib/line-wa/knowledge/site.ts');
const faqMod = compile('lib/line-wa/knowledge/faq.ts');
const KNOWLEDGE_MIGRATION = 'supabase/migrations/20261210120000_line_wa_knowledge.sql';

test('site knowledge: public facts only, every entry sourced, hours from the booking engine', () => {
  const all = site.SITE_KNOWLEDGE;
  assert.ok(all.length >= 12);
  for (const k of all) {
    assert.ok(k.he && k.ar && k.topic, k.id);
    assert.match(k.source, /^(https:\/\/(magickidsinstitute\.com|drbaseem\.com)\/|lib\/)/, k.id);
    // Prices / HMO rules only in entries marked as published on the site, with a public URL.
    if (/₪|מכבי|מבוטחי|מאוחדת|לאומית|קופ/.test(k.he)) { assert.equal(k.published_price || k.id === 'booking' || k.id === 'doctor_request', true, k.id); assert.match(k.source, /^https:\/\//, k.id); }
  }
  const text = site.siteKnowledgeText('he') + site.siteKnowledgeText('ar');
  assert.match(text, /04-871-7911/); assert.match(text, /054-349-6656/); assert.match(text, /תופיק זיאד 21/);
  // The owner's personal number (published on drbaseem.com/contact) is never part of the bot's knowledge.
  assert.doesNotMatch(text, /050-?995-?5137|0509955137/);
  assert.doesNotMatch(text, /\d{7,}/);
  // Published hours on magickidsinstitute.com/he/booking.html match lib/booking/schedule.ts.
  assert.deepEqual(clinic.weeklyHours('he'), ['ראשון: סגור', 'שני: 10:00–15:30', 'שלישי: 16:00–20:00', 'רביעי: 10:00–13:30 (בדיקות דם 07:30–09:00)', 'חמישי: 17:00–20:00', 'שישי: 09:30–12:30', 'שבת: 09:30–12:30']);
});

test('privacy: requests for results, diagnoses, others\' appointments or details are detected (he/ar)', () => {
  for (const s of ['מה התוצאות של בדיקת הדם?', 'הגיעו תשובות הבדיקה?', 'מה האבחנה של הבן שלי', 'מתי התור של אחמד?', 'תשלחו לי את הטלפון של המורה', 'מה ת.ז של הילד שלי', 'שו طلع بالفحص؟ بدي النتائج', 'وصلت نتيجة التحليل؟', 'شو التشخيص؟', 'بدي رقم تلفون ام سامي', 'ابن اختي اجا عندكم اليوم؟'])
    assert.ok(privacy.privateDataRequest(s), s);
  for (const s of ['מתי אתם פתוחים?', 'יש תור פנוי מחר?', 'מה הכתובת?', 'ايمتى فاتحين؟', 'بدي احجز دور', 'צריך מרשם'])
    assert.equal(privacy.privateDataRequest(s), null, s);
  assert.equal(clinic.routeClinic('מה התוצאות של בדיקת הדם?').kind, 'private');
  assert.equal(clinic.routeClinic('דחוף! מה התוצאות?').kind, 'urgent');
  assert.equal(clinic.clinicFlagReason({ kind: 'private', privateKind: 'results' }), 'private_data_request');
  for (const l of ['he', 'ar']) assert.doesNotMatch(privacy.PRIVACY_TEMPLATES.clinic[l] + privacy.PRIVACY_TEMPLATES.personal[l], /₪|מכבי|קופ|\d{7,}/);
});

test('privacy: model replies with non-public numbers or e-mails are blocked', () => {
  assert.equal(privacy.replyLeak('התקשרו 04-871-7911 או וואטסאפ 054-349-6656, במכון 054-402-0043, בחירום 101.'), null);
  assert.equal(privacy.replyLeak('כתבו ל-magickids@magickidsinstitute.com'), null);
  assert.equal(privacy.replyLeak('מספר הטלפון של אמא שלו 052-123-4567'), 'phone_or_id');
  assert.equal(privacy.replyLeak('ת.ז 203456789'), 'id_number');
  assert.equal(privacy.replyLeak('השלב השני ב-050 995 5137'), 'phone_or_id');
  assert.equal(privacy.replyLeak('כתבו ל-someone@gmail.com'), 'email');
  const v = clinic.validateClinicModel({ reply: 'הטלפון של המורה 0521234567', needs_staff: false, reason: '' });
  assert.deepEqual(v, { reply: '', needs_staff: true, reason: 'privacy_blocked: phone_or_id' });
  assert.equal(privacy.scrubPersonal('שלחו ל 0521234567 או 04-871-7911'), 'שלחו ל [מספר] או 04-871-7911');
});

test('clinic: private-data request → privacy template + staff flag, no model call; flagged chat stays silent', async () => {
  const t = await setup('clinic');
  const r = await processLineEvent(ev({ body: 'הגיעו התוצאות של בדיקת הדם של הבת שלי?' }), t.deps());
  assert.equal(r.action, 'sent');
  assert.equal(r.reply.replace(ig.BOT_MARKER, ''), privacy.PRIVACY_TEMPLATES.clinic.he);
  assert.equal((await chat(t)).staff_reason, 'private_data_request: results');
  const a = await processLineEvent(ev({ from: '972501000009@c.us', body: 'بدي أعرف شو التشخيص تبع ابني' }), t.deps());
  assert.equal(a.reply.replace(ig.BOT_MARKER, ''), privacy.PRIVACY_TEMPLATES.clinic.ar);
  assert.equal(t.calls().model, 0);
  assert.equal((await processLineEvent(ev({ body: 'ומה התשובות של הבדיקה?' }), t.deps())).reason, 'needs_staff');
  assert.equal((await t.q('select count(*)::int n from wa_calendar_tasks'))[0].n, 0);
  assert.ok(t.sent.every((m) => !/\d{9}/.test(m.body.replace(/054-349-6656|04-871-7911/g, ''))));
});

test('clinic: model reply leaking a number is never sent; staff template + flag', async () => {
  const t = await setup('clinic');
  t.setModel(clinic.validateClinicModel({ reply: 'אפשר לפנות לאמא של יוסי 0521234567', needs_staff: false, reason: '' }));
  const r = await processLineEvent(ev({ body: 'שלום, שאלה כללית' }), t.deps());
  assert.equal(r.reply.replace(ig.BOT_MARKER, ''), clinic.CLINIC_TEMPLATES.staff.he);
  assert.doesNotMatch(r.reply, /0521234567/);
  assert.match((await chat(t)).staff_reason, /privacy_blocked/);
});

test('clinic prompt: site knowledge + only approved FAQ; privacy and existing rules kept', async () => {
  const rows = [
    { slug: 'a', line: 'clinic', kind: 'faq', approved: true, topic: 't', question_he: 'שאלה מאושרת', answer_he: 'תשובה מאושרת 0521234567', answer_ar: 'جواب معتمد' },
    { slug: 'b', line: 'clinic', kind: 'faq', approved: false, topic: 't', question_he: 'שאלה לא מאושרת', answer_he: 'תשובה לא מאושרת', answer_ar: null },
    { slug: 'c', line: 'personal', kind: 'faq', approved: true, topic: 't', question_he: 'שאלה של הקו האישי', answer_he: 'x', answer_ar: null },
    { slug: 'd', line: 'both', kind: 'faq', approved: true, topic: 't', question_he: 'שאלה משותפת', answer_he: 'y', answer_ar: null },
  ];
  const faq = faqMod.approvedFaq(rows, 'clinic');
  assert.deepEqual(faq.map((f) => f.slug), ['a', 'd']);
  assert.equal(faq[0].answer_he, 'תשובה מאושרת [מספר]');
  const p = clinic.clinicSystemPrompt('he', false, faq);
  assert.match(p, /שאלה מאושרת/); assert.match(p, /שאלה משותפת/);
  assert.doesNotMatch(p, /לא מאושרת|הקו האישי|0521234567/);
  assert.match(p, /לעולם אין לנקוב במחירים או בכללי קופות חולים/);
  assert.match(p, /פרטיות: לעולם אין למסור מידע על אדם מסוים/);
  assert.match(p, /בשם המרפאה של ד"ר בסים נמוז/);
  assert.match(p, /תופיק זיאד 21/); assert.match(p, /magickidsinstitute\.com\/he\/booking\.html/);
  assert.doesNotMatch(clinic.clinicSystemPrompt('he', false), /תשובות שאושרו/);
  assert.match(clinic.clinicSystemPrompt('ar', false, faq), /جواب معتمد/);
  // Wired through processing: the model receives the approved FAQ in its system message.
  const t = await setup('clinic');
  let seen = '';
  await processLineEvent(ev({ body: 'שלום, שאלה כללית' }), t.deps({ faq: async () => faq, clinicModel: async (m) => { seen = m[0].content; return { reply: 'בשמחה', needs_staff: false, reason: '' }; } }));
  assert.match(seen, /שאלה מאושרת/);
  // FAQ loader failure never blocks the reply.
  const r = await processLineEvent(ev({ from: '972501000010@c.us', body: 'שלום, שאלה כללית' }), t.deps({ faq: async () => { throw new Error('db'); } }));
  assert.equal(r.action, 'sent');
});

test('personal: patient asking for results gets the privacy note + flag; friends stay silent; insistence still stops', async () => {
  const t = await setup('personal', { patients: ['972501234567'] });
  const r = await processLineEvent(ev({ line: 'personal', body: 'הגיעו התוצאות של בדיקת הדם?' }), t.deps());
  assert.equal(r.reply.replace(ig.BOT_MARKER, ''), privacy.PRIVACY_TEMPLATES.personal.he);
  assert.equal((await chat(t)).staff_reason, 'private_data_request: results');
  const f = await processLineEvent(ev({ line: 'personal', from: '972507777777@c.us', body: 'מה התוצאות של המשחק אתמול?' }), t.deps());
  assert.equal(f.reason, 'personal_silent');
  const s = await processLineEvent(ev({ line: 'personal', from: '972501234567@c.us', body: 'אני רוצה לדבר עם הרופא' }), t.deps());
  assert.equal(s.reason, 'owner_requested');
  assert.ok(t.sent.every((m) => m.toPhone === '+972501234567'));
});

test('personal: patient asking hours/booking gets the redirect plus public info', async () => {
  const t = await setup('personal', { patients: ['972501234567', '972501234568'] });
  const h = await processLineEvent(ev({ line: 'personal', body: 'מתי המרפאה פתוחה?' }), t.deps());
  assert.match(h.reply, /054-349-6656/); assert.match(h.reply, /שני: 10:00–15:30/); assert.match(h.reply, /תופיק זיאד 21/);
  const b = await processLineEvent(ev({ line: 'personal', from: '972501234568@c.us', body: 'بدي احجز دور بالعيادة' }), t.deps());
  assert.match(b.reply, /054-349-6656/); assert.match(b.reply, /book\/pediatrics/);
});

test('knowledge migration: additive, candidates unapproved and anonymised, no personal numbers accepted', async () => {
  const pg = new PGlite();
  await pg.exec('create role anon; create role authenticated; create role service_role;');
  await pg.exec(fs.readFileSync(path.join(root, 'supabase/migrations/20261208170000_line_wa_bots.sql'), 'utf8'));
  const sql = fs.readFileSync(path.join(root, KNOWLEDGE_MIGRATION), 'utf8');
  assert.doesNotMatch(sql, /\b(drop table|delete from|truncate|alter table public\.line_wa_(chats|messages))\b/i);
  await pg.exec(sql);
  await pg.exec(sql); // idempotent
  const rows = (await pg.query('select * from line_wa_knowledge')).rows;
  assert.ok(rows.length >= 15);
  assert.ok(rows.every((r) => r.approved === false && r.approved_at === null && r.kind === 'faq'));
  for (const r of rows) {
    const text = `${r.question_he} ${r.answer_he} ${r.answer_ar ?? ''} ${r.notes ?? ''}`;
    assert.doesNotMatch(text, /\d{7,}|@(?!magickidsinstitute)|050-?995-?5137|\b20\d\d-\d\d-\d\d\b/, r.slug);
    assert.ok(faqMod.approvedFaq([r], 'clinic').length === 0);
  }
  await assert.rejects(pg.exec("insert into line_wa_knowledge(slug,line,question_he,answer_he,source) values ('x','clinic','q','התקשרו 0521234567','t')"), /check constraint/);
  await pg.exec("update line_wa_knowledge set approved=true where slug='booking-link'");
  const [ok] = (await pg.query("select approved, approved_at from line_wa_knowledge where slug='booking-link'")).rows;
  assert.equal(ok.approved, true); assert.ok(ok.approved_at);
  const approved = (await pg.query('select * from line_wa_knowledge')).rows;
  assert.deepEqual(faqMod.approvedFaq(approved, 'clinic').map((f) => f.slug), ['booking-link']);
});

// ---------- Distress / self-harm (both lines, before all routes) ----------
const distress = compile('lib/line-wa/distress.ts');

test('distress: Hebrew and Arabic (incl. colloquial and figures of speech) detected; ordinary texts not', () => {
  for (const s of ['אני רוצה למות', 'הבן שלי אמר שהוא רוצה להתאבד', 'יש לה פגיעה עצמית, היא חותכת את עצמה', 'נמאס לי לחיות', 'אני לא רוצה לחיות יותר', 'מחשבות אובדניות',
    'بدي انتحر', 'رح إنتحر', 'تلفوني على وشك الإنهيار عم بنتحر', 'بدي أموت', 'بدي أقتل حالي', 'ابني بيأذي حاله', 'إيذاء النفس', 'ما بدي اعيش', 'انتحر'])
    assert.ok(distress.isDistress(s), s);
  for (const s of ['מתי אתם פתוחים?', 'הוא מת מצחוק', 'יש לו חום', 'بدي احجز دور', 'ابني مريض', 'שלום דוקטור', 'מתתי לראות אותך'])
    assert.equal(distress.isDistress(s), false, s);
  for (const line of ['clinic', 'personal']) for (const l of ['he', 'ar']) {
    const tpl = distress.DISTRESS_TEMPLATES[line][l];
    assert.match(tpl, /1201/); assert.match(tpl, /101/);
    assert.doesNotMatch(tpl, /!|דחוף|سريع|خطير|מסוכן/);
    assert.equal(privacy.replyLeak(tpl), null);
  }
  const task = cal.buildCalendarTask({ line: 'personal', chatPhone: '972501234567', name: 'דנה', reason: 'distress' });
  assert.equal(task.priority, 'high');
  assert.equal(cal.buildCalendarTask({ line: 'clinic', chatPhone: '972501234567', name: 'דנה', reason: 'callback' }).priority, 'normal');
  assert.doesNotMatch(task.summary, /למות|להתאבד/);
});

test('clinic distress: calm template + distress flag + high-priority task, before urgent/private/model, even when flagged', async () => {
  const t = await setup('clinic');
  const r = await processLineEvent(ev({ body: 'דחוף, הילד אומר שהוא רוצה להתאבד. מה התוצאות?' }), t.deps());
  assert.equal(r.action, 'sent');
  assert.equal(r.reply.replace(ig.BOT_MARKER, ''), distress.DISTRESS_TEMPLATES.clinic.he);
  const c = await chat(t);
  assert.equal(c.needs_staff, true); assert.equal(c.staff_reason, 'distress');
  const [task] = await t.q('select reason,priority,mode from wa_calendar_tasks');
  assert.deepEqual(task, { reason: 'distress', priority: 'high', mode: 'on' });
  assert.equal(t.ownerTasks.length, 1);
  assert.equal(t.calls().model, 0);
  const [m] = await t.q("select meta from line_wa_messages where direction='inbound'");
  assert.equal(m.meta.priority, 'high');
  // Already flagged for something else: distress still answers and re-flags.
  const t2 = await setup('clinic');
  await processLineEvent(ev({ body: 'צריך מרשם' }), t2.deps());
  const a = await processLineEvent(ev({ body: 'تلفوني على وشك الإنهيار عم بنتحر' }), t2.deps());
  assert.equal(a.reply.replace(ig.BOT_MARKER, ''), distress.DISTRESS_TEMPLATES.clinic.ar);
  assert.equal((await chat(t2)).staff_reason, 'distress');
  assert.deepEqual((await t2.q('select reason from wa_calendar_tasks order by reason')).map(x => x.reason), ['distress', 'doctor_request']);
});

test('personal distress: even non-patients get the template (overrides silence); paused/stopped chats get flag + task, no reply', async () => {
  const t = await setup('personal');
  const r = await processLineEvent(ev({ line: 'personal', body: 'אחי אני לא יכול יותר, אני רוצה למות' }), t.deps());
  assert.equal(r.action, 'sent');
  assert.equal(r.reply.replace(ig.BOT_MARKER, ''), distress.DISTRESS_TEMPLATES.personal.he);
  assert.equal((await chat(t)).staff_reason, 'distress');
  assert.equal((await t.q("select priority from wa_calendar_tasks where reason='distress'"))[0].priority, 'high');
  assert.deepEqual(t.calls(), { model: 0, classifier: 0 });
  const p = await processLineEvent(ev({ line: 'personal', from: '972506666666@c.us', body: 'د. سامي، بدي أقتل حالي' }), t.deps());
  assert.equal(p.reply.replace(ig.BOT_MARKER, ''), distress.DISTRESS_TEMPLATES.personal.ar);
  // Owner is chatting: no bot reply, but flag + task.
  const t2 = await setup('personal');
  await processLineEvent(ev({ line: 'personal', event: 'message_create', fromMe: true, body: 'אהלן' }), t2.deps());
  const q = await processLineEvent(ev({ line: 'personal', body: 'בא לי למות' }), t2.deps());
  assert.deepEqual([q.action, q.reason], ['skipped', 'paused']);
  assert.equal(t2.sent.length, 0);
  assert.equal((await chat(t2)).staff_reason, 'distress');
  assert.equal((await t2.q("select count(*)::int n from wa_calendar_tasks where reason='distress'"))[0].n, 1);
});

// ---------- Own request status is not a privacy block ----------
test('own request status: staff-checking reply + doctor_request_status flag; others/results stay blocked', async () => {
  for (const [s, k] of [['طلبت אישור ביקור לפני يومين', 'letter'], ['ביקשתי הפניה, מה קורה?', 'referral'], ['מה קורה עם המרשם שביקשתי?', 'prescription'], ['قدمت طلب تحويلة، شو صار؟', 'referral'], ['מה עם ההפניה של הבן שלי?', 'referral'], ['ביקשתי מכתב לגן, יש עדכון?', 'letter']])
    assert.equal(privacy.ownRequestStatus(s), k, s);
  for (const s of ['ביקשתי את התוצאות של הבדיקה', 'מה ההפניה של אחמד?', 'طلبت نتيجة التحليل', 'ביקשתי את הטלפון של המורה', 'צריך מרשם', 'מתי אתם פתוחים?'])
    assert.equal(privacy.ownRequestStatus(s), null, s);
  assert.equal(clinic.routeClinic('ביקשתי הפניה, מה קורה?').kind, 'request_status');
  assert.equal(clinic.routeClinic('מה התוצאות של בדיקת הדם?').kind, 'private');
  assert.equal(clinic.routeClinic('מה ההפניה של אחמד?').kind, 'private');

  const t = await setup('clinic');
  const r = await processLineEvent(ev({ body: 'مرحبا، طلبت אישור ביקור قبل يومين، شو صار فيه؟' }), t.deps());
  assert.equal(r.reply.replace(ig.BOT_MARKER, ''), privacy.REQUEST_STATUS_TEMPLATES.clinic.ar);
  assert.doesNotMatch(r.reply, /خصوصية|פרטיות/);
  assert.equal((await chat(t)).staff_reason, 'doctor_request_status: letter');
  assert.equal(t.calls().model, 0);

  const p = await setup('personal', { patients: ['972501234567'] });
  const h = await processLineEvent(ev({ line: 'personal', body: 'ביקשתי הפניה, מה קורה?' }), p.deps());
  assert.equal(h.reply.replace(ig.BOT_MARKER, ''), privacy.REQUEST_STATUS_TEMPLATES.personal.he);
  assert.doesNotMatch(h.reply, /פרטיות/);
  assert.equal((await chat(p)).staff_reason, 'doctor_request_status: referral');
  const o = await processLineEvent(ev({ line: 'personal', from: '972501000001@c.us', body: 'מה התוצאות של בדיקת הדם?' }), p.deps());
  assert.ok(o.reason === 'personal_silent' || /פרטיות/.test(o.reply ?? ''));
});

// ---------- Personal line: doctors / professional colleagues get silence ----------
test('personal professional: doctors/colleagues/hospital staff → silence, logged as professional, no flag', async () => {
  for (const s of ['שלום, אני ד״ר כהן מרמב״ם, לגבי מטופל משותף', 'בוקר טוב, מדברת מבית החולים העמק לגבי ילד שהופנה', 'בקשר לילד עם החום\n- ד"ר יוסי לוי', 'مرحبا، انا الدكتور سامي من مستشفى الناصرة', 'معك د. رامي، بخصوص طفل عندي', 'مكتوب من دكتور الاعصاب: الطفل بحاجة لمتابعة', 'انا طبيبة اطفال بمستشفى العفولة', 'בקשה לגבי הבדיקה, תודה\nDr. Levi', 'אני רופאה במחלקת ילדים'])
    assert.ok(personal.isProfessional(s), s);
  for (const s of ['שלום דוקטור, לבן שלי יש חום מאתמול', 'كيفك يا دكتور، شو الأخبار', 'תודה רבה ד״ר נמוז', 'תודה, דוקטור יקר', 'شكرا دكتور باسم', 'شكرا يا دكتور الله يعطيك العافية', 'צריך מרשם לאנטיביוטיקה', 'היינו בבית חולים אתמול עם הילד'])
    assert.equal(personal.isProfessional(s), false, s);

  const t = await setup('personal', { patients: ['972501234567'] });
  const r = await processLineEvent(ev({ line: 'personal', body: 'مرحبا، انا الدكتور سامي من مستشفى الناصرة، بخصوص طفل عنده حرارة' }), t.deps());
  assert.deepEqual([r.action, r.reason], ['skipped', 'professional']);
  const n = await processLineEvent(ev({ line: 'personal', from: '972508888888@c.us', body: 'לגבי הילד עם הפריחה שהפניתי אליך\nד״ר רונית אבני' }), t.deps());
  assert.equal(n.reason, 'professional');
  assert.equal(t.sent.length, 0);
  assert.equal((await chat(t)).needs_staff, false);
  assert.deepEqual(t.calls(), { model: 0, classifier: 0 });
  const [m] = await t.q("select meta from line_wa_messages where chat_phone='972501234567' and direction='inbound'");
  assert.equal(m.meta.skip, 'professional');
  // A patient addressing the doctor is still redirected as before.
  assert.match((await processLineEvent(ev({ line: 'personal', from: '972502000002@c.us', body: 'שלום דוקטור, לבן שלי יש חום מאתמול' }), t.deps())).reply, /054-349-6656/);
});

test('staff reply clears the open flag (handled_at set, needs_staff false)', async () => {
  const t = await setup('clinic');
  await processLineEvent(ev({ body: 'אפשר מרשם חוזר בבקשה?' }), t.deps());
  assert.equal((await chat(t)).needs_staff, true);
  await processLineEvent(ev({ event: 'message_create', fromMe: true, body: 'שלום, המרשם נשלח' }), t.deps());
  const c = await chat(t);
  assert.equal(c.needs_staff, false);
  assert.ok(c.handled_at);
});
