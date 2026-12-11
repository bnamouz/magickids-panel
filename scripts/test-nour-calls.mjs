// Nour call log: outcome classification, and the inbound blocklist used by twiml-gate.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'fs'; import ts from 'typescript';
function compile(file, deps = {}) {
  const m = { exports: {} };
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'module', 'exports', out)((id) => deps[id] ?? {}, m, m.exports);
  return m.exports;
}
const { classifyOutcome, isMeaningfulUtterance } = compile('lib/nour/call-outcome.ts');
const nourAuth = compile('lib/nour-auth.ts');
const { parseBlockedNumbers, rowBlocks } = compile('lib/nour/blocklist.ts', { '@/lib/nour-auth': nourAuth });

const agent = (message) => ({ role: 'agent', message });
const user = (message) => ({ role: 'user', message });
const greet = agent('أهلًا وسهلًا بعيادة الدكتور بسيم نموز، معك نور. كيف بقدر أساعدك؟');

test('silence, "..." or a bare hello is not meaningful', () => {
  for (const m of ['', '...', ' . ', 'Hello?', 'הלו?', 'ألو', 'آآآ', null, undefined]) assert.equal(isMeaningfulUtterance(m), false, String(m));
  for (const m of ['بدي دور للولد', 'אני צריך תור', 'الله يبارك عليك', 'Hello, I need the doctor']) assert.equal(isMeaningfulUtterance(m), true, m);
});

test('dropped only when the caller said nothing meaningful', () => {
  assert.equal(classifyOutcome({ dcOutcome: 'info_only', durationSec: 4, transcript: [greet] }).outcome, 'dropped');
  assert.equal(classifyOutcome({ dcOutcome: undefined, durationSec: 30, transcript: [greet, user('...'), user('Hello?')] }).outcome, 'dropped');
  assert.equal(classifyOutcome({ dcOutcome: 'dropped', durationSec: 3, transcript: [] }).outcome, 'dropped');
});

test('analysis "dropped" is overridden when the caller spoke and Nour answered', () => {
  const t = [greet, user('أي ساعة اليوم الدكتور بيبلش شغل؟'), agent('اليوم العيادة فاتحة من عشرة لتلاتة ونص.')];
  assert.equal(classifyOutcome({ dcOutcome: 'dropped', durationSec: 49, transcript: t }).outcome, 'info_only');
  assert.equal(classifyOutcome({ dcOutcome: undefined, durationSec: 8, transcript: t }).outcome, 'info_only');
});

test('a successful tool decides the outcome when the analysis said dropped', () => {
  const t = [greet, user('بدي أترك رسالة للدكتور')];
  const task = [{ tool_name: 'create_task', result: { is_error: false, result_value: '{"success":true}' } }];
  assert.equal(classifyOutcome({ dcOutcome: 'dropped', transcript: t, toolCalls: task }).outcome, 'task_created');
  const failed = [{ tool_name: 'create_task', result: { is_error: true, result_value: '{"success":false}' } }];
  assert.equal(classifyOutcome({ dcOutcome: 'dropped', transcript: t, toolCalls: failed }).outcome, 'info_only');
});

test('valid analysis outcomes are kept when the caller spoke', () => {
  const t = [greet, user('بدي دور لابني بكرة')];
  assert.equal(classifyOutcome({ dcOutcome: 'meeting_booked', transcript: t }).outcome, 'meeting_booked');
  assert.equal(classifyOutcome({ dcOutcome: 'nonsense', transcript: t }).outcome, 'info_only');
});

test('guardrail-ended calls are escalated (termination reason, transcript flag or guardrail tool)', () => {
  const t = [greet, user('بدي دوا رشح قوي')];
  const r1 = classifyOutcome({ dcOutcome: 'dropped', durationSec: 25, transcript: t, terminationReason: "Conversation was stopped because the 'Medical and Legal information' guardrail was triggered" });
  assert.deepEqual(r1, { outcome: 'escalated', guardrail: 'Medical and Legal information' });
  const flagged = [greet, { ...user('الله يبارك عليك'), triggered_guardrails: [{ guardrail_type: 'religion_or_politics' }] }];
  assert.deepEqual(classifyOutcome({ dcOutcome: 'dropped', transcript: flagged }), { outcome: 'escalated', guardrail: 'religion_or_politics' });
  const tool = [{ tool_name: 'guardrail_triggered', params: '{"guardrail_type":"medical_and_legal"}' }];
  assert.deepEqual(classifyOutcome({ dcOutcome: 'info_only', transcript: [greet], toolCalls: tool }), { outcome: 'escalated', guardrail: 'medical_and_legal' });
});

test('guardrail-ended calls keep completed work', () => {
  const t = [greet, { ...user('ابني عنده حرارة، بدي الدكتور يرجعلي'), triggered_guardrails: [{ guardrail_type: 'medical_and_legal' }] }];
  assert.equal(classifyOutcome({ dcOutcome: 'callback_requested', transcript: t }).outcome, 'callback_requested');
  const task = [{ tool_name: 'create_task', result: { is_error: false, result_value: '{"success":true}' } }];
  assert.equal(classifyOutcome({ dcOutcome: 'dropped', transcript: t, toolCalls: task }).outcome, 'task_created');
});

test('blocklist env accepts local and E.164 numbers', () => {
  const s = parseBlockedNumbers('0521234567, +972501112222;  00972549998888 junk');
  assert.deepEqual([...s].sort(), ['+972501112222', '+972521234567', '+972549998888']);
  assert.equal(parseBlockedNumbers(undefined).size, 0);
});

test('blocklist rows respect expires_at', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  assert.equal(rowBlocks(null, now), false);
  assert.equal(rowBlocks({ phone_e164: '+972521234567', expires_at: null }, now), true);
  assert.equal(rowBlocks({ phone_e164: '+972521234567', expires_at: '2026-12-12T00:00:00Z' }, now), true);
  assert.equal(rowBlocks({ phone_e164: '+972521234567', expires_at: '2026-12-01T00:00:00Z' }, now), false);
});

test('urgency becomes urgent after escalate or an urgent task (self-harm / emergency calls)', async () => {
  const { classifyUrgency } = compile('lib/nour/call-outcome.ts');
  const ok = { is_error: false, result_value: '{"success":true}' };
  assert.equal(classifyUrgency('normal', [{ tool_name: 'create_task', params: '{"title":"x","notes":"ERAN 1201 / MDA 101 given","urgent":true}', result: ok }]), 'urgent');
  assert.equal(classifyUrgency('low', [{ tool_name: 'escalate', params: '{}', result: ok }]), 'urgent');
  assert.equal(classifyUrgency('high', [{ tool_name: 'create_task', params: '{"urgent":false}', result: ok }]), 'high');
  assert.equal(classifyUrgency(undefined, [{ tool_name: 'create_task', params: '{"urgent":true}', result: { is_error: true } }]), 'normal');
  assert.equal(classifyUrgency('bogus', []), 'normal');
});
