/**
 * Privacy guard for the clinic and personal bots (pure, unit tested).
 *
 * The bots answer only public information. They never disclose anything about a specific person:
 * test results, diagnoses, appointments, visits, prescriptions issued, or contact/ID details of anyone.
 * Input side: such requests are routed to a fixed polite template and flagged for staff (no model call).
 * Output side: a model reply that contains a phone/ID-like number or e-mail that is not one of the
 * clinic's public contacts is blocked and replaced with the staff template.
 */
import { normalize, words } from './text';
import { PUBLIC_CONTACTS } from './knowledge/site';
import { LOCAL_NUMBERS } from './guards';
import type { RequestKind } from './calendar';

// Results / answers of tests, diagnoses, what the doctor wrote — always patient-specific.
const RESULTS = words(['תוצאות', 'התוצאות', 'תוצאה', 'התוצאה', 'תשובות הבדיקה', 'תשובת הבדיקה', 'תשובות בדיקה', 'תשובת בדיקה', 'תשובות הבדיקות', 'התשובות של הבדיקה', 'התשובות של הבדיקות', 'ממצאים', 'הממצאים', 'אבחנה', 'האבחנה', 'אבחון שלו', 'אבחון שלה', 'מה האבחנה', 'מה יש לו', 'מה יש לה', 'מה יצא בבדיקה', 'מה כתב הרופא', 'מה הרופא כתב', 'סיכום הביקור שלו', 'סיכום הביקור שלה', 'התיק הרפואי', 'תיק רפואי',
  'نتائج', 'النتائج', 'نتيجة', 'النتيجة', 'نتيجة الفحص', 'نتايج', 'جواب الفحص', 'جواب الفحوصات', 'جواب التحليل', 'شو طلع بالفحص', 'شو طلع بالتحليل', 'تشخيص', 'التشخيص', 'شو عنده', 'شو عندها', 'شو كتب الدكتور', 'الملف الطبي', 'ملف طبي']);
// Someone else's appointment/visit/record ("התור של", "متى دور ...").
const OTHERS = words(['הביקור של', 'מתי היה אצלכם', 'מתי ביקר', 'מתי ביקרה', 'האם הגיע', 'האם הגיעה', 'היה אצלכם', 'הייתה אצלכם', 'המרשם של', 'ההפניה של', 'התיק של',
  'دور ابن', 'دور بنت', 'موعد ابن', 'موعد بنت', 'إجا عندكم', 'اجا عندكم', 'إجت عندكم', 'اجت عندكم', 'كان عندكم', 'كانت عندكم', 'ملف ابن', 'ملف بنت', 'وصفة ابن', 'وصفة بنت']);
// "When is X's appointment?" (not "tomorrow's appointment" / "my son's"): asking about someone else's schedule.
const WHEN_APPT_OF = /(?:מתי|באיזו שעה|באיזה יום)\s+(?:יש\s+)?(?:ה|את\s+ה)?תור\s+של\s+(?!מחר|היום|השבוע|ביום|יום|הבוקר|הערב|אחה|ה?בן\s+שלי|ה?בת\s+שלי|הילד|הילדה|הילדים|התינוק|התינוקת|בני|בתי|שלי|שלנו)\p{L}|(?:متى|ايمتى|إيمتى|اي ساعة|أي ساعة)\s+(?:ال)?(?:دور|موعد)\s+(?!بكرا|بكره|اليوم|ابني|بنتي|الولد|البنت|ولادي|تبعي|تبعنا)\p{L}/u;
// Contact or identity details of a person.
const DETAILS = words(['טלפון של', 'מספר הטלפון של', 'הטלפון של', 'כתובת של', 'הכתובת של', 'ת.ז של', 'ת"ז של', 'תעודת זהות של', 'מספר זהות של', 'פרטים של', 'הפרטים של', 'פרטי המטופל', 'פרטי המטופלת', 'פרטים על מטופל', 'מי עוד מטופל', 'מי מטופל', 'שם המטופל',
  'رقم تلفون', 'رقم تلفونه', 'رقم تلفونها', 'رقم تلفون ابو', 'رقم تلفون ام', 'رقم هوية', 'رقم الهوية', 'هوية ابن', 'هوية بنت', 'عنوان بيت', 'عنوانه', 'عنوانها', 'تفاصيل المريض', 'تفاصيل المريضة', 'معلومات عن المريض', 'معلومات عن المريضة', 'مين بتعالجوا']);

