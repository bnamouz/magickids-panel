// Pure helpers of the treatment payment step (no database, no network): flags,
// amounts, hold deadline, the parent's personal link and the WhatsApp wording.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const paymentStepEnabled = () => process.env.TREATMENT_PAYMENT_STEP_ENABLED === '1';
/** Rooms, room occupancy, follow-up sessions and "session finished". */
export const seriesEnabled = () => paymentStepEnabled() || process.env.TREATMENT_SERIES_ENABLED === '1';

/** The parents have 48 hours from the moment the therapist set the time to choose how to pay. */
export const HOLD_MS = 48 * 3600_000;
/** An appointment that starts sooner than this is confirmed at once (payment at the session). */
export const MIN_LEAD_MS = 3 * 3600_000;
const BEFORE_START_MS = 3600_000;
const BASE = 'https://app.magickidsinstitute.com';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 20% of the session price, rounded to a whole shekel (never below 1 ₪ or above the price). */
export function depositFor(priceAgorot: number) {
  return Math.max(100, Math.min(priceAgorot, Math.round(priceAgorot * 0.2 / 100) * 100));
}
/** Price in ₪ typed by the therapist → agorot, or null. Whole shekels, 1–5,000. */
export function parsePriceShekels(value: unknown) {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,4}$/.test(value.trim()) ? Number(value.trim()) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 5000 ? n * 100 : null;
}
/** Until when the time is held for the parent's choice; null = too close, no payment step. */
export function holdDeadline(now: number, start: number) {
  if (start - now < MIN_LEAD_MS) return null;
  return new Date(Math.min(now + HOLD_MS, start - BEFORE_START_MS));
}
/** The deadline that applies now (a reschedule can bring the start closer). */
export function effectiveDeadline(holdExpiresAt: string, scheduledAt: string | null) {
  const hold = Date.parse(holdExpiresAt);
  return new Date(scheduledAt ? Math.min(hold, Date.parse(scheduledAt) - BEFORE_START_MS) : hold);
}

function secret() {
  const s = process.env.BOOKING_HASH_SECRET;
  if (!s || s.length < 32) throw new Error('unavailable');
  return s;
}
export function planToken(requestId: string, version: string) {
  return createHmac('sha256', secret()).update(`treatment-pay:v1:${requestId.toLowerCase()}:${version.toLowerCase()}`).digest('hex');
}
export function validPlanToken(requestId: string, version: string, token: unknown) {
  if (!UUID.test(requestId) || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return false;
  let want: string;
  try { want = planToken(requestId, version); } catch { return false; }
  return timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(want, 'hex'));
}
/** The token travels in the URL fragment only (not in the page request, not in logs). */
export function planUrl(requestId: string, version: string, lang: 'he' | 'ar' | 'en' = 'he') {
  return `${BASE}/treatment-payment?lang=${lang}#id=${requestId}&token=${planToken(requestId, version)}`;
}

export type PlanRow = {
  request_id: string; therapist_id: string; price_agorot: number; deposit_agorot: number;
  status: 'awaiting' | 'confirmed' | 'released' | 'void'; method: 'cash' | 'card' | null; share: 'full' | 'deposit' | null;
  token_version: string; hold_expires_at: string; chosen_at: string | null; confirmed_at: string | null; confirmed_by: string | null;
  released_at: string | null; completed_at: string | null; balance_requested_at: string | null; cash_received_at: string | null;
};
export type PlanSummary = {
  status: PlanRow['status']; method: PlanRow['method']; share: PlanRow['share'];
  price: number; deposit: number; paid: number; balance: number; deadline: string;
  completed: boolean; cash_received: boolean; balance_requested: boolean; review: boolean; manual: boolean;
};
/** `paidAgorot` = verified card payments of this plan; `review` = a capture waits for staff review. */
export function summarize(p: PlanRow, paidAgorot: number, scheduledAt: string | null, review = false): PlanSummary {
  const paid = Math.min(paidAgorot, p.price_agorot);
  return {
    status: p.status, method: p.method, share: p.share, price: p.price_agorot / 100, deposit: p.deposit_agorot / 100,
    paid: paid / 100, balance: p.cash_received_at ? 0 : (p.price_agorot - paid) / 100,
    deadline: effectiveDeadline(p.hold_expires_at, scheduledAt).toISOString(),
    completed: !!p.completed_at, cash_received: !!p.cash_received_at, balance_requested: !!p.balance_requested_at,
    review, manual: !!p.confirmed_by,
  };
}

