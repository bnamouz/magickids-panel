/**
 * Curated public knowledge for the clinic WhatsApp bot (and the personal bot's patient redirects).
 *
 * Every fact here is copied from the owner's public sites (magickidsinstitute.com, drbaseem.com) or from
 * the booking engine in this repo, and carries its source. Nothing here is about a specific patient.
 * Hours are NOT copied: they come from lib/booking/schedule.ts at runtime (weeklyHours), and the test
 * suite checks the published hours on the site against the schedule.
 *
 * Prices and HMO (קופות חולים) rules appear only where the site publishes them, verbatim, and only in
 * entries marked `published_price`. The bot may quote them only as written, with no other price or HMO rule.
 * Excluded on purpose: the owner's personal phone (listed on drbaseem.com/contact), medical articles
 * (no medical advice), and third-party listings with outdated hours.
 */
import { ADDRESS } from '@/lib/addresses';
import { LOCAL_NUMBERS } from '@/lib/line-wa/guards';

export type SiteKnowledge = {
  id: string;
  topic: string;
  he: string;
  ar: string;
  /** Public URL (or repo path) the fact was taken from. */
  source: string;
  /** Contains a price or an HMO rule published on the site. */
  published_price?: boolean;
};

const MK = 'https://magickidsinstitute.com';
export const SITE_RETRIEVED = '2026-12-10';
export const CLINIC_EMAIL = 'magickids@magickidsinstitute.com';

