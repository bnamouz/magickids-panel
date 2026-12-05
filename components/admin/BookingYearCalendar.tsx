'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { STAFF_CALENDAR_MONTHS, localParts } from '@/lib/booking/schedule';
// Type only: the availability module reads the database and Google Calendar and must stay on the server.
import type { DaySummary } from '@/lib/appointments/year-availability';

const WEEKDAYS = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'];
const utc = (date: string) => new Date(date + 'T12:00:00Z');
const monthTitle = (key: string) => utc(key + '-01').toLocaleDateString('he-IL', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const monthShort = (key: string) => utc(key + '-01').toLocaleDateString('he-IL', { timeZone: 'UTC', month: 'short' }) + ' ' + key.slice(2, 4);
export const longDate = (date: string) => utc(date).toLocaleDateString('he-IL', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

type State = 'unknown' | 'free' | 'partial' | 'full' | 'closed';
const CELL: Record<State, string> = {
  unknown: 'border-[#01696f] text-[#01696f] bg-white hover:bg-teal-50',
  free: 'border-emerald-600 bg-emerald-50 text-emerald-900 hover:bg-emerald-100',
  partial: 'border-amber-500 bg-amber-50 text-amber-900 hover:bg-amber-100',
  full: 'border-slate-300 bg-slate-100 text-slate-500 hover:bg-slate-200',
  closed: 'border-slate-200 bg-white text-slate-400 cursor-not-allowed',
};
const LEGEND: [State, string][] = [['free', 'כל היום פנוי'], ['partial', 'פנוי חלקית'], ['full', 'מלא'], ['closed', 'סגור']];

/**
 * Twelve months of the ADHD clinic diary for the staff booking dialog. Only clinic Wednesdays can be picked
 * (the booking API accepts no other day); each shows how much of it is still free for the chosen visit type.
 */
export default function BookingYearCalendar({ type, value, onChange }: { type: string; value: string; onChange: (date: string) => void }) {
  const [days, setDays] = useState<Record<string, DaySummary> | null>(null);
  const [loading, setLoading] = useState(true), [failed, setFailed] = useState(false), [calendarFailed, setCalendarFailed] = useState(false);
  const months = useRef<Record<string, HTMLElement | null>>({});
  const today = useMemo(() => localParts(new Date()).date, []);
  const monthKeys = useMemo(() => {
    const [year, month] = today.split('-').map(Number);
    return Array.from({ length: STAFF_CALENDAR_MONTHS }, (_, i) => new Date(Date.UTC(year, month - 1 + i, 1)).toISOString().slice(0, 7));
  }, [today]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/admin/appointments/year-slots')
      .then(async res => ({ ok: res.ok, data: await res.json() }))
      .then(({ ok, data }) => {
        if (cancelled) return;
        if (!ok || !Array.isArray(data.days)) { setFailed(true); return; }
        setDays(Object.fromEntries((data.days as DaySummary[]).map(d => [d.date, d]))); setCalendarFailed(!!data.calendarFailed);
      })
      .catch(() => { if (!cancelled) setFailed(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const followup = type === 'followup';
  const free = (d: DaySummary) => followup ? d.freeQuarters : d.freeHours;
  const stateOf = (date: string): State => {
    const d = days?.[date];
    if (!d) return 'unknown';
    return d.closed ? 'closed' : free(d) === 0 ? 'full' : free(d) === (followup ? d.quarters : d.hours) ? 'free' : 'partial';
  };
  const unit = followup ? 'רבעי שעה פנויים' : 'שעות פנויות';
  const describe = (date: string) => {
    const d = days?.[date], state = stateOf(date);
    return state === 'unknown' ? 'הזמינות תיבדק בבחירה' : state === 'closed' ? 'המרפאה סגורה ביום זה' : state === 'full' ? 'אין מועד פנוי' : `${free(d!)} מתוך ${followup ? d!.quarters : d!.hours} ${unit}`;
  };
  const firstFree = days ? Object.values(days).filter(d => !d.closed && free(d) > 0).map(d => d.date).sort()[0] : undefined;

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-4" data-year-calendar>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <p className="text-sm font-semibold text-slate-800">יומן מרפאת הקשב לשנה הקרובה · ימי רביעי 16:00–20:00</p>
        {loading && <span className="flex items-center gap-1.5 text-xs text-slate-500"><Loader2 size={14} className="animate-spin" /> טוען זמינות...</span>}
      </div>
      {failed && <p className="mb-3 rounded-lg bg-amber-50 border border-amber-200 p-2 text-xs text-amber-900">לא ניתן לטעון כרגע את הזמינות לכל השנה. אפשר לבחור יום רביעי, והזמינות תיבדק ליום שנבחר.</p>}
      {calendarFailed && <p className="mb-3 rounded-lg bg-amber-50 border border-amber-200 p-2 text-xs text-amber-900">יומן גוגל לא נטען; הזמינות מבוססת רק על ההזמנות שבמערכת, והשרת ידחה שעה תפוסה ביומן.</p>}
      {firstFree && <p className="mb-3 text-sm text-slate-700">
        המועד הפנוי הקרוב: <button type="button" onClick={() => onChange(firstFree)} className="font-semibold text-[#01696f] underline">{longDate(firstFree)}</button>
      </p>}
      <div className="grid grid-cols-4 gap-1.5 mb-3 sm:grid-cols-6" role="group" aria-label="קפיצה לחודש">
        {monthKeys.map(key => <button key={key} type="button" onClick={() => months.current[key]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })}
          className="rounded-full border border-slate-300 bg-white px-1 py-1 text-xs text-slate-700 hover:border-[#01696f]">{monthShort(key)}</button>)}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 mb-3 text-xs text-slate-600">
        {LEGEND.map(([state, label]) => <li key={state} className="flex items-center gap-1.5"><span className={`inline-block h-3.5 w-3.5 rounded border ${CELL[state].split(' hover:')[0]}`} aria-hidden="true" />{label}</li>)}
        <li>המספר הקטן: {unit}</li>
      </ul>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {monthKeys.map(key => {
          const [year, month] = key.split('-').map(Number);
          const lead = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(), count = new Date(Date.UTC(year, month, 0)).getUTCDate();
          return <section key={key} ref={el => { months.current[key] = el; }} aria-label={monthTitle(key)} className="rounded-lg border border-slate-200 bg-white p-2.5">
            <h4 className="text-sm font-bold text-slate-800 mb-1.5 text-center">{monthTitle(key)}</h4>
            <div className="grid grid-cols-7 gap-0.5 text-center">
              {WEEKDAYS.map(d => <span key={d} className="text-[11px] font-semibold text-slate-500 pb-1" aria-hidden="true">{d}</span>)}
              {Array.from({ length: lead }, (_, i) => <span key={'lead' + i} />)}
              {Array.from({ length: count }, (_, i) => {
                const date = `${key}-${String(i + 1).padStart(2, '0')}`, clinicDay = utc(date).getUTCDay() === 3 && date >= today;
                if (!clinicDay) return <span key={date} className={'flex h-10 items-start justify-center pt-1 text-xs ' + (date < today ? 'text-slate-300' : 'text-slate-500')}>{i + 1}</span>;
                const state = stateOf(date), d = days?.[date], selected = value === date;
                return <button key={date} type="button" disabled={state === 'closed'} onClick={() => onChange(date)} aria-pressed={selected}
                  aria-label={`${longDate(date)}, ${describe(date)}`} title={describe(date)}
                  className={`flex h-10 flex-col items-center justify-center rounded-md border text-xs font-bold leading-none transition ${selected ? 'border-[#01696f] bg-[#01696f] text-white' : CELL[state]}`}>
                  <span className={state === 'closed' ? 'line-through' : undefined}>{i + 1}</span>
                  <span className="mt-0.5 text-[10px] font-semibold">{state === 'closed' ? 'סגור' : state === 'full' ? 'מלא' : state === 'unknown' ? '' : free(d!)}</span>
                </button>;
              })}
            </div>
          </section>;
        })}
      </div>
    </div>
  );
}
