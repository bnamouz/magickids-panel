import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentStaff } from '@/lib/admin/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { FUND_HE } from '@/lib/booking/payments';
import PrescriptionReview from '@/components/admin/PrescriptionReview';

export const dynamic = 'force-dynamic';
const STATUS: Record<string, string> = { pending: 'ממתין להחלטת הרופא', issued: 'המרשם הופק', rejected: 'נדחה',
  awaiting_card: 'ממתין לאימות תשלום', card_expired: 'חלון התשלום פג', card_review: 'תשלום לבדיקה', card_closed: 'בדיקת התשלום נסגרה' };
const PAYMENT_REVIEW: Record<string, string> = { mismatch: 'התשלום לא תאם את הצפוי', duplicate: 'נמצא חיוב נוסף',
  late: 'התשלום אומת לאחר סגירת החלון', binding: 'לא ניתן לשייך את התשלום לבקשה' };
const RECOGNITION: Record<string, { label: string; tone: string }> = {
  diagnosed: { label: 'מוכר למערכת: אבחון במכון מתועד בתיק', tone: 'bg-emerald-50 text-emerald-900' },
  file_only: { label: 'קיים תיק במכון, אך לא מתועד בו אבחון. צורף סיכום', tone: 'bg-amber-50 text-amber-900' },
  unknown: { label: 'לא מוכר למערכת. צורף סיכום אבחון קודם', tone: 'bg-amber-50 text-amber-900' },
};
const LANG: Record<string, string> = { he: 'עברית', ar: 'ערבית', en: 'אנגלית' };