export const SITE_KNOWLEDGE: SiteKnowledge[] = [
  {
    id: 'identity', topic: 'מי אנחנו',
    he: 'מרפאת ד"ר בסים נמוז לרפואת ילדים בשפרעם, ולידה מכון ילדי הקסם (Magic Kids Institute) למרפאת קשב וריכוז, MOXO, התפתחות הילד ושירותים נוספים. הצוות מדבר עברית וערבית.',
    ar: 'عيادة د. بسيم نموز لطب الأطفال في شفاعمرو، ومعها معهد أطفال السحر (Magic Kids Institute) لعيادة الانتباه والتركيز وMOXO وتطوّر الطفل وخدمات أخرى. الطاقم بحكي عبري وعربي.',
    source: `${MK}/he/about.html`,
  },
  {
    id: 'address', topic: 'כתובת',
    he: `כתובת מרפאת הילדים: ${ADDRESS.pediatrics.he}. מכון ילדי הקסם (קשב וריכוז, MOXO) נמצא בכתובת אחרת: ${ADDRESS.institute.he}.`,
    ar: `عنوان عيادة الأطفال: ${ADDRESS.pediatrics.ar}. معهد أطفال السحر (الانتباه والتركيز، MOXO) بعنوان ثاني: ${ADDRESS.institute.ar}.`,
    source: `${MK}/he/contact.html`,
  },
  {
    id: 'contact', topic: 'יצירת קשר',
    he: `וואטסאפ מרפאת הילדים ${LOCAL_NUMBERS.clinic}. מזכירות המרפאה בטלפון בשעות פעילות המרפאה: 04-871-7911. מכון ילדי הקסם (MOXO, קשב וריכוז): וואטסאפ ${LOCAL_NUMBERS.institute}. דוא"ל: ${CLINIC_EMAIL}.`,
    ar: `واتساب عيادة الأطفال ${LOCAL_NUMBERS.clinic}. سكرتارية العيادة بالتلفون خلال ساعات عمل العيادة: 04-871-7911. معهد أطفال السحر (MOXO، الانتباه والتركيز): واتساب ${LOCAL_NUMBERS.institute}. البريد الإلكتروني: ${CLINIC_EMAIL}.`,
    source: `${MK}/he/contact.html`,
  },
  {
    id: 'booking', topic: 'קביעת תור',
    he: 'קובעים תור במרפאת הילדים בקישור: בוחרים יום ושעה פנויים, ממלאים פרטי הילד וההורה ומאשרים. אחרי שמופיע אישור התור הוא נשמר בלי צורך באישור המזכירות, ובאישור יש קישור אישי לביטול. אפשר לפנות גם דרך אתר מכבי. אם היומן לא זמין, פונים למרפאה.',
    ar: 'بتحجزوا دور بعيادة الأطفال بالرابط: بتختاروا يوم وساعة فاضيين، بتعبّوا تفاصيل الطفل وولي الأمر وبتأكدوا. بعد ما يطلع تأكيد الحجز الدور بنحفظ بدون موافقة السكرتارية، وبالتأكيد في رابط شخصي للإلغاء. فيكم كمان تتوجهوا عن طريق موقع مكابي. إذا التقويم مش متاح تواصلوا مع العيادة.',
    source: `${MK}/he/booking.html`,
  },
  {
    id: 'doctor_request', topic: 'בקשה לרופא ללא תור',
    he: 'בעמוד קביעת התור של מרפאת הילדים יש "בקשה מהרופא ללא תור" לבקשות שאינן דחופות (למשל מרשם, הפניה או אישור). הבקשה נרשמת ביומן המרפאה ומטופלת ביום הפעילות הקרוב; היא אינה קביעת תור ואין התחייבות לזמן מענה. למטופלי מכבי יש לבצע קודם אישור ביקור ללא כרטיס.',
    ar: 'بصفحة حجز الدور لعيادة الأطفال في "طلب من الطبيب دون حجز موعد" للطلبات غير المستعجلة (مثل وصفة، تحويلة أو شهادة). الطلب بنسجّل بتقويم العيادة وبتعالج بأقرب يوم عمل؛ هو مش حجز دور وما في التزام بوقت رد. لمؤمَّني مكابي لازم أول إشي تأكيد زيارة بدون بطاقة.',
    source: `${MK}/he/booking.html (טופס "בקשה מהרופא ללא תור", components/booking/DoctorRequest.tsx)`,
  },
  {
    id: 'blood_tests', topic: 'בדיקות דם',
    he: 'בדיקות דם מתבצעות במרפאה ביום רביעי בין 07:30 ל־09:00.',
    ar: 'فحوصات الدم بتنعمل بالعيادة يوم الأربعاء بين 07:30 و 09:00.',
    source: 'lib/line-wa/clinic.ts (BLOOD_TEST_HOURS) ורשימת המעבדה של מכבי',
  },
  {
    id: 'services', topic: 'שירותי מרפאת הילדים',
    he: 'רפואת ילדים כללית, חיסונים וייעוץ מונע, בדיקות שגרה ומעקב גדילה, ייעוץ להורים, הערכה ומעקב רפואי, בעיות נשימה ואלרגיות, זיהומים ומחלות ילדים, הפרעות קשב וריכוז (במכון).',
    ar: 'طب أطفال عام، تطعيمات واستشارة وقائية، فحوصات روتينية ومتابعة نمو، استشارة للأهل، تقييم ومتابعة طبية، مشاكل تنفس وحساسية، التهابات وأمراض أطفال، اضطرابات الانتباه والتركيز (بالمعهد).',
    source: `${MK}/he/treatments.html`,
  },
  {
    id: 'doctor', topic: 'על הרופא',
    he: 'ד"ר בסים נמוז: רופא מ־2011, מומחה ברפואת ילדים מ־2015, עם רקע בקרדיולוגיית ילדים ויותר מ־5 שנות ניסיון באבחון וטיפול בהפרעות קשב. מדבר עברית וערבית.',
    ar: 'د. بسيم نموز: طبيب من 2011، أخصائي طب أطفال من 2015، مع خلفية بقلب الأطفال وأكثر من 5 سنين خبرة بتشخيص وعلاج اضطرابات الانتباه. بحكي عبري وعربي.',
    source: `${MK}/he/doctors.html`,
  },
  {
    id: 'adhd_clinic', topic: 'מרפאת קשב וריכוז',
    he: `מרפאת הקשב והריכוז פועלת במכון ילדי הקסם, לילדים מגיל 6 (מבוגרים מגיל 18 במסלול נפרד). פותחים תיק, ממלאים שאלון הורים ושאלון מורה, ואז הצוות מתאם מועד; ההערכות ביום רביעי אחר הצהריים. לכל פרט נוסף: וואטסאפ המכון ${LOCAL_NUMBERS.institute}.`,
    ar: `عيادة الانتباه والتركيز بتشتغل بمعهد أطفال السحر، للأطفال من عمر 6 (البالغين من 18 بمسار منفصل). بتفتحوا ملف، بتعبّوا استبيان الأهل واستبيان المعلم، وبعدها الطاقم بنسّق موعد؛ التقييمات يوم الأربعاء بعد الظهر. لأي تفصيل: واتساب المعهد ${LOCAL_NUMBERS.institute}.`,
    source: `${MK}/he/adhd.html`,
  },
  {
    id: 'moxo', topic: 'MOXO',
    he: `בדיקת MOXO במכון בימי שלישי וחמישי 09:00–13:00, בשני שלבים. מחירים כפי שמפורסמים באתר: מבוטחי מכבי שלי עם הפניה 27.10 ₪ לשני השלבים; אחרת 944 ₪ (800 ₪ + מע"מ) לשני השלבים או 472 ₪ (400 ₪ + מע"מ) לשלב הראשון בלבד. תיאום: וואטסאפ המכון ${LOCAL_NUMBERS.institute}.`,
    ar: `فحص MOXO بالمعهد أيام الثلاثاء والخميس 09:00–13:00، على مرحلتين. الأسعار مثل ما هي منشورة بالموقع: مؤمَّني مكابي شيلي مع تحويلة 27.10 ₪ للمرحلتين؛ غير هيك 944 ₪ (800 ₪ + ضريبة) للمرحلتين أو 472 ₪ (400 ₪ + ضريبة) للمرحلة الأولى بس. التنسيق: واتساب المعهد ${LOCAL_NUMBERS.institute}.`,
    source: `${MK}/he/adhd.html`, published_price: true,
  },
  {
    id: 'hmo_institute', topic: 'קופות חולים במכון',
    he: 'במכון התהליך זהה לכל הקופות, והקופה קובעת רק את אופן התשלום. כפי שמפורסם באתר: מבוטחי מכבי משלמים בהעברת כרטיס בביקור; מבוטחי כללית, מאוחדת, לאומית ופרטי משלמים לפני הביקור.',
    ar: 'بالمعهد العملية نفسها لكل الصناديق، والصندوق بحدد بس طريقة الدفع. مثل ما هو منشور بالموقع: مؤمَّني مكابي بدفعوا بتمرير البطاقة بالزيارة؛ مؤمَّني كلاليت، مئوحيدت، لئوميت والخاص بدفعوا قبل الزيارة.',
    source: `${MK}/he/doctors.html, ${MK}/he/adhd.html`, published_price: true,
  },
  {
    id: 'moxo_home', topic: 'MOXO בבית',
    he: `אפשר לבצע בדיקת MOXO בבית; המחיר המפורסם באתר: 944 ₪. פרטים ותיאום: וואטסאפ המכון ${LOCAL_NUMBERS.institute}.`,
    ar: `ممكن تعملوا فحص MOXO بالبيت؛ السعر المنشور بالموقع: 944 ₪. للتفاصيل والتنسيق: واتساب المعهد ${LOCAL_NUMBERS.institute}.`,
    source: `${MK}/he/moxo-home.html`, published_price: true,
  },
  {
    id: 'private_care', topic: 'רפואה פרטית',
    he: 'ביקור בית או ייעוץ טלפוני פרטי מבקשים בטופס בעמוד "רפואה פרטית"; זה אינו שירות חירום (בחירום 101). תוספות כפי שמפורסמות באתר: 500 ₪ למרחק 10–25 ק"מ, 2,000 ₪ מעל 25 ק"מ, 500 ₪ אחרי 20:00.',
    ar: 'زيارة بيتية أو استشارة تلفونية خاصة بتطلبوها بالنموذج بصفحة "طب خاص"؛ هاي مش خدمة طوارئ (بالطوارئ 101). الإضافات مثل ما هي منشورة بالموقع: 500 ₪ لمسافة 10–25 كم، 2,000 ₪ لأكثر من 25 كم، 500 ₪ بعد الساعة 20:00.',
    source: `${MK}/he/private-care.html`, published_price: true,
  },
  {
    id: 'child_development', topic: 'התפתחות הילד',
    he: 'מעקב התפתחות הילד מלידה ועד גיל 7, דרך ערכות מכבי. נרשמים בטופס בעמוד "התפתחות הילד" באתר המכון.',
    ar: 'متابعة تطوّر الطفل من الولادة لعمر 7، عن طريق رزم مكابي. بتسجلوا بالنموذج بصفحة "تطوّر الطفل" بموقع المعهد.',
    source: `${MK}/he/child-development.html`, published_price: true,
  },
  {
    id: 'emergency', topic: 'חירום',
    he: 'הוואטסאפ אינו שירות חירום. במצב חירום רפואי: מד"א 101.',
    ar: 'الواتساب مش خدمة طوارئ. بحالة طوارئ طبية: نجمة داود الحمراء 101.',
    source: `${MK}/he/private-care.html`,
  },
];

/** Public phone numbers / emails the bot may write (anything else in a model reply is blocked). */
export const PUBLIC_CONTACTS = ['04-871-7911', '048717911', LOCAL_NUMBERS.clinic, LOCAL_NUMBERS.institute, '*3555', '101', CLINIC_EMAIL];

/** The knowledge block for the model prompt. */
export function siteKnowledgeText(lang: 'he' | 'ar') {
  return SITE_KNOWLEDGE.map((k) => `• [${k.topic}] ${lang === 'ar' ? k.ar : k.he} (מקור: ${k.source})`).join('\n');
}
