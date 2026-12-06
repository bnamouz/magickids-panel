// MOXO through Maccabi: families are asked for a valid referral from the referring physician, and staff are told to check eligibility.
// Usage: node --test scripts/test-moxo-referral.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
function compile(relative) {
  const source = fs.readFileSync(path.join(root, relative), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  const load = name => name.startsWith('./') ? compile(path.join(path.dirname(relative), name) + '.ts') : require(name);
  new Function('require', 'module', 'exports', js)(load, module, module.exports);
  return module.exports;
}
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('calendar event: the referral reminder appears only for a MOXO test requested through Maccabi', () => {
  const { fundLines } = compile('lib/booking/fund-lines.ts');
  const reminder = 'הפניה ל־MOXO: המשפחה התבקשה לשלוח הפניה מהרופא המפנה. לוודא שההפניה בתוקף ולבדוק זכאות במכבי שלי';
  assert.equal(fundLines('adhd', { fund: 'maccabi', maccabiSheli: true, moxo: true }, 'assessment'),
    `קופה: מכבי (מכבי שלי)\nמבדק MOXO: מבוקש\n${reminder}\nתשלום: העברת כרטיס מכבי בביקור\n`);
  assert.equal(fundLines('adhd', { fund: 'maccabi', maccabiSheli: false, moxo: true }, 'assessment'),
    `קופה: מכבי (ללא מכבי שלי)\nמבדק MOXO: מבוקש — ללא מכבי שלי: בתשלום, 944 ₪ לשני השלבים או 472 ₪ לשלב הראשון בלבד (השלבים לא נבחרו)\n${reminder}\nתשלום: העברת כרטיס מכבי בביקור\n`);
  // Two stages: the family's choice and its price are written for the staff.
  assert.equal(fundLines('adhd', { fund: 'maccabi', maccabiSheli: false, moxo: true, moxoStages: 'first' }, 'assessment'),
    `קופה: מכבי (ללא מכבי שלי)\nמבדק MOXO: מבוקש — ללא מכבי שלי: שלב ראשון בלבד, בתשלום 472 ₪\n${reminder}\nתשלום: העברת כרטיס מכבי בביקור\n`);
  assert.equal(fundLines('adhd', { fund: 'maccabi', maccabiSheli: false, moxo: true, moxoStages: 'both' }, 'assessment'),
    `קופה: מכבי (ללא מכבי שלי)\nמבדק MOXO: מבוקש — ללא מכבי שלי: שני השלבים, בתשלום 944 ₪\n${reminder}\nתשלום: העברת כרטיס מכבי בביקור\n`);
  assert.equal(fundLines('adhd', { fund: 'maccabi', maccabiSheli: true, moxo: true, moxoStages: 'first' }, 'assessment'),
    `קופה: מכבי (מכבי שלי)\nמבדק MOXO: מבוקש\n${reminder}\nתשלום: העברת כרטיס מכבי בביקור\n`);
  assert.equal(fundLines('adhd', { fund: 'clalit', moxo: true, moxoStages: 'first' }, 'assessment'), 'קופה: כללית\nמבדק MOXO: מבוקש — שלב ראשון בלבד\nתשלום: שולם מראש — אסמכתה אושרה בפאנל\n');
  assert.equal(fundLines('adhd', { fund: 'clalit', moxo: true, moxoStages: 'both' }, 'assessment'), 'קופה: כללית\nמבדק MOXO: מבוקש — שני השלבים\nתשלום: שולם מראש — אסמכתה אושרה בפאנל\n');
  assert.equal(fundLines('adhd', { fund: 'clalit', moxo: false, moxoStages: 'first' }, 'assessment'), 'קופה: כללית\nמבדק MOXO: לא מבוקש\nתשלום: שולם מראש — אסמכתה אושרה בפאנל\n');
  // Unchanged lines everywhere else.
  assert.equal(fundLines('adhd', { fund: 'maccabi', maccabiSheli: true, moxo: false }, 'assessment'), 'קופה: מכבי (מכבי שלי)\nמבדק MOXO: לא מבוקש\nתשלום: העברת כרטיס מכבי בביקור\n');
  assert.equal(fundLines('adhd', { fund: 'maccabi', maccabiSheli: true, moxo: true }, 'followup'), 'קופה: מכבי (מכבי שלי)\nתשלום: העברת כרטיס מכבי בביקור\n');
  assert.equal(fundLines('adhd', { fund: 'clalit', moxo: true }, 'assessment'), 'קופה: כללית\nמבדק MOXO: מבוקש\nתשלום: שולם מראש — אסמכתה אושרה בפאנל\n');
  assert.equal(fundLines('adhd', {}, 'assessment'), '');
  assert.equal(fundLines('pediatrics', { fund: 'maccabi', moxo: true }, 'assessment'), '');
});

test('booking page: the request names the referring physician, Maccabi Sheli and validity in three languages', () => {
  const { paymentCopy } = compile('lib/booking/payment-copy.ts');
  const words = { he: ['הרופא המפנה', 'מכבי שלי', 'בתוקף'], ar: ['الطبيب المُحيل', 'مكابي شيلي', 'سارية المفعول'], en: ['referring physician', 'Maccabi Sheli', 'valid'] };
  for (const [language, expected] of Object.entries(words)) {
    const copy = paymentCopy[language];
    for (const word of expected) assert.ok(copy.moxoReferral.includes(word), `${language}: ${word}`);
    assert.ok(copy.moxoReferralAction.includes('WhatsApp') || copy.moxoReferralAction.includes('واتساب'));
    assert.ok(copy.moxoReferralMessage.includes('MOXO') && copy.moxoReferralMessage.length > 40);
  }
  const page = read('components/booking/BookingPage.tsx');
  // Shown beside the MOXO choice of a Maccabi family, whether or not Maccabi Sheli is ticked, and again after booking.
  assert.match(page, /fund === 'maccabi' && <div className=\{styles\.fundNote\}>[\s\S]*?\{visitType === 'assessment' && moxo && moxoReferral\}/);
  assert.match(page, /confirmation\.clinic === 'adhd' && fund === 'maccabi' && visitType === 'assessment' && moxo && moxoReferral/);
  assert.match(page, /wa\.me\/972544020043\?text=\$\{encodeURIComponent\(p\.moxoReferralMessage\)\}/);
});

test('MOXO request form: the referral box explains the Maccabi requirement in three languages', () => {
  const form = read('components/moxo/RequestForm.tsx');
  for (const text of ['חובה לצרף בטופס את ההפניה מהרופא המפנה. לפי ההפניה נבדוק אם קיימת זכאות לביצוע המבדק דרך מכבי שלי. ההפניה צריכה להיות בתוקף.', 'مكابي شيلي. يجب أن تكون الإحالة سارية المفعول.', 'through Maccabi Sheli. The referral must still be valid.']) assert.ok(form.includes(text), text);
  assert.ok(form.includes('{referral.maccabi}'));
});

test('MOXO through Maccabi is not free: Maccabi Sheli members pay 27.10 at the test, said on every surface', () => {
  const free = /ללא תשלום|חינם|ללא עלות|مجان|\bfree\b|no charge/i;
  // The 27.10 is one charge for both stages, never per stage.
  const both = /27\.10 ₪ לשני השלבים יחד|27\.10 ₪ للمرحلتين معًا|₪27\.10 for both stages together/;
  const { paymentCopy } = compile('lib/booking/payment-copy.ts');
  for (const language of ['he', 'ar', 'en']) {
    const copy = paymentCopy[language];
    assert.ok(copy.moxoSheliPrice.includes('27.10'), `${language}: the Maccabi Sheli price`);
    assert.match(copy.moxoSheliPrice, both, `${language}: one charge for both stages`);
    assert.ok(!free.test(copy.moxoSheliPrice) && !free.test(copy.moxoMaccabiNote), `${language}: nothing on the booking page calls the test free`);
    assert.ok(copy.moxoBothPaid.includes('944') && copy.moxoFirstPaid.includes('472'), `${language}: the full prices without Maccabi Sheli stay, on the two choices`);
  }
  const booking = fs.readFileSync('components/booking/BookingPage.tsx', 'utf8');
  assert.match(booking, /moxo && <p className=\{styles\.muted\}>\{p\.moxoSheliPrice\}\{!sheli && ` \$\{p\.moxoMaccabiNote\}`\}<\/p>/, 'the price is shown with and without Maccabi Sheli');
  const form = fs.readFileSync('components/moxo/RequestForm.tsx', 'utf8');
  const why = [...form.matchAll(/sheliWhy:'([^']*)'/g)].map(m => m[1]);
  assert.equal(why.length, 3);
  for (const text of why) { assert.ok(text.includes('27.10') && text.includes('944') && text.includes('472'), text); assert.ok(!free.test(text), text); assert.match(text, both, text); }
  for (const file of ['agents/sarah/prompt.md', 'lib/institute-wa/reply.ts']) {
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes('27.10 ₪'), `${file}: the Maccabi Sheli price`);
    assert.ok(text.split('\n').some(l => l.includes('27.10 ₪') && l.includes('לשני השלבים יחד')), `${file}: one charge for both stages`);
    for (const line of text.split('\n').filter(l => /MOXO|המבדק/.test(l))) assert.ok(!/ללא תשלום|חינם|ללא עלות/.test(line), `${file}: ${line.slice(0, 60)}`);
  }
});
