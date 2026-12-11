// Days on which the institute holds no MOXO tests (owner's decision, 2026-12-11). They are not offered to families
// or to staff, not accepted from the request form, and never quoted back to a payer as "the time you asked for".
// Dates are Israel-local; no dependencies, so the form, the server and the tests share one list.
export const MOXO_CLOSED_DATES: readonly string[] = ['2026-12-24', '2026-12-25', '2026-12-30', '2026-12-31'];
export const moxoClosedDate = (date: string | null | undefined) => !!date && MOXO_CLOSED_DATES.includes(date.slice(0, 10));
/** The same check for an instant: its calendar day in Israel. */
export function moxoClosedAt(iso: string | null | undefined) {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return false;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return moxoClosedDate(`${p.year}-${p.month}-${p.day}`);
}
