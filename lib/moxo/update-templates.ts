/**
 * Ready replies the staff can send on WhatsApp to whoever asked for a MOXO test (from the institute number unless another is picked).
 * Each one is only a starting text: the staff member reads it, may edit it, and sends one message per click.
 */
export type MoxoUpdateLanguage = 'he' | 'ar' | 'en';
export const MOXO_UPDATE_KEYS = ['not_eligible', 'need_referral', 'referral_invalid', 'eligible', 'in_review', 'paid', 'free'] as const;
export type MoxoUpdateKey = typeof MOXO_UPDATE_KEYS[number];

/**
 * The WhatsApp numbers an update can leave from, in the order the staff dialog offers them.
 * The institute number comes first and is the one used unless the staff member picks another.
 */
export const MOXO_UPDATE_SENDERS = ['institute', 'doctor', 'clinic'] as const;
export type MoxoUpdateSender = typeof MOXO_UPDATE_SENDERS[number];
export const MOXO_UPDATE_SENDER_INFO: Record<MoxoUpdateSender, { label: string; local: string }> = {
  institute: { label: 'מספר המכון', local: '054-402-0043' },
  doctor: { label: 'המספר של ד״ר נמוז', local: '050-995-5137' },
  clinic: { label: 'מספר מרפאת הילדים', local: '054-349-6656' },
};

/** What the staff member sees in the list (always Hebrew). */
export const MOXO_UPDATE_LABELS: Record<MoxoUpdateKey, string> = {
  not_eligible: 'אין זכאות דרך מכבי (אין מכבי שלי): שני השלבים 944 ₪ או שלב ראשון בלבד 472 ₪, עם קישורי תשלום',
  need_referral: 'חסרה הפניה מהרופא',
  referral_invalid: 'ההפניה אינה בתוקף או אינה קריאה',
  eligible: 'הזכאות דרך מכבי אושרה (27.10 ₪), המועד יישלח בנפרד',
  in_review: 'הבקשה התקבלה ונמצאת בבדיקה',
  paid: 'התשלום התקבל, המועד יישלח בנפרד',
  free: 'הודעה חופשית',
};

