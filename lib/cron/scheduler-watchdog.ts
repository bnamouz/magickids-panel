// Watchdog for the database scheduler (docs/scheduler.md, migration 20261212210000_scheduler_watchdog.sql).
// Reads public.scheduler_health for the payment re-check job and, when that job has not completed successfully in the
// last 30 minutes, sends one e-mail to the owner from the institute mailbox (at most one per six hours while it lasts).
// While the job is healthy it can also ping an external heartbeat monitor (SCHEDULER_HEARTBEAT_URL, off when unset),
// which then alerts on its own if the pings stop. Nothing here is taken from the request.
import { getSupabaseAdmin } from '@/lib/supabase';
import { emailOnce } from '@/lib/therapists/mail';

export const WATCHDOG = {
  job: 'upay-reconcile',
  staleSeconds: 30 * 60,
  alertEveryHours: 6,
  to: 'bnamouz@gmail.com',
  heartbeatTimeoutMs: 5000,
  subject: 'Magic Kids | התראה: הבדיקה התקופתית של התשלומים אינה פועלת',
  testId: 'scheduler-alert-test:v1',
  testSubject: 'Magic Kids | בדיקת התראת המתזמן',
  testBody: 'שלום,\nזו הודעת בדיקה חד־פעמית של התראת המתזמן במערכת מכון ילדי הקסם. המתזמן פועל כרגיל ואין צורך בפעולה.\nהודעה כזו תישלח רק אם הבדיקה התקופתית של התשלומים תפסיק לפעול.\n\nמערכת מכון ילדי הקסם',
} as const;

export type SchedulerHealth = { scheduled: boolean; ticket_age_s: number | null; used_age_s: number | null; ok_age_s: number | null; last_status: number | null };
export type WatchdogReason = 'ok' | 'not_scheduled' | 'no_runs' | 'not_accepted' | 'failing';

const age = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v));
export function isSchedulerHealth(v: unknown): v is SchedulerHealth {
  if (!v || typeof v !== 'object') return false;
  const h = v as Record<string, unknown>;
  return typeof h.scheduled === 'boolean' && age(h.ticket_age_s) && age(h.used_age_s) && age(h.ok_age_s) && age(h.last_status);
}

/** Why the job is (not) healthy. Order matters: the first missing link in the chain database → request → answer. */
export function assessScheduler(h: SchedulerHealth, staleSeconds: number = WATCHDOG.staleSeconds): WatchdogReason {
  const fresh = (v: number | null) => v !== null && v <= staleSeconds;
  if (!h.scheduled) return 'not_scheduled';
  if (fresh(h.ok_age_s)) return 'ok';
  if (!fresh(h.ticket_age_s)) return 'no_runs';
  if (!fresh(h.used_age_s)) return 'not_accepted';
  return 'failing';
}

/** One alert per job per six-hour window (UTC), so a long outage sends at most four e-mails a day. */
export function alertId(job: string, now: Date) {
  return `scheduler-alert:${job}:${now.toISOString().slice(0, 10)}:${Math.floor(now.getUTCHours() / WATCHDOG.alertEveryHours)}`;
}

const FOUND: Record<Exclude<WatchdogReason, 'ok'>, (h: SchedulerHealth) => string> = {
  not_scheduled: () => 'התזמון אינו מוגדר או אינו פעיל במסד הנתונים.',
  no_runs: () => 'מסד הנתונים לא הפעיל את הבדיקה ב־30 הדקות האחרונות.',
  not_accepted: () => 'מסד הנתונים שלח קריאות, אך השרת לא קיבל אף אחת מהן ב־30 הדקות האחרונות.',
  failing: (h) => `השרת קיבל את הקריאות אך לא ענה בהצלחה ב־30 הדקות האחרונות (קוד התשובה האחרון: ${h.last_status ?? 'לא ידוע'}).`,
};
export function alertBody(reason: Exclude<WatchdogReason, 'ok'>, h: SchedulerHealth) {
  return [
    'שלום,',
    'המערכת זיהתה שהבדיקה התקופתית של תשלומי UPAY (כל 10 דקות) אינה פועלת כסדרה.',
    '',
    `מה נמצא: ${FOUND[reason](h)}`,
    '',
    'מה זה אומר: הבדיקה היא רשת הביטחון לתשלומים שלא אושרו מיד. עד שתחזור לפעול, אישור של תשלומים כאלה והודעות הוואטסאפ למשלמים עלולים להתעכב. הגיבוי ב־GitHub ממשיך לרוץ כמה פעמים ביום.',
    '',
    'פרטי הבדיקה והעצירה: docs/scheduler.md בקוד המערכת.',
    'הודעה זו נשלחת לכל היותר פעם ב־6 שעות כל עוד התקלה נמשכת.',
    '',
    'מערכת מכון ילדי הקסם',
  ].join('\n');
}

type Rpc = { rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };
type Deps = {
  db?: () => Rpc; now?: () => Date; env?: Record<string, string | undefined>;
  email?: (id: string, to: string, subject: string, body: string) => Promise<string>;
  fetch?: (url: string, init: { method: string; signal: AbortSignal }) => Promise<{ ok: boolean }>;
};

/** 'off' without a configured https URL; the URL is a capability, so it is never returned or logged. */
async function pingHeartbeat(deps: Deps): Promise<'off' | 'sent' | 'failed'> {
  const url = (deps.env ?? process.env).SCHEDULER_HEARTBEAT_URL;
  if (!url || !/^https:\/\/[^\s]+$/.test(url)) return 'off';
  try {
    const r = await (deps.fetch ?? fetch)(url, { method: 'GET', signal: AbortSignal.timeout(WATCHDOG.heartbeatTimeoutMs) });
    return r.ok ? 'sent' : 'failed';
  } catch { return 'failed'; }
}

export type WatchdogResult =
  | { healthy: true; reason: 'ok'; heartbeat: 'off' | 'sent' | 'failed' }
  | { healthy: false; reason: Exclude<WatchdogReason, 'ok'>; alert: string }
  | { healthy: false; reason: 'check_failed'; alert: 'none' };

/** Never throws. 'check_failed' (database unreachable or the migration missing) sends nothing: the state is unknown. */
export async function runSchedulerWatchdog(deps: Deps = {}): Promise<WatchdogResult> {
  let health: SchedulerHealth;
  try {
    const r = await (deps.db ?? (getSupabaseAdmin as unknown as () => Rpc))().rpc('scheduler_health', { p_job: WATCHDOG.job });
    if (r.error || !isSchedulerHealth(r.data)) return { healthy: false, reason: 'check_failed', alert: 'none' };
    health = r.data;
  } catch { return { healthy: false, reason: 'check_failed', alert: 'none' }; }
  const reason = assessScheduler(health);
  if (reason === 'ok') return { healthy: true, reason, heartbeat: await pingHeartbeat(deps) };
  let alert = 'unknown';
  try { alert = await (deps.email ?? emailOnce)(alertId(WATCHDOG.job, (deps.now ?? (() => new Date()))()), WATCHDOG.to, WATCHDOG.subject, alertBody(reason, health)); } catch { /* reported as unknown */ }
  return { healthy: false, reason, alert };
}

/** One fixed test message, at most once ever (fixed id). Destination, subject and body are constants. */
export async function sendWatchdogTestEmail(deps: Pick<Deps, 'email'> = {}) {
  try { return await (deps.email ?? emailOnce)(WATCHDOG.testId, WATCHDOG.to, WATCHDOG.testSubject, WATCHDOG.testBody); } catch { return 'unknown'; }
}