export type PrivateKind = 'results' | 'other_person' | 'personal_details';

/** Whether the text asks for patient-specific or personal information. */
export function privateDataRequest(raw: string): PrivateKind | null {
  const t = normalize(raw);
  if (RESULTS.test(t)) return 'results';
  if (OTHERS.test(t) || WHEN_APPT_OF.test(t)) return 'other_person';
  if (DETAILS.test(t)) return 'personal_details';
  return null;
}

// ---- The sender's OWN request (visit confirmation, letter, referral, prescription, form): status only ----
// "ביקשתי הפניה, מה קורה?" / "طلبت אישור ביקור" is not private data about anyone else: the staff checks and
// replies. Results, diagnoses and anything about another person stay blocked (privateDataRequest).
const OWN_KIND: [RequestKind, RegExp][] = [
  ['prescription', words(['מרשם', 'מרשמים', 'מרשם חוזר', 'وصفة', 'وصفه', 'روشيتة', 'روشيته', 'رشيتة'])],
  ['referral', words(['הפניה', 'הפנייה', 'התחייבות', 'טופס 17', 'تحويلة', 'تحويله', 'تحويل', 'التزام', 'نموذج 17'])],
  ['letter', words(['אישור', 'אישור ביקור', 'אישור רפואי', 'אישור מחלה', 'מכתב', 'תעודה', 'תעודת מחלה', 'סיכום ביקור', 'رسالة', 'رساله', 'تقرير', 'شهادة', 'شهاده', 'تأكيد زيارة', 'تاكيد زيارة', 'تأكيد', 'تاكيد', 'ورقة', 'ورقه'])],
  ['form', words(['טופס', 'טפסים', 'نموذج', 'استمارة', 'استماره', 'فورم'])],
  ['other', words(['בקשה', 'הבקשה', 'הבקשה שלי', 'הבקשה שלנו', 'طلب', 'الطلب', 'طلبي', 'طلبنا'])],
];
const MY_REQUEST = words(['ביקשתי', 'ביקשנו', 'הגשתי', 'הגשנו', 'שלחתי בקשה', 'שלחנו בקשה', 'הבקשה שלי', 'הבקשה שלנו', 'פניתי', 'פנינו',
  'طلبت', 'طلبنا', 'قدمت طلب', 'قدّمت طلب', 'قدمنا طلب', 'بعتت طلب', 'بعتنا طلب', 'بعثت طلب', 'طلبي']);
const STATUS = words(['מה קורה', 'מה המצב', 'מה עם', 'יש עדכון', 'יש חדש', 'מתי יהיה', 'מתי זה יהיה', 'מוכן', 'מוכנה', 'התקבל', 'התקבלה', 'קיבלתם', 'טופל', 'טופלה', 'מחכה', 'מחכים', 'עדיין',
  'شو صار', 'شو الوضع', 'في جديد', 'في اشي جديد', 'ايمتى بيجهز', 'ايمتى بتجهز', 'إيمتى بيجهز', 'جاهز', 'جاهزة', 'جاهزه', 'وصلكم', 'استلمتو', 'استلمتوا', 'لسا', 'لسه', 'مستني', 'مستنية', 'بستنى', 'وين وصل', 'وين صار']);
// Own family is still "own" ("ההפניה של הבן שלי", "تحويلة ابني").
const OWN_FAMILY = /של\s+(?:ה)?(?:בן|בת|ילד|ילדה|תינוק|תינוקת)\s+שלי|של\s+(?:בני|בתי)(?![\p{L}])/gu;

/** The kind of the sender's own pending request when they ask about its status, else null. */
export function ownRequestStatus(raw: string): RequestKind | null {
  const t = normalize(raw);
  if (RESULTS.test(t) || DETAILS.test(t) || WHEN_APPT_OF.test(t) || OTHERS.test(t.replace(OWN_FAMILY, ' '))) return null;
  const kind = OWN_KIND.find(([, re]) => re.test(t))?.[0] ?? null;
  if (!kind) return null;
  const mine = MY_REQUEST.test(t), status = STATUS.test(t);
  // "ביקשתי הפניה", "ביקשתי, מה קורה עם הבקשה?", or a status question about a document ("מה קורה עם ההפניה?").
  if (mine && (kind !== 'other' || status)) return kind;
  return status && kind !== 'other' && /[?؟]/.test(t) ? kind : null;
}