/** The test has two stages (without medication, then with medication). A family may ask for both, or for the first one only. */
export type MoxoStages = 'both' | 'first';
const PAY: Record<MoxoStages, string> = {
  both: 'https://app.magickidsinstitute.com/pay?service=clinic_moxo',
  first: 'https://app.magickidsinstitute.com/pay?service=clinic_moxo_first',
};
export const moxoPayLink = (language: MoxoUpdateLanguage, stages: MoxoStages = 'both') => language === 'he' ? PAY[stages] : `${PAY[stages]}&lang=${language}`;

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
    not_eligible: `לפי מערכות מכבי אין זכאות למבדק דרך הקופה, מאחר שאין ביטוח מכבי שלי, ולכן המבדק בתשלום מלא.\n\nמבדק MOXO מתבצע בשני שלבים:\n1. שלב ראשון: מבדק ללא תרופה.\n2. שלב שני: מבדק עם תרופה.\n\nהעלות:\n- שני השלבים: 944 ₪ (800 ₪ + מע״מ).\n- שלב ראשון בלבד, ללא תרופה: 472 ₪ (400 ₪ + מע״מ).\n\nלתשלום עבור שני השלבים:\n${moxoPayLink('he')}\nלתשלום עבור השלב הראשון בלבד:\n${moxoPayLink('he', 'first')}\nהתשלום אינו קובע תור; הודעה עם מועד המבדק תישלח בנפרד.`,
    need_referral: 'כדי לבדוק את הזכאות במכבי חסרה לנו הפניה בתוקף מהרופא המפנה. אפשר לשלוח צילום או קובץ של ההפניה בהודעה חוזרת כאן.',
    referral_invalid: 'ההפניה שהתקבלה אינה בתוקף או אינה קריאה. נבקש לשלוח הפניה בתוקף וברורה בהודעה חוזרת כאן.',
    eligible: 'הזכאות למבדק דרך מכבי אושרה. עלות המבדק לחברי מכבי שלי 27.10 ₪ לשני השלבים יחד, שמשלמים במכון או בכרטיס אשראי בקישור שמקבלים בעת ביצוע המבדק. הודעה עם מועד המבדק תישלח בנפרד.',
    in_review: 'הבקשה התקבלה ונמצאת בבדיקה. נעדכן כאן כשתהיה תשובה.',
    paid: 'התשלום עבור המבדק התקבל, תודה. הודעה עם מועד המבדק תישלח בנפרד.',
  },
  ar: {
    not_eligible: `بحسب أنظمة مكابي لا يوجد استحقاق للفحص عن طريق الصندوق، لعدم وجود تأمين مكابي شيلي، ولذلك الفحص بتكلفة كاملة.\n\nفحص MOXO يُجرى على مرحلتين:\n1. المرحلة الأولى: فحص بدون دواء.\n2. المرحلة الثانية: فحص مع دواء.\n\nالتكلفة:\n- المرحلتان معًا: 944 ₪ (800 ₪ + ضريبة القيمة المضافة).\n- المرحلة الأولى فقط، بدون دواء: 472 ₪ (400 ₪ + ضريبة القيمة المضافة).\n\nللدفع مقابل المرحلتين:\n${moxoPayLink('ar')}\nللدفع مقابل المرحلة الأولى فقط:\n${moxoPayLink('ar', 'first')}\nالدفع لا يحجز موعدًا؛ سنرسل رسالة منفصلة بموعد الفحص.`,
    need_referral: 'لفحص الاستحقاق في مكابي تنقصنا إحالة سارية المفعول من الطبيب المُحيل. يمكن إرسال صورة أو ملف الإحالة في رسالة ردّ هنا.',
    referral_invalid: 'الإحالة التي وصلتنا غير سارية المفعول أو غير مقروءة. نرجو إرسال إحالة سارية وواضحة في رسالة ردّ هنا.',
    eligible: 'تم تأكيد الاستحقاق للفحص عن طريق مكابي. تكلفة الفحص لأعضاء مكابي شيلي 27.10 ₪ للمرحلتين معًا، تُدفع في المعهد أو ببطاقة الائتمان عبر رابط تستلمونه عند إجراء الفحص. سنرسل رسالة منفصلة بموعد الفحص.',
    in_review: 'تم استلام الطلب وهو قيد الفحص. سنبلغكم هنا عند وجود ردّ.',
    paid: 'تم استلام الدفع مقابل الفحص، شكرًا. سنرسل رسالة منفصلة بموعد الفحص.',
  },
  en: {
    not_eligible: `According to Maccabi's systems there is no eligibility for the test through the health fund, because there is no Maccabi Sheli insurance, so the test is at full price.\n\nThe MOXO test is done in two stages:\n1. Stage one: a test without medication.\n2. Stage two: a test with medication.\n\nCost:\n- Both stages: ₪944 (₪800 + VAT).\n- Stage one only, without medication: ₪472 (₪400 + VAT).\n\nTo pay for both stages:\n${moxoPayLink('en')}\nTo pay for stage one only:\n${moxoPayLink('en', 'first')}\nPayment does not book an appointment; a separate message with the test date will follow.`,
    need_referral: 'To check eligibility with Maccabi we are missing a valid referral from the referring physician. You can send a photo or file of the referral in a reply here.',
    referral_invalid: 'The referral we received is not valid or not readable. Please send a valid, clear referral in a reply here.',
    eligible: 'Eligibility for the test through Maccabi has been confirmed. For Maccabi Sheli members the test costs ₪27.10 for both stages together, paid at the institute or by credit card through a link you receive at the time of the test. A separate message with the test date will follow.',
    in_review: 'The request was received and is being reviewed. We will update you here when there is an answer.',
    paid: 'The payment for the test was received, thank you. A separate message with the test date will follow.',
  },
};

/** The text placed in the editor for one ready reply. "free" is only the opening line, for the staff member to continue. */
export function moxoUpdateText(key: MoxoUpdateKey, language: MoxoUpdateLanguage, names: Names): string {
  const n = { contact: names.contact.trim(), patient: names.patient.trim() };
  return key === 'free' ? `${opening[language](n)} ` : `${opening[language](n)} ${body[language][key]} ${closing[language]}`;
}