export default async function Page() {
  const staff = await getCurrentStaff();
  if (!staff) redirect('/admin/login');
  if (staff.role !== 'admin') return <section className="card"><h1 className="text-2xl font-bold text-teal-800">חידוש מרשמים</h1><p className="mt-2">הדף זמין למנהל בלבד.</p></section>;
  const db = getSupabaseAdmin();
  const r = await db.from('prescription_renewal_requests')
    .select('id,months,amount_ils,payment_method,patient_name,patient_id,birth_date,contact_name,phone,fund,medication,note,language,summary_paths,recognition,matched_session_id,status,review_note,created_at,reviewed_at')
    .neq('status', 'uploading').order('created_at', { ascending: false }).limit(300);
  const rows = r.data ?? [];
  const cardIds = rows.filter(x => x.payment_method === 'card').map(x => x.id);
  const ledger = cardIds.length ? await db.from('payment_links')
    .select('prescription_id,upay_payment_id,paid_at,review_reason,extra_cashiers')
    .in('prescription_id', cardIds) : null;
  const payments = (ledger?.data ?? []).flatMap(l => l.upay_payment_id ? [l.upay_payment_id] : []);
  const receipts = payments.length ? await db.from('upay_payments').select('id,reference,upay_cashierid,status')
    .eq('purpose', 'prescription_renewal').in('id', payments) : null;
  const ledgerByRequest = new Map((ledger?.data ?? []).map(l => [l.prescription_id, l]));
  const receiptById = new Map((receipts?.data ?? []).map(p => [p.id, p]));
  const priority = (row: typeof rows[number]) => row.status !== 'card_closed' && (row.status === 'card_review' || ledgerByRequest.get(row.id)?.review_reason) ? 2 : row.status === 'pending' ? 1 : 0;
  rows.sort((a, b) => priority(b) - priority(a));
  const waiting = rows.filter(x => x.status === 'pending').length;
  const fmt = (d: string | null) => d ? new Date(d).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' }) : '';
  const day = (d: string) => d.split('-').reverse().join('.');
  return <div className="space-y-5">
    <h1 className="text-3xl font-bold text-teal-800">חידוש מרשמים</h1>
    <p className="text-slate-700">משפחות של מטופלים שכבר אובחנו מגישות בקשה לחידוש מרשם בטופס <a className="underline" href="/prescription?lang=he" target="_blank" rel="noopener noreferrer">app.magickidsinstitute.com/prescription</a> ומשלמות 354 ₪ לחודש או 590 ₪ לשלושה חודשים (300 ₪ ו־500 ₪ בתוספת מע״מ). שאלו על אסמכתה בהעברה בנקאית או בביט; תשלומי כרטיס מאומתים מול UPAY. מטופל שאין לו אבחון מתועד במערכת חייב לצרף סיכום אבחון קודם. אחרי שבדקתם שהתשלום התקבל והפקתם את המרשם, לחצו &quot;המרשם הופק&quot;. המשפחה תקבל הודעת וואטסאפ ממספר המכון.</p>
    {r.error && <p role="alert" className="card text-red-700">לא ניתן לטעון את הבקשות כרגע.</p>}
    {!r.error && <p className="font-semibold">{waiting ? `${waiting} בקשות ממתינות להחלטה` : 'אין בקשות ממתינות.'}</p>}
    {(ledger?.error || receipts?.error) && <p role="alert" className="card text-red-700">לא ניתן לטעון פרטי תשלומי כרטיס כרגע.</p>}
    <div className="space-y-3">{rows.map(x => { const known = RECOGNITION[x.recognition],
      card = x.payment_method === 'card', entry = ledgerByRequest.get(x.id),
      payment = entry?.upay_payment_id ? receiptById.get(entry.upay_payment_id) : null;
      return <article key={x.id} className={`card space-y-2 ${x.status === 'pending' || entry?.review_reason ? 'border-amber-400' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">{x.patient_name} · מרשם ל{x.months === 1 ? 'חודש אחד' : 'שלושה חודשים'}</h2>
        <span className={`rounded-full px-3 py-1 text-sm font-bold ${x.status === 'pending' || x.status === 'card_review' ? 'bg-amber-100 text-amber-900' : x.status === 'rejected' ? 'bg-red-50 text-red-800' : x.status === 'issued' ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-100 text-slate-800'}`}>{STATUS[x.status] ?? x.status}</span>
      </div>
      <p className={`inline-block rounded-md px-3 py-1 text-sm font-semibold ${known?.tone ?? ''}`}>{known?.label ?? x.recognition}{x.matched_session_id && <> · <Link className="underline" href={`/admin/sessions/${x.matched_session_id}`}>פתיחת התיק</Link></>}</p>
      <p className="text-sm">תרופה ומינון: <b>{x.medication}</b></p>
      {x.note && <p className="whitespace-pre-wrap text-sm">הערת המשפחה: {x.note}</p>}
      <p className="text-sm">ת״ז: <span dir="ltr">{x.patient_id}</span> · תאריך לידה: <span dir="ltr">{day(x.birth_date)}</span> · קופה: <b>{FUND_HE[x.fund as keyof typeof FUND_HE] ?? x.fund}</b></p>
      <p className="text-sm">איש קשר: {x.contact_name} · טלפון: <span dir="ltr">{x.phone}</span> · שפת ההודעה: {LANG[x.language] ?? x.language}</p>
      <p className="text-sm">סכום כולל מע״מ: <b>{x.amount_ils} ₪</b> · אמצעי: <b>{card ? 'כרטיס אשראי (UPAY)' : x.payment_method === 'bit' ? 'ביט' : 'העברה בנקאית'}</b> · התקבל: {fmt(x.created_at)}{x.reviewed_at ? ` · הוחלט: ${fmt(x.reviewed_at)}` : ''}</p>
      {card && payment && <p className="text-sm">אסמכתת UPAY: <b dir="ltr">{payment.reference}</b>
        {payment.upay_cashierid && <> · מזהה עסקה: <b dir="ltr">{payment.upay_cashierid}</b></>}
        {entry?.paid_at && <> · אומת: {fmt(entry.paid_at)}</>}
        {payment.status === 'failed' && <> · התשלום לא הושלם</>}
      </p>}
      {entry?.review_reason && <p className="rounded-md bg-amber-50 p-2 text-sm text-amber-950">{x.status === 'card_closed' ? 'סיבת הבדיקה' : 'לבדיקת הצוות'}: {PAYMENT_REVIEW[entry.review_reason] ?? 'תשלום דורש בדיקה'}.
        {!!entry.extra_cashiers?.length && <> {payment?.upay_cashierid ? 'מזהי עסקאות נוספות' : 'מזהי עסקאות שנמצאו'}: <b dir="ltr">{entry.extra_cashiers.join(', ')}</b></>}
      </p>}
      {x.review_note && <p className="text-sm text-slate-600">הערה שנשלחה למשפחה: {x.review_note}</p>}
      <PrescriptionReview id={x.id} status={x.status} summaries={(x.summary_paths ?? []).length} hasProof={!card} />
    </article>; })}</div>
  </div>;
}
