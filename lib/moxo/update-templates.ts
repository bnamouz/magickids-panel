/**
 * Ready replies the staff can send from the institute WhatsApp to whoever asked for a MOXO test.
 * Each one is only a starting text: the staff member reads it, may edit it, and sends one message per click.
 */
export type MoxoUpdateLanguage = 'he' | 'ar' | 'en';
export const MOXO_UPDATE_KEYS = ['not_eligible', 'need_referral', 'referral_invalid', 'eligible', 'in_review', 'paid', 'free'] as const;
export type MoxoUpdateKey = typeof MOXO_UPDATE_KEYS[number];

/** What the staff member sees in the list (always Hebrew). */
export const MOXO_UPDATE_LABELS: Record<MoxoUpdateKey, string> = {
  not_eligible: 'אין זכאות דרך מכבי (אין מכבי שלי): עלות מלאה 944 ₪ וקישור לתשלום',
  need_referral: 'חסרה הפניה מהרופא',
  referral_invalid: 'ההפניה אינה בתוקף או אינה קריאה',
  eligible: 'הזכאות דרך מכבי אושרה, המועד יישלח בנפרד',
  in_review: 'הבקשה התקבלה ונמצאת בבדיקה',
  paid: 'התשלום התקבל, המועד יישלח בנפרד',
  free: 'הודעה חופשית',
};

const PAY = 'https://app.magickidsinstitute.com/pay?service=clinic_moxo';
export const moxoPayLink = (language: MoxoUpdateLanguage) => language === 'he' ? PAY : `${PAY}&lang=${language}`;

type Names = { contact: string; patient: string };
const opening: Record<MoxoUpdateLanguage, (n: Names) => string> = {
  he: n => `שלום ${n.contact}, כאן מכון ילדי הקסם לגבי בקשת מבדק MOXO עבור ${n.patient}.`,
  ar: n => `مرحبًا ${n.contact}، معكم معهد أطفال السحر بخصوص طلب فحص MOXO لـ ${n.patient}.`,
  en: n => `Hello ${n.contact}, this is Magic Kids Institute about the MOXO test request for ${n.patient}.`,
};
const closing: Record<MoxoUpdateLanguage, string> = {
  he: 'לבירורים: 0544020043.',
  ar: 'للاستفسار: 0544020043.',
  en: 'Questions: 0544020043.',
};
const body: Record<MoxoUpdateLanguage, Record<Exclude<MoxoUpdateKey, 'free'>, string>> = {
  he: {
    not_eligible: `לפי מערכות מכבי אין זכאות למבדק דרך הקופה, מאחר שאין ביטוח מכבי שלי. עלות המבדק מלאה: 944 ₪ (800 ₪ + מע״מ).\nלתשלום:\n${moxoPayLink('he')}\nהתשלום אינו קובע תור; הודעה עם מועד המבדק תישלח בנפרד.`,
    need_referral: 'כדי לבדוק את הזכאות במכבי חסרה לנו הפניה בתוקף מהרופא המפנה. אפשר לשלוח צילום או קובץ של ההפניה בהודעה חוזרת כאן.',
    referral_invalid: 'ההפניה שהתקבלה אינה בתוקף או אינה קריאה. נבקש לשלוח הפניה בתוקף וברורה בהודעה חוזרת כאן.',
    eligible: 'הזכאות למבדק דרך מכבי אושרה. הודעה עם מועד המבדק תישלח בנפרד.',
    in_review: 'הבקשה התקבלה ונמצאת בבדיקה. נעדכן כאן כשתהיה תשובה.',
    paid: 'התשלום עבור המבדק התקבל, תודה. הודעה עם מועד המבדק תישלח בנפרד.',
  },
  ar: {
    not_eligible: `بحسب أنظمة مكابي لا يوجد استحقاق للفحص عن طريق الصندوق، لعدم وجود تأمين مكابي شيلي. تكلفة الفحص كاملة: 944 ₪ (800 ₪ + ضريبة القيمة المضافة).\nللدفع:\n${moxoPayLink('ar')}\nالدفع لا يحجز موعدًا؛ سنرسل رسالة منفصلة بموعد الفحص.`,
    need_referral: 'لفحص الاستحقاق في مكابي تنقصنا إحالة سارية المفعول من الطبيب المُحيل. يمكن إرسال صورة أو ملف الإحالة في رسالة ردّ هنا.',
    referral_invalid: 'الإحالة التي وصلتنا غير سارية المفعول أو غير مقروءة. نرجو إرسال إحالة سارية وواضحة في رسالة ردّ هنا.',
    eligible: 'تم تأكيد الاستحقاق للفحص عن طريق مكابي. سنرسل رسالة منفصلة بموعد الفحص.',
    in_review: 'تم استلام الطلب وهو قيد الفحص. سنبلغكم هنا عند وجود ردّ.',
    paid: 'تم استلام الدفع مقابل الفحص، شكرًا. سنرسل رسالة منفصلة بموعد الفحص.',
  },
  en: {
    not_eligible: `According to Maccabi's systems there is no eligibility for the test through the health fund, because there is no Maccabi Sheli insurance. The test is at full price: ₪944 (₪800 + VAT).\nTo pay:\n${moxoPayLink('en')}\nPayment does not book an appointment; a separate message with the test date will follow.`,
    need_referral: 'To check eligibility with Maccabi we are missing a valid referral from the referring physician. You can send a photo or file of the referral in a reply here.',
    referral_invalid: 'The referral we received is not valid or not readable. Please send a valid, clear referral in a reply here.',
    eligible: 'Eligibility for the test through Maccabi has been confirmed. A separate message with the test date will follow.',
    in_review: 'The request was received and is being reviewed. We will update you here when there is an answer.',
    paid: 'The payment for the test was received, thank you. A separate message with the test date will follow.',
  },
};

/** The text placed in the editor for one ready reply. "free" is only the opening line, for the staff member to continue. */
export function moxoUpdateText(key: MoxoUpdateKey, language: MoxoUpdateLanguage, names: Names): string {
  const n = { contact: names.contact.trim(), patient: names.patient.trim() };
  return key === 'free' ? `${opening[language](n)} ` : `${opening[language](n)} ${body[language][key]} ${closing[language]}`;
}
