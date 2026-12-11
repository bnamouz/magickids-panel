/**
 * WhatsApp answer to whoever paid on a payment link: the public /pay page or a link the staff issued.
 *
 * The payer is identified by what the payment link itself carries (name, child's name, mobile number, language).
 * One message per payment and outcome, sent from the institute number through notifyOnce (a keyed outbox row, so
 * IPN, browser return and the reconcile run can all call this and only one send happens):
 *   paid      the payment was verified with UPAY and settled on the link
 *   declined  UPAY reported a failed charge and nothing changed for 30 minutes
 *   review    money may have moved but the payment needs a person (amount/binding mismatch, late, two charges)
 *
 * For a MOXO test at the institute the "paid" message also tells the payer where the appointment stands, matched by
 * the same mobile number on the MOXO request: the approved time, the time that was asked for, or a link to choose one.
 *
 * Off unless UPAY_PAYER_WHATSAPP_ENABLED=1. Treatment-plan card attempts and prescription renewals keep their own
 * messages and are skipped here. No schema change: the outbox is the existing clinic_notifications table.
 */
import { getSupabaseAdmin } from '@/lib/supabase';
import { notifyOnce } from '@/lib/moxo/notification';
import { moxoClosedAt, moxoClosedDate } from '@/lib/moxo/closed-dates';

export type ReceiptKind = 'paid' | 'declined' | 'review';
export type ReceiptLang = 'he' | 'ar' | 'en';
export type MoxoSlot = { state: 'approved' | 'requested'; at: string | null; date: string | null } | { state: 'none' | 'closed' };
type LinkRow = {
  id: string; category: string; prescription_id: string | null; name: string | null; child_name: string | null; phone: string | null;
  language: ReceiptLang; amount_agorot: number; upay_payment_id: string | null; paid_at: string | null; review_reason: string | null;
  redacted_at?: string | null;
};
type CallbackAt = { received_at?: string } | null;
type PaymentRow = { id: string; reference: string; purpose: string; status: string; created_at: string; paid_at: string | null; raw_ipn?: CallbackAt; raw_return?: CallbackAt };

export const payerReceiptEnabled = (env: Record<string, string | undefined> = process.env) => env.UPAY_PAYER_WHATSAPP_ENABLED === '1';
/** A declined charge is announced only after this long without any new signal: the payer may still retry on UPAY's page. */
export const DECLINED_DELAY_MS = 30 * 60_000;
/** Nothing is sent for an old payment (flag switched on later, replayed callbacks, the daily audit of paid rows). */
export const PAID_WINDOW_MS = 6 * 60 * 60_000, OPEN_WINDOW_MS = 24 * 60 * 60_000;
const APP = 'https://app.magickidsinstitute.com';
const TZ = 'Asia/Jerusalem';
const MOXO_CLINIC = ['clinic_moxo', 'clinic_moxo_first'];
export const receiptKey = (paymentId: string, kind: ReceiptKind) => `pay-receipt:${paymentId}:${kind}`;

const ms = (v: string | null | undefined) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : 0; };

/** Which message, if any, this payment calls for right now. Pure. */
export function receiptKind(link: LinkRow, payment: PaymentRow, now: Date): ReceiptKind | null {
  if (payment.purpose !== 'payment_link' || link.prescription_id || link.category === 'prescription') return null;
  if (!link.phone || link.redacted_at || link.upay_payment_id !== payment.id) return null;
  const t = now.getTime();
  if (link.paid_at) return payment.status === 'paid' && t - ms(payment.paid_at ?? link.paid_at) <= PAID_WINDOW_MS ? 'paid' : null;
  if (link.review_reason || payment.status === 'mismatch') return t - ms(payment.created_at) <= OPEN_WINDOW_MS ? 'review' : null;
  if (payment.status !== 'failed') return null;
  const lastSignal = Math.max(ms(payment.created_at), ms(payment.raw_ipn?.received_at), ms(payment.raw_return?.received_at));
  return t - lastSignal >= DECLINED_DELAY_MS && t - ms(payment.created_at) <= OPEN_WINDOW_MS ? 'declined' : null;
}

