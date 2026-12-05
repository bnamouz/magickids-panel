import { NextResponse } from 'next/server';
import { getCurrentStaff } from '@/lib/admin/auth';
import { busyBetween } from '@/lib/appointments/day-availability';
import { staffCalendarRange, yearAvailability } from '@/lib/appointments/year-availability';
import { localToUTC } from '@/lib/booking/schedule';
import { loadOverrides } from '@/lib/booking/overrides';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/** Free hours and quarter hours of every ADHD clinic day in the staff booking calendar (twelve months), read only. */
export async function GET() {
  if (!await getCurrentStaff()) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  try {
    const { from, to } = staffCalendarRange();
    const span = Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
    const [{ busy, calendarFailed }, overrides] = await Promise.all([
      busyBetween(localToUTC(from, 0), localToUTC(to, 24 * 60)),
      loadOverrides('adhd', from, span).catch(() => ({})),
    ]);
    return NextResponse.json({ from, to, days: yearAvailability(from, to, busy, overrides), calendarFailed });
  } catch {
    return NextResponse.json({ error: 'לא ניתן לבדוק כרגע זמינות' }, { status: 503 });
  }
}