const INSTITUTE_PHONE = '054-402-0043';
const fmtDate = (s: string) => new Intl.DateTimeFormat('he-IL-u-nu-latn', { timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' }).format(new Date(s));
const fmtTime = (s: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(s));
const shekels = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(2)} ₪`;

export type MessageInput = { contactName: string; patientName: string; therapistFirst: string; label: string; scheduledAt: string; duration: number };

/** Sent when the therapist set a time: the parent chooses how to pay. */
export function paymentStepMessage(i: MessageInput & { price: number; deadline: string; link: string; card: boolean }) {
  return [
    `שלום ${i.contactName},`,
    `נשמר עבורכם מועד למפגש ${i.label} עם ${i.therapistFirst} במכון ילדי הקסם עבור ${i.patientName}:`,
    `${fmtDate(i.scheduledAt)} בשעה ${fmtTime(i.scheduledAt)} (${i.duration} דקות).`,
    `עלות המפגש: ${shekels(i.price)}.`,
    i.card ? 'כדי לאשר את התור יש לבחור אמצעי תשלום, מזומן או כרטיס אשראי, בקישור האישי:' : 'כדי לאשר את התור יש לאשר את התשלום במזומן בקישור האישי:',
    i.link,
    `המועד שמור עבורכם עד ${fmtDate(i.deadline)} בשעה ${fmtTime(i.deadline)}. אם לא תבחרו עד אז, המועד ישוחרר.`,
    `לשאלות השיבו להודעה זו או התקשרו ${INSTITUTE_PHONE}.`,
  ].join('\n');
}
/** Sent to the parents when the hold ran out without a choice: the appointment is cancelled. */
export function holdExpiredMessage(i: Omit<MessageInput, 'duration'>) {
  return [
    `שלום ${i.contactName},`,
    `התור שנשמר עבורכם למפגש ${i.label} עם ${i.therapistFirst} במכון ילדי הקסם עבור ${i.patientName}, ${fmtDate(i.scheduledAt)} בשעה ${fmtTime(i.scheduledAt)}, בוטל, כי לא נבחר אמצעי תשלום עד המועד האחרון.`,
    `לתיאום מועד חדש השיבו להודעה זו או התקשרו ${INSTITUTE_PHONE}.`,
  ].join('\n');
}
/** Sent once the payment step is complete and the appointment is in the calendar. */
export function confirmedMessage(i: MessageInput & { plan: Pick<PlanSummary, 'method' | 'share' | 'price' | 'paid' | 'balance' | 'manual'>; address: string; map: string; cancelBlock: string | null }) {
  const p = i.plan;
  const payment = p.manual ? 'אמצעי התשלום סוכם מול צוות המכון.' : p.method === 'cash'
    ? `התשלום: ${shekels(p.price)} במזומן במפגש.`
    : p.balance > 0
      ? `התקבלה מקדמה של ${shekels(p.paid)} בכרטיס אשראי. היתרה, ${shekels(p.balance)}, תשולם לאחר המפגש בקישור שיישלח אליכם.`
      : `התקבל תשלום של ${shekels(p.paid)} בכרטיס אשראי.`;
  return [
    `שלום ${i.contactName},`,
    `התור אושר: מפגש ${i.label} עם ${i.therapistFirst} במכון ילדי הקסם עבור ${i.patientName}.`,
    `${fmtDate(i.scheduledAt)} בשעה ${fmtTime(i.scheduledAt)} (${i.duration} דקות).`,
    payment,
    `כתובת: ${i.address}`,
    `מפה: ${i.map}`,
    ...(i.cancelBlock ? [i.cancelBlock, `לשינוי מועד השיבו להודעה זו או התקשרו ${INSTITUTE_PHONE}.`]
      : [`לשינוי או ביטול השיבו להודעה זו או התקשרו ${INSTITUTE_PHONE}.`]),
  ].join('\n');
}
/** Sent when the therapist marked the session as finished and a card balance is open. */
export function balanceMessage(i: Pick<MessageInput, 'contactName' | 'patientName' | 'therapistFirst'> & { balance: number; link: string }) {
  return [
    `שלום ${i.contactName},`,
    `המפגש של ${i.patientName} עם ${i.therapistFirst} במכון ילדי הקסם הסתיים.`,
    `יתרת התשלום: ${shekels(i.balance)}. לתשלום בכרטיס אשראי בקישור האישי:`,
    i.link,
    `לשאלות השיבו להודעה זו או התקשרו ${INSTITUTE_PHONE}.`,
  ].join('\n');
}
/** History labels of system/parent hold releases (shown in the therapist's diary and to staff). */
export const HOLD_REASON_LABELS: Record<string, string> = {
  payment_hold_expired: 'התור בוטל: ההורים לא בחרו אמצעי תשלום בזמן',
  payment_declined: 'המועד שוחרר: ההורה סימן שהמועד אינו מתאים',
};
