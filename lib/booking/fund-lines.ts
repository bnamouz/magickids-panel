import { FUND_HE, type Fund, type MoxoStages } from './payments';
import type { Clinic, VisitType } from './schedule';

/** Staff-facing lines in the calendar event of an ADHD booking: fund, MOXO request and how the visit is paid. */
export function fundLines(clinic: Clinic, body: { fund?: string; maccabiSheli?: boolean; moxo?: boolean; moxoStages?: MoxoStages | null }, visitType: VisitType) {
  if (clinic !== 'adhd' || !body.fund) return '';
  const f = body.fund as Fund;
  const lines = [`קופה: ${FUND_HE[f]}${f === 'maccabi' ? (body.maccabiSheli ? ' (מכבי שלי)' : ' (ללא מכבי שלי)') : ''}`];
  // Two stages (without medication, then with medication): both for 944 ₪, or the first one alone for 472 ₪.
  const stages = body.moxoStages === 'first' ? 'שלב ראשון בלבד' : body.moxoStages === 'both' ? 'שני השלבים' : '';
  const unpaid = stages ? ` — ללא מכבי שלי: ${stages}, בתשלום ${body.moxoStages === 'first' ? 472 : 944} ₪` : ' — ללא מכבי שלי: בתשלום, 944 ₪ לשני השלבים או 472 ₪ לשלב הראשון בלבד (השלבים לא נבחרו)';
  const moxoNote = !body.moxo ? '' : f === 'maccabi' ? (body.maccabiSheli ? '' : unpaid) : stages ? ` — ${stages}` : '';
  if (visitType === 'assessment') lines.push(`מבדק MOXO: ${body.moxo ? 'מבוקש' : 'לא מבוקש'}${moxoNote}`);
  // A MOXO test through Maccabi depends on a valid referral: the family is asked to send it, staff check eligibility.
  if (visitType === 'assessment' && f === 'maccabi' && body.moxo) lines.push('הפניה ל־MOXO: המשפחה התבקשה לשלוח הפניה מהרופא המפנה. לוודא שההפניה בתוקף ולבדוק זכאות במכבי שלי');
  lines.push(f === 'maccabi' ? 'תשלום: העברת כרטיס מכבי בביקור' : 'תשלום: שולם מראש — אסמכתה אושרה בפאנל');
  return lines.join('\n') + '\n';
}