/** Where the MOXO appointment of this mobile number stands. Pure: `rows` are the family's requests, any order. */
export function moxoSlot(rows: { status: string; scheduled_at: string | null; preferred_start: string | null; preferred_date: string | null; created_at: string }[], now: Date): MoxoSlot {
  const t = now.getTime(), today = localDate(now);
  const approved = rows.filter(r => r.status === 'approved' && ms(r.scheduled_at) > t).sort((a, b) => ms(a.scheduled_at) - ms(b.scheduled_at))[0];
  if (approved) return { state: 'approved', at: approved.scheduled_at, date: null };
  const asked = rows.filter(r => r.status === 'pending' && (ms(r.preferred_start) > t || (!r.preferred_start && !!r.preferred_date && r.preferred_date > today)))
    .sort((a, b) => ms(b.created_at) - ms(a.created_at))[0];
  if (!asked) return { state: 'none' };
  // The institute holds no tests on that day: the day is not quoted back, the payer is asked to choose another.
  if (asked.preferred_start ? moxoClosedAt(asked.preferred_start) : moxoClosedDate(asked.preferred_date)) return { state: 'closed' };
  return { state: 'requested', at: asked.preferred_start, date: asked.preferred_start ? null : asked.preferred_date };
}

const LOCALE: Record<ReceiptLang, string> = { he: 'he-IL', ar: 'ar-u-nu-latn', en: 'en-GB' };
function localDate(d: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
/** "יום חמישי, 24.12.2026 בשעה 09:00" in the institute's time zone; a date without a time omits the hour. */
export function slotText(slot: Extract<MoxoSlot, { at: string | null }>, lang: ReceiptLang) {
  const d = slot.at ? new Date(slot.at) : new Date(`${slot.date}T12:00:00Z`);
  const zone = slot.at ? TZ : 'UTC';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
  const weekday = new Intl.DateTimeFormat(LOCALE[lang], { timeZone: zone, weekday: 'long' }).format(d);
  const date = `${p.day}.${p.month}.${p.year}`, time = `${p.hour}:${p.minute}`;
  const day = lang === 'ar' ? `${weekday}، ${date}` : `${weekday}, ${date}`;
  if (!slot.at) return day;
  return lang === 'he' ? `${day} בשעה ${time}` : lang === 'ar' ? `${day} الساعة ${time}` : `${day} at ${time}`;
}

const SERVICE: Record<ReceiptLang, Record<string, string>> = {
  he: { home_moxo: 'מבדק MOXO בבית', clinic_moxo: 'מבדק MOXO במכון, שני השלבים', clinic_moxo_first: 'מבדק MOXO במכון, שלב ראשון בלבד', therapy: 'טיפול', class: 'חוג', abroad: 'ליווי רפואי לילדים בחו״ל', home_visit_phone: 'ביקור בית / ייעוץ טלפוני', other: 'תשלום למכון' },
  ar: { home_moxo: 'فحص MOXO في البيت', clinic_moxo: 'فحص MOXO في المعهد، المرحلتان', clinic_moxo_first: 'فحص MOXO في المعهد، المرحلة الأولى فقط', therapy: 'علاج', class: 'دورة', abroad: 'مرافقة طبية للأطفال في الخارج', home_visit_phone: 'زيارة منزلية / استشارة هاتفية', other: 'دفعة للمعهد' },
  en: { home_moxo: 'MOXO test at home', clinic_moxo: 'MOXO test at the institute, both stages', clinic_moxo_first: 'MOXO test at the institute, stage one only', therapy: 'Therapy', class: 'Class', abroad: 'Medical escort for children abroad', home_visit_phone: 'Home visit / phone consultation', other: 'Payment to the institute' },
};
export const receiptAmount = (agorot: number) => agorot % 100 === 0 ? String(agorot / 100) : (agorot / 100).toFixed(2);
/** The MOXO request form, opened for someone who already paid: no health-fund question and no second payment step. */
export const moxoSlotLink = (lang: ReceiptLang, category: string) => `${APP}/moxo?lang=${lang}&paid=1&stages=${category === 'clinic_moxo_first' ? 'first' : 'both'}`;

const T = {
  he: {
    hello: (n: string) => n ? `שלום ${n}, כאן מכון ילדי הקסם.` : 'שלום, כאן מכון ילדי הקסם.',
    paid: 'התשלום התקבל ואומת, תודה.',
    declined: 'התשלום בכרטיס לא הושלם, ולא נרשם אצלנו תשלום.',
    review: 'קיבלנו דיווח על תשלום בכרטיס, והוא נמצא בבדיקה במכון.',
    amount: 'סכום', service: 'עבור', child: 'שם הילד/ה', reference: 'אסמכתה',
    approved: (w: string) => `מועד המבדק שנקבע: ${w}. לשינוי המועד אפשר להשיב להודעה זו.`,
    requested: (w: string) => `המועד שביקשתם: ${w}. המועד עדיין ממתין לאישור המכון, והודעת אישור תישלח בנפרד.\nאם המועד כבר אינו מתאים, אפשר לבחור מועד אחר כאן:`,
    none: 'עדיין לא נבחר מועד למבדק. לבחירת יום ושעה מועדפים:',
    closed: 'במועד שביקשתם לא מתקיימים מבדקים במכון. אפשר לבחור כל יום ושעה אחרים כאן:',
    afterLink: 'אין צורך לשלם שוב. המועד ייקבע רק לאחר אישור המכון בהודעה נפרדת.',
    declinedNext: 'אין צורך לנסות שוב לבד. אפשר להשיב להודעה זו ונמשיך משם.',
    reviewNext: 'אין לשלם שוב. לבירור אפשר להשיב להודעה זו.',
    contact: 'לבירורים: 054-402-0043.',
  },
  ar: {
    hello: (n: string) => n ? `مرحبًا ${n}، معكم معهد أطفال السحر.` : 'مرحبًا، معكم معهد أطفال السحر.',
    paid: 'تم استلام الدفع والتحقق منه، شكرًا.',
    declined: 'لم يكتمل الدفع بالبطاقة، ولم يُسجَّل لدينا أي دفع.',
    review: 'وصلنا إشعار بدفع بالبطاقة، وهو قيد الفحص في المعهد.',
    amount: 'المبلغ', service: 'مقابل', child: 'اسم الطفل/ة', reference: 'رقم المرجع',
    approved: (w: string) => `موعد الفحص المحدَّد: ${w}. لتغيير الموعد يمكن الردّ على هذه الرسالة.`,
    requested: (w: string) => `الموعد الذي طلبتموه: ${w}. الموعد ما زال بانتظار تأكيد المعهد، وسنرسل رسالة تأكيد منفصلة.\nإذا لم يعد الموعد مناسبًا، يمكن اختيار موعد آخر هنا:`,
    none: 'لم يُختَر موعد للفحص بعد. لاختيار اليوم والساعة المفضّلين:',
    closed: 'لا تُجرى فحوصات في المعهد في الموعد الذي طلبتموه. يمكن اختيار أي يوم وساعة آخرين هنا:',
    afterLink: 'لا حاجة للدفع مرة أخرى. يُحدَّد الموعد فقط بعد تأكيد المعهد في رسالة منفصلة.',
    declinedNext: 'لا حاجة للمحاولة مجددًا بأنفسكم. يمكن الردّ على هذه الرسالة ونكمل من هناك.',
    reviewNext: 'لا تدفعوا مرة أخرى. للاستفسار يمكن الردّ على هذه الرسالة.',
    contact: 'للاستفسار: 054-402-0043.',
  },
  en: {
    hello: (n: string) => n ? `Hello ${n}, this is Magic Kids Institute.` : 'Hello, this is Magic Kids Institute.',
    paid: 'Your payment was received and verified, thank you.',
    declined: 'The card payment was not completed, and no payment was recorded.',
    review: 'We received a report of a card payment, and it is being checked at the institute.',
    amount: 'Amount', service: 'For', child: "Child's name", reference: 'Reference',
    approved: (w: string) => `The test is scheduled for ${w}. To change it, reply to this message.`,
    requested: (w: string) => `The time you asked for: ${w}. It is still waiting for the institute's approval, and a separate confirmation will follow.\nIf that time no longer suits you, you can choose another one here:`,
    none: 'No time has been chosen for the test yet. To choose a preferred day and time:',
    closed: 'No tests are held at the institute on the day you asked for. You can choose any other day and time here:',
    afterLink: "There is no need to pay again. The time is set only after the institute's approval in a separate message.",
    declinedNext: 'There is no need to try again by yourself. Reply to this message and we will continue from there.',
    reviewNext: 'Please do not pay again. For questions, reply to this message.',
    contact: 'Questions: 054-402-0043.',
  },
} as const;

/** The message text. Pure; `slot` is only read for a paid MOXO test at the institute. */
export function payerReceiptText(kind: ReceiptKind, i: { language: ReceiptLang; name: string | null; childName: string | null; category: string; amountAgorot: number; reference: string; slot?: MoxoSlot | null }) {
  const lang: ReceiptLang = i.language === 'ar' || i.language === 'en' ? i.language : 'he', t = T[lang];
  const name = (i.name ?? '').trim(), child = (i.childName ?? '').trim();
  const details = [
    // A payment under review may be for another amount than the one that was asked, so the amount is left out there.
    ...(kind === 'review' ? [] : [`${t.amount}: ${receiptAmount(i.amountAgorot)} ₪`]),
    `${t.service}: ${SERVICE[lang][i.category] ?? SERVICE[lang].other}`,
    ...(child && child !== name ? [`${t.child}: ${child}`] : []),
    `${t.reference}: ${i.reference}`,
  ];
  const parts = [`${t.hello(name)}\n${t[kind]}`, details.join('\n')];
  if (kind === 'declined') parts.push(t.declinedNext);
  else if (kind === 'review') parts.push(t.reviewNext);
  else if (MOXO_CLINIC.includes(i.category) && i.slot) {
    const link = moxoSlotLink(lang, i.category), s = i.slot;
    parts.push(s.state === 'approved' ? t.approved(slotText(s, lang))
      : s.state === 'requested' ? `${t.requested(slotText(s, lang))}\n${link}\n${t.afterLink}`
      : `${s.state === 'closed' ? t.closed : t.none}\n${link}\n${t.afterLink}`);
  }
  parts.push(t.contact);
  return parts.join('\n\n');
}

/**
 * Sends the message this payment calls for, at most once per outcome. Safe to call from every path that learns
 * something about the payment; returns the outbox state, or 'disabled' / 'skipped'. Never throws.
 */
export async function notifyPayer(payment: { id: string; purpose: string; target_id: string | null } | null | undefined, opts: { now?: Date } = {}): Promise<string> {
  try {
    if (!payerReceiptEnabled()) return 'disabled';
    if (!payment || payment.purpose !== 'payment_link' || !payment.target_id) return 'skipped';
    const db = getSupabaseAdmin(), now = opts.now ?? new Date();
    const [linkRead, payRead, planRead] = await Promise.all([
      db.from('payment_links').select('id,category,prescription_id,name,child_name,phone,language,amount_agorot,upay_payment_id,paid_at,review_reason,redacted_at').eq('id', payment.target_id).maybeSingle(),
      db.from('upay_payments').select('id,reference,purpose,status,created_at,paid_at,raw_ipn,raw_return').eq('id', payment.id).maybeSingle(),
      db.from('treatment_plan_links').select('link_id').eq('link_id', payment.target_id).maybeSingle(),
    ]);
    // A card attempt of a treatment plan has its own confirmation; an unreadable binding is never guessed.
    if (linkRead.error || payRead.error || planRead.error || !linkRead.data || !payRead.data || planRead.data) return 'skipped';
    const link = linkRead.data as LinkRow, row = payRead.data as PaymentRow;
    const kind = receiptKind(link, row, now);
    if (!kind) return 'skipped';
    let slot: MoxoSlot | null = null;
    if (kind === 'paid' && MOXO_CLINIC.includes(link.category)) {
      const requests = await db.from('moxo_requests').select('status,scheduled_at,preferred_start,preferred_date,created_at').eq('phone', link.phone!).in('status', ['pending', 'approved']).order('created_at', { ascending: false }).limit(20);
      // If the requests cannot be read the receipt still goes out, with the link to choose a time.
      slot = requests.error ? { state: 'none' } : moxoSlot(requests.data ?? [], now);
    }
    const text = payerReceiptText(kind, { language: link.language, name: link.name, childName: link.child_name, category: link.category, amountAgorot: link.amount_agorot, reference: row.reference, slot });
    return await notifyOnce(receiptKey(row.id, kind), link.phone!, text, { sender: 'institute' });
  } catch { return 'unknown'; }
}
