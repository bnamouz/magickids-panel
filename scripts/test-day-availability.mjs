import ts from 'typescript'; import fs from 'node:fs'; import assert from 'node:assert/strict';
const tr=f=>ts.transpileModule(fs.readFileSync(f,'utf8').replace(/^import .*;$/gm,''),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const sched={};new Function('exports',tr('lib/booking/schedule.ts'))(sched);
const m={};new Function('exports','FOLLOWUP_QUARTERS','localToUTC',tr('lib/appointments/day-availability.ts'))(m,sched.FOLLOWUP_QUARTERS,sched.localToUTC);
const d='2026-10-21'; const t=(h,mi=0)=>sched.localToUTC(d,h*60+mi).getTime();
const busy=[{start:t(16),end:t(17),label:'דנה · אבחון קשב וריכוז'},{start:t(18,15),end:t(18,30),label:'יוסף · מעקב'}];
const h=m.hourAvailability(d,busy);
assert.equal(h[0].assessmentAvailable,false); assert.equal(h[0].takenBy,'דנה · אבחון קשב וריכוז'); assert.ok(h[0].quarters.every(q=>!q.available));
assert.equal(h[1].assessmentAvailable,true); assert.ok(h[1].quarters.every(q=>q.available));
assert.equal(h[2].assessmentAvailable,false); assert.deepEqual(h[2].quarters.map(q=>q.available),[true,false,true,true]);
assert.equal(h[3].assessmentAvailable,true);
console.log('PASS staff dialog availability: taken hour blocks assessment and all quarters; one follow-up blocks its quarter and the whole assessment hour');

// Yearly staff calendar: one summary per clinic Wednesday, from the same hour rule.
const y={};new Function('exports','elapsed','hourAvailability','clinicHours','localParts','STAFF_CALENDAR_MONTHS',tr('lib/appointments/year-availability.ts'))(y,m.elapsed,m.hourAvailability,sched.clinicHours,sched.localParts,sched.STAFF_CALENDAR_MONTHS);
const now=Date.parse('2026-12-05T14:00:00Z');
assert.deepEqual(y.staffCalendarRange(new Date(now)),{from:'2026-12-05',to:'2027-11-30'});
assert.deepEqual(y.staffCalendarRange(new Date('2027-01-31T22:30:00Z')),{from:'2027-02-01',to:'2028-01-31'}); // already 1 February in Israel
const at=(day,h,mi=0)=>sched.localToUTC(day,h*60+mi).getTime();
const yearBusy=[{start:at('2026-12-09',16),end:at('2026-12-09',17),label:'אבחון'},{start:at('2026-12-09',18,15),end:at('2026-12-09',18,30),label:'מעקב'},
  ...[16,17,18,19].map(h=>({start:at('2026-12-16',h),end:at('2026-12-16',h+1),label:'אבחון'})),{start:at('2027-07-07',9),end:at('2027-07-07',10),label:'בוקר'}];
const days=y.yearAvailability('2026-12-05','2027-11-30',yearBusy,{'2026-12-23':{closed:true},'2026-12-30':{closed:false,open:17*60,close:19*60}},now);
assert.equal(days.length,51); assert.ok(days.every(d=>new Date(d.date+'T12:00:00Z').getUTCDay()===3));
assert.equal(days[0].date,'2026-12-09'); assert.equal(days.at(-1).date,'2027-11-24');
const by=Object.fromEntries(days.map(d=>[d.date,d]));
assert.deepEqual(by['2026-12-09'],{date:'2026-12-09',closed:false,hours:4,freeHours:2,quarters:16,freeQuarters:11});
assert.deepEqual(by['2026-12-16'],{date:'2026-12-16',closed:false,hours:4,freeHours:0,quarters:16,freeQuarters:0});
assert.deepEqual(by['2026-12-23'],{date:'2026-12-23',closed:true,hours:0,freeHours:0,quarters:0,freeQuarters:0});
assert.deepEqual(by['2026-12-30'],{date:'2026-12-30',closed:false,hours:2,freeHours:2,quarters:8,freeQuarters:8});
assert.equal(by['2027-07-07'].freeHours,4); // a morning event does not touch the clinic hours, summer time included
// On the clinic day itself, hours that already started are taken.
const sameDay=y.yearAvailability('2026-12-09','2026-12-09',[],{},at('2026-12-09',17,20));
assert.deepEqual([sameDay[0].freeHours,sameDay[0].freeQuarters],[2,10]);
assert.deepEqual(m.elapsed('2026-12-10',at('2026-12-09',17)),[]);
console.log('PASS yearly staff calendar: 12 months of Wednesdays, free/partial/full/closed, override hours, elapsed hours');
