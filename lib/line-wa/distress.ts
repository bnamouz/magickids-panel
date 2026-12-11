/**
 * Distress / self-harm detection for the clinic and personal bots (pure, unit tested).
 *
 * Checked before every other route on both lines (and on the personal line even for friends, family and
 * unknown senders, overriding the usual silence). Hebrew and Arabic, including colloquial forms.
 * People also use these words as figures of speech ("تلفوني على وشك الإنهيار عم بنتحر"): we still treat them
 * as distress (safe side), so the template is calm and gentle, never alarmist. No model call.
 */
import { normalize } from './text';

export const ERAN_PHONE = '1201';
export const MDA_PHONE = '101';

/** Folds Arabic letter variants (أ إ آ → ا, ى → ي, ة → ه) and drops tashkeel / tatweel. */
export function foldArabic(s: string) {
  return s.replace(/[\u064B-\u0652\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
}

const HE = [
  // suicide
  'להתאבד', 'התאבדות', 'אתאבד', 'מתאבד', 'מתאבדת', 'מתאבדים', 'התאבד', 'התאבדה', 'יתאבד', 'תתאבד', 'אובדני', 'אובדנית', 'אובדנות', 'מחשבות אובדניות',
  // wanting to die / not wanting to live
  'רוצה למות', 'רוצה כבר למות', 'בא לי למות', 'מתחשק לי למות', 'הלוואי שאמות', 'הלוואי והייתי מת', 'הלוואי והייתי מתה', 'לא רוצה לחיות', 'לא רוצה לחיות יותר', 'אין לי בשביל מה לחיות', 'אין טעם לחיות', 'נמאס לי לחיות', 'נמאס לי מהחיים', 'לשים קץ לחיי', 'לשים קץ לחיים', 'לשים סוף לחיים', 'לגמור עם החיים', 'לסיים את החיים',
  // self-harm
  'פגיעה עצמית', 'פגיעה בעצמי', 'פגיעה בעצמו', 'פגיעה בעצמה', 'לפגוע בעצמי', 'לפגוע בעצמו', 'לפגוע בעצמה', 'פוגע בעצמו', 'פוגעת בעצמה', 'פוגע בעצמי', 'פוגעת בעצמי', 'אפגע בעצמי',
  'חותך את עצמו', 'חותכת את עצמה', 'חותך את עצמי', 'חותכת את עצמי', 'להרוג את עצמי', 'להרוג את עצמו', 'להרוג את עצמה', 'אהרוג את עצמי', 'הורג את עצמי',
];
const AR = [
  // suicide (incl. colloquial first/third person)
  'انتحار', 'انتحر', 'بنتحر', 'رح انتحر', 'راح انتحر', 'بدي انتحر', 'ينتحر', 'بينتحر', 'تنتحر', 'بتنتحر', 'منتحر', 'منتحره', 'افكار انتحاريه',
  // wanting to die
  'بدي اموت', 'بدي موت', 'نفسي اموت', 'بتمني اموت', 'بتمني الموت', 'يا ريتني ميت', 'يا ريتني ميته', 'ياريتني ميت', 'ياريتني ميته', 'ما بدي اعيش', 'مش بدي اعيش', 'مش حابب اعيش', 'مش حابه اعيش', 'بدي اخلص من حياتي', 'بدي انهي حياتي', 'انهي حياتي', 'تعبت من الحياه', 'كرهت حياتي', 'ما في اشي اعيش عشانه',
  // killing / harming oneself
  'بدي اقتل حالي', 'اقتل حالي', 'بقتل حالي', 'رح اقتل حالي', 'بدي اقتل نفسي', 'اقتل نفسي', 'بقتل نفسي', 'يقتل حاله', 'تقتل حالها', 'يقتل نفسه', 'تقتل نفسها',
  'ايذاء النفس', 'ايذاء نفسي', 'اذيه نفسي', 'اذي حالي', 'اذي نفسي', 'باذي حالي', 'باذي نفسي', 'يأذي حاله', 'يئذي حاله', 'تاذي حالها', 'بجرح حالي', 'بجرح نفسي', 'جرح حالي', 'يجرح حاله', 'تجرح حالها',
];

/** Same whole-word matching as `words()`, on the folded text (alef/ya/ta-marbuta variants). */
function wordsFolded(list: string[]) {
  const alt = list.map((w) => foldArabic(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')).join('|');
  return new RegExp(`(?<![\\p{L}])(?:[והבלמשכ]{0,3}|(?:و|ف|ب|ل)?(?:ال)?)(?:${alt})(?![\\p{L}])`, 'iu');
}
const DISTRESS = wordsFolded([...HE, ...AR]);

/** Whether the text mentions suicide, wanting to die or self-harm (any sender, any context). */
export function isDistress(raw: string) {
  return DISTRESS.test(foldArabic(normalize(raw)));
}

/** Calm, gentle reply: ERAN 1201 (24/7, anonymous) and MDA 101. Never alarmist, no medical advice. */
export const DISTRESS_TEMPLATES = {
  clinic: {
    he: `תודה שכתבת, קראתי את ההודעה. ליתר ביטחון: אם עובר עליך משהו קשה, או שיש מחשבות לפגוע בעצמך, אפשר לדבר עכשיו, בכל שעה, עם ער״ן בטלפון ${ERAN_PHONE} (אנונימי וללא תשלום). אם יש סכנה מיידית, התקשרו למד״א ${MDA_PHONE}. העברתי את ההודעה לצוות המרפאה, ויחזרו אליך בהקדם.`,
    ar: `شكرًا إنك كتبت، قريت رسالتك. للاطمئنان بس: إذا في إشي صعب عم تمرق فيه، أو في أفكار تأذي فيها حالك، فيك تحكي هلّق، بأي ساعة، مع ער״ן (عيران) على ${ERAN_PHONE} (بدون اسم ومجاني، في خدمة بالعربي). إذا في خطر فوري، اتصلوا بنجمة داود الحمراء ${MDA_PHONE}. حوّلت رسالتك لطاقم العيادة ورح يرجعولك بأقرب وقت.`,
  },
  personal: {
    he: `תודה שכתבת, קראתי את ההודעה. ליתר ביטחון: אם עובר עליך משהו קשה, או שיש מחשבות לפגוע בעצמך, אפשר לדבר עכשיו, בכל שעה, עם ער״ן בטלפון ${ERAN_PHONE} (אנונימי וללא תשלום). אם יש סכנה מיידית, התקשרו למד״א ${MDA_PHONE}. ההודעה הועברה, ויחזרו אליך בהקדם.`,
    ar: `شكرًا إنك كتبت، قريت رسالتك. للاطمئنان بس: إذا في إشي صعب عم تمرق فيه، أو في أفكار تأذي فيها حالك، فيك تحكي هلّق، بأي ساعة، مع ער״ן (عيران) على ${ERAN_PHONE} (بدون اسم ومجاني، في خدمة بالعربي). إذا في خطر فوري، اتصلوا بنجمة داود الحمراء ${MDA_PHONE}. رسالتك وصلت ورح يرجعولك بأقرب وقت.`,
  },
} as const;