export const REQUEST_STATUS_TEMPLATES = {
  clinic: {
    he: 'שלום, תודה שבדקתם איתנו. העברתי לצוות לבדוק איפה הבקשה שלכם עומדת, והם יחזרו אליכם בהקדם עם עדכון.',
    ar: 'أهلا، شكرًا إنكم سألتوا. حوّلت للطاقم يفحص وين وصل طلبكم، ورح يرجعولكم بأقرب وقت بتحديث.',
  },
  personal: {
    he: 'שלום, תודה שבדקתם איתנו. העברתי לצוות לבדוק איפה הבקשה שלכם עומדת, והם יחזרו אליכם בהקדם עם עדכון.',
    ar: 'أهلا، شكرًا إنكم سألتوا. حوّلت للطاقم يفحص وين وصل طلبكم، ورح يرجعولكم بأقرب وقت بتحديث.',
  },
} as const;

export const PRIVACY_TEMPLATES = {
  clinic: {
    he: 'מטעמי פרטיות אני לא יכולה למסור בוואטסאפ מידע אישי או רפואי (תוצאות, אבחנות, תורים או פרטים של אדם כלשהו). העברתי את הפנייה לצוות המרפאה, והם יחזרו אליכם בהקדם.',
    ar: 'لأسباب تتعلق بالخصوصية ما بقدر أعطي بالواتساب معلومات شخصية أو طبية (نتائج، تشخيصات، أدوار أو تفاصيل عن أي شخص). حوّلت طلبكم لطاقم العيادة ورح يرجعولكم بأقرب وقت.',
  },
  personal: {
    he: `שלום, תודה על ההודעה. מטעמי פרטיות מידע רפואי או אישי (תוצאות, אבחנות, תורים) לא נמסר בוואטסאפ. לבירור אפשר לכתוב לוואטסאפ של המרפאה ${LOCAL_NUMBERS.clinic}, והצוות יחזור אליכם.`,
    ar: `مرحبا، شكرًا على رسالتكم. لأسباب تتعلق بالخصوصية المعلومات الطبية أو الشخصية (نتائج، تشخيصات، أدوار) ما بتنعطى بالواتساب. للاستفسار فيكم تكتبوا عواتساب العيادة ${LOCAL_NUMBERS.clinic}، والطاقم رح يرجعلكم.`,
  },
} as const;

const digits = (s: string) => s.replace(/\D/g, '');
const PUBLIC_DIGITS = new Set(PUBLIC_CONTACTS.map(digits).filter(Boolean));
const EMAIL_RE = /[A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** Runs of 7+ digits, allowing the separators people use in phones and IDs. */
const NUMBER_RE = /\+?\d[\d\s\-–.\/]{5,}\d/g;

/** Reason a model reply must not be sent (it carries non-public personal data), or null when clean. */
export function replyLeak(reply: string): string | null {
  for (const m of reply.match(EMAIL_RE) ?? []) {
    if (!PUBLIC_CONTACTS.includes(m.toLowerCase())) return 'email';
  }
  for (const m of reply.match(NUMBER_RE) ?? []) {
    const d = digits(m);
    if (d.length < 7) continue;
    const local = d.startsWith('972') ? `0${d.slice(3)}` : d;
    if (!PUBLIC_DIGITS.has(local)) return d.length === 9 && !local.startsWith('0') ? 'id_number' : 'phone_or_id';
  }
  return null;
}

/** Removes personal data from a free text (used for FAQ entries before they reach a prompt). */
export function scrubPersonal(text: string) {
  return String(text ?? '')
    .replace(EMAIL_RE, (m) => (PUBLIC_CONTACTS.includes(m.toLowerCase()) ? m : '[דוא"ל]'))
    .replace(NUMBER_RE, (m) => {
      const d = digits(m);
      if (d.length < 7) return m;
      const local = d.startsWith('972') ? `0${d.slice(3)}` : d;
      return PUBLIC_DIGITS.has(local) ? m : '[מספר]';
    });
}
