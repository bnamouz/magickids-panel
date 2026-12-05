import { elapsed, hourAvailability, type Busy } from './day-availability';
import { STAFF_CALENDAR_MONTHS, clinicHours, localParts, type DayOverrides } from '@/lib/booking/schedule';

export type DaySummary = { date: string; closed: boolean; hours: number; freeHours: number; quarters: number; freeQuarters: number };

/** Today up to the last day of the twelfth month shown (Israeli local dates, YYYY-MM-DD). */
export function staffCalendarRange(now = new Date()) {
  const from = localParts(now).date, [year, month] = from.split('-').map(Number);
  return { from, to: new Date(Date.UTC(year, month - 1 + STAFF_CALENDAR_MONTHS, 0)).toISOString().slice(0, 10) };
}

/** Pure: free hours and quarter hours of every ADHD clinic day (Wednesday, as the booking API requires) between two dates. */
export function yearAvailability(from: string, to: string, busy: Busy[], overrides: DayOverrides = {}, now = Date.now()): DaySummary[] {
  const days: DaySummary[] = [];
  for (let t = Date.parse(from + 'T12:00:00Z'); t <= Date.parse(to + 'T12:00:00Z'); t += 86400000) {
    if (new Date(t).getUTCDay() !== 3) continue;
    const date = new Date(t).toISOString().slice(0, 10), window = clinicHours('adhd', date, overrides);
    // Only what touches this day (with a margin for the time zone) is checked against its hours.
    const near = busy.filter(b => b.start < t + 86400000 && b.end > t - 86400000);
    const hours = hourAvailability(date, [...near, ...elapsed(date, now)], window);
    days.push({ date, closed: hours.length === 0, hours: hours.length, freeHours: hours.filter(h => h.assessmentAvailable).length,
      quarters: hours.length * 4, freeQuarters: hours.reduce((sum, h) => sum + h.quarters.filter(q => q.available).length, 0) });
  }
  return days;
}
