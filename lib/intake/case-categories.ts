import { CLOSED_INTAKE_STATUSES, intakeProgress, type IntakeAppointment, type QuestionnaireProgress } from './progress';

/** Categories of the patient-file list (/admin/sessions), in the order of the process. */
export const CASE_CATEGORIES = [
  { id: 'parent', label: 'ממתין לשאלון הורים', hint: 'ההורים עוד לא שלחו את השאלון במלואו.' },
  { id: 'teacher', label: 'ממתין לשאלון מורה', hint: 'שאלון ההורים התקבל; שאלון המורה עוד לא נשלח במלואו.' },
  { id: 'self', label: 'ממתין לשאלון הערכה עצמית', hint: 'מסלול מבוגרים: הנבדק/ת עוד לא שלח/ה את השאלון.' },
  { id: 'ready', label: 'מוכן לזימון', hint: 'כל השאלונים התקבלו ועוד לא נקבעה פגישה.' },
  { id: 'scheduled', label: 'פגישה נקבעה', hint: 'יש פגישה עתידית ביומן.' },
  { id: 'after_visit', label: 'אחרי הפגישה, ממתין לדוח', hint: 'מועד הפגישה עבר ועוד לא הופק דוח.' },
  { id: 'closed', label: 'התהליך הסתיים', hint: 'הופק דוח או שהתיק נסגר.' },
  { id: 'cancelled', label: 'בוטל', hint: 'התיק בוטל.' },
] as const;
export type CaseCategory = typeof CASE_CATEGORIES[number]['id'];
export const isCaseCategory = (value?: string | null): value is CaseCategory => CASE_CATEGORIES.some(c => c.id === value);
/** Old ?status= links of this page, mapped to the category that now holds those files. */
export const LEGACY_STATUS_CATEGORY: Record<string, CaseCategory> = {
  created: 'parent', parent_form_started: 'parent', parent_form_done: 'teacher', teacher_link_sent: 'teacher', teacher_form_started: 'teacher',
  profile_ready: 'ready', scheduled: 'scheduled', booked: 'scheduled', reported: 'closed', closed: 'closed', completed: 'closed', cancelled: 'cancelled',
};

const day = (iso: string) => new Date(iso).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', year: 'numeric' });
const dayTime = (iso: string) => `${day(iso)} בשעה ${new Date(iso).toLocaleTimeString('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' })}`;
const ACTIVE_VISIT = ['scheduled', 'confirmed', 'attended', 'completed'];

/**
 * Category and one line of detail for a file. Built on intakeProgress, so "waiting" and "ready" mean exactly
 * what they mean on the intake page; this list only adds the split of a booked file into before and after the visit.
 */
export function caseCategory(input: { status: string; track?: string | null; teacherLinkSentAt?: string | null; questionnaires: QuestionnaireProgress[]; appointments: IntakeAppointment[] }, now = Date.now()) {
  const progress = intakeProgress(input.questionnaires, input.appointments, input.status, input.track);
  const started = (type: string) => input.questionnaires.some(q => q.type === type);
  const visits = input.appointments.filter(a => ACTIVE_VISIT.includes(a.status) && a.scheduled_at && Number.isFinite(Date.parse(a.scheduled_at)))
    .map(a => a.scheduled_at!).sort((a, b) => Date.parse(a) - Date.parse(b));
  const next = visits.find(at => Date.parse(at) > now), last = [...visits].reverse().find(at => Date.parse(at) <= now);
  let category: CaseCategory, detail: string;
  if (input.status === 'cancelled') { category = 'cancelled'; detail = 'התיק בוטל'; }
  else if (CLOSED_INTAKE_STATUSES.includes(input.status)) { category = 'closed'; detail = input.status === 'reported' ? 'הופק דוח' : 'התיק נסגר'; }
  else if (progress.stage === 'scheduled') {
    // A booked visit without a readable date counts as still ahead, as it does when booking.
    const ahead = !!next || input.appointments.some(a => ['scheduled', 'confirmed'].includes(a.status) && !(a.scheduled_at && Number.isFinite(Date.parse(a.scheduled_at))));
    category = ahead ? 'scheduled' : 'after_visit';
    detail = next ? `פגישה ב־${dayTime(next)}` : ahead ? 'נקבעה פגישה' : last ? `הפגישה הייתה ב־${day(last)}` : 'הפגישה התקיימה';
  }
  else if (progress.stage === 'ready') { category = 'ready'; detail = progress.readyAt ? `השאלונים הושלמו ב־${day(progress.readyAt)}` : 'השאלונים הושלמו'; }
  else if (progress.stage === 'self') { category = 'self'; detail = started('asrs_adult') ? 'התחיל/ה למלא' : 'טרם התחיל/ה למלא'; }
  else if (progress.stage === 'teacher') {
    category = 'teacher';
    detail = started('vanderbilt_teacher') ? 'המורה התחיל/ה למלא'
      : input.teacherLinkSentAt ? `תזכורת למורה נשלחה ב־${day(input.teacherLinkSentAt)}`
      : input.status === 'teacher_link_sent' ? 'ההורה יצר קישור למורה' : 'ההורה עוד לא יצר קישור למורה';
  }
  else { category = 'parent'; detail = started('vanderbilt_parent') ? 'ההורה התחיל למלא' : 'ההורה טרם התחיל למלא'; }
  return { category, detail, adult: progress.adult };
}
