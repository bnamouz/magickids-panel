import type { BookingLanguage } from './copy';

type CancelCopy = {
 titles: { pediatrics: string; institute: string; therapy: string };
 intro: string; confirm: string; keep: string; loading: string; retry: string;
 cancelled: string; already: string; past: string; invalid: string; temporary: string;
 home: string; date: string; contactPediatrics: string; contactInstitute: string;
 busy: string; pending: string; blocked: string;
};
export const cancelCopy: Record<BookingLanguage, CancelCopy> = {
 he: {
  titles: {pediatrics:'ביטול תור במרפאת הילדים',institute:'ביטול תור במכון Magic Kids',therapy:'ביטול טיפול במכון ילדי הקסם'},
  intro:'התור נשאר כפי שהוא עד שתלחצו על כפתור הביטול.', confirm:'כן, לבטל את התור', keep:'לשמור את התור',
  loading:'בודקים את התור…', retry:'לנסות שוב', busy:'מבטלים את התור…', date:'מועד התור:', home:'לאתר',
  cancelled:'בקשת הביטול התקבלה. התור בוטל.', already:'התור הזה כבר בוטל.',
  past:'מועד התור כבר עבר, ולכן אי אפשר לבטל אותו דרך הקישור.',
  invalid:'הקישור אינו תקין או שלא נפתח במלואו. פתחו אותו שוב מתוך ההודעה שקיבלתם, בלחיצה על הקישור עצמו.',
  pending:'התור נמצא כרגע בעדכון, ולכן אי אפשר לבטל אותו ברגע זה. נסו שוב בעוד כמה דקות.',
  temporary:'יש כרגע תקלה זמנית. נסו שוב בעוד כמה דקות, או פנו {contact} בטלפון {phone}.',
  blocked:'אי אפשר לבטל את התור הזה דרך הקישור. לעזרה פנו {contact} בטלפון {phone}.', contactPediatrics:'למרפאת הילדים',contactInstitute:'למכון',
 },
 ar: {
  titles: {pediatrics:'إلغاء موعد في عيادة الأطفال',institute:'إلغاء موعد في معهد Magic Kids',therapy:'إلغاء جلسة في معهد أطفال السحر'},
  intro:'الموعد بضل زي ما هو لحد ما تضغطوا على زر الإلغاء.', confirm:'نعم، إلغاء الموعد', keep:'الاحتفاظ بالموعد',
  loading:'جارٍ التحقق من الموعد…', retry:'المحاولة مجددًا', busy:'جارٍ إلغاء الموعد…', date:'الموعد:', home:'للموقع',
  cancelled:'وصلنا طلب الإلغاء. تم إلغاء الموعد.', already:'هاد الموعد ملغى من قبل.',
  past:'وقت الموعد مرق، فما بنقدر نلغيه من خلال الرابط.',
  invalid:'الرابط مش صحيح أو ما انفتح كامل. افتحوه مرة ثانية من الرسالة اللي وصلتكم، بالضغط على الرابط نفسه.',
  pending:'الموعد قيد التحديث هلأ، فما بنقدر نلغيه بهاي اللحظة. حاولوا مرة ثانية بعد كم دقيقة.',
  temporary:'في عطل مؤقت هلأ. حاولوا مرة ثانية بعد كم دقيقة، أو تواصلوا مع {contact} على {phone}.',
  blocked:'ما بنقدر نلغي هاد الموعد من خلال الرابط. للمساعدة تواصلوا مع {contact} على {phone}.', contactPediatrics:'عيادة الأطفال',contactInstitute:'المعهد',
 },
 en: {
  titles: {pediatrics:'Cancel a pediatrics appointment',institute:'Cancel a Magic Kids appointment',therapy:'Cancel a session at the Magic Kids Institute'},
  intro:'Your appointment stays as it is until you press the cancel button.', confirm:'Yes, cancel my appointment', keep:'Keep my appointment',
  loading:'Checking your appointment…', retry:'Try again', busy:'Cancelling…', date:'Appointment:', home:'Go to the website',
  cancelled:'Your cancellation was received. The appointment is cancelled.', already:'This appointment has already been cancelled.',
  past:'The appointment time has passed, so it cannot be cancelled with this link.',
  invalid:'This link is not valid or did not open in full. Open it again by tapping the link in the message you received.',
  pending:'This appointment is being updated right now, so it cannot be cancelled yet. Try again in a few minutes.',
  temporary:'There is a temporary problem. Try again in a few minutes, or contact {contact} at {phone}.',
  blocked:'This appointment cannot be cancelled with this link. For help, contact {contact} at {phone}.', contactPediatrics:'the pediatric clinic',contactInstitute:'the institute',
 },
};

export const trackingCancelCopy = {
 label:'ביטול התור', prompt:'לבטל את התור ב{date} בשעה {time}? השעה תשוחרר ביומן של {first}.',
 keep:'לא, להשאיר את התור', confirm:'כן, לבטל את התור',
 busy:'מבטלים את התור…', statusCancelled:'התור בוטל', cancelled:'התור בוטל לבקשתכם. לתיאום מועד חדש אפשר לשלוח בקשה חדשה או לפנות למכון בטלפון 054-402-0043.',
 pending:'הבקשה בטיפול כעת. המתינו עד 3 דקות ורעננו לפני ניסיון נוסף.',
 error:'לא ניתן לבטל כרגע. נסו שוב בעוד כמה דקות או פנו למכון בטלפון 054-402-0043.',
 confirmedBooking:'התור אושר ונרשם ביומן של {first}. אם לא תוכלו להגיע, אפשר לבטל כאן. לשינוי מועד פנו למכון בטלפון 054-402-0043.',
 confirmedRequest:'המועד נקבע ונרשם ביומן של {first}. אם לא תוכלו להגיע, אפשר לבטל כאן. לשינוי מועד פנו למכון בטלפון 054-402-0043.',
 confirmedBookingShort:'התור אושר ונרשם ביומן של {first}.',
 confirmedRequestShort:'המועד נקבע ונרשם ביומן של {first}.',
 changeContact:'לשינוי מועד או לשאלות פנו למכון בטלפון 054-402-0043.',
 already:cancelCopy.he.already,
 newRequest:'בקשה חדשה', past:'מועד התור כבר עבר, ולכן אי אפשר לבטל אותו כאן.',
 invalid: cancelCopy.he.invalid,
};

export const staffCancelLabels = {
 cancelledByParent:'בוטל על ידי ההורה',
 cancelledByParentHistory:'בוטל על ידי ההורה דרך הקישור האישי',
};
