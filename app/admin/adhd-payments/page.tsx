import { redirect } from 'next/navigation';
import { getCurrentStaff } from '@/lib/admin/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { FUND_HE } from '@/lib/booking/payments';
import PaymentReview from '@/components/admin/PaymentReview';
import { cardAdminLabels as labels } from '@/lib/booking/payment-copy';
import { ADMIN_HIDDEN_STATUSES, loadCardDetails, loadRecentCardAttempts } from '@/lib/payments/adhd-card';

export const dynamic = 'force-dynamic';
const STATUS: Record<string, string> = { pending: 'ממתין לאימות', approved: 'אושר — נשלח קישור לקביעת תור', booked: 'אושר ונקבע תור', rejected: 'נדחה', card_review: 'תשלום בכרטיס: נדרשת בדיקה' };
/** A request made before the stage choice existed has no stages and paid for both. */
const moxoLabel = (moxo: boolean, stages: string | null) => !moxo ? '' : stages === 'first' ? ' + MOXO (שלב ראשון בלבד)' : stages === 'both' ? ' + MOXO (שני השלבים)' : ' + MOXO';

export default async function Page() {
  const staff = await getCurrentStaff();
  if (!staff) redirect('/admin/login');
  if (!['admin', 'assistant'].includes(staff.role)) return <section className="card"><h1 className="text-2xl font-bold text-teal-800">אימות תשלומים לקשב</h1><p className="mt-2">הדף זמין למנהל ולמזכירות בלבד.</p></section>;
  const cols = 'id,visit_type,fund,moxo,moxo_stages,amount_ils,payment_method,child_name,child_id,parent_name,phone,status,review_note,created_at,reviewed_at,booked_at,booking_token_expires_at';
  const base = () => getSupabaseAdmin().from('adhd_payment_requests').select(cols).not('status', 'in', `(${ADMIN_HIDDEN_STATUSES.join(',')})`);
  // Rows waiting for staff are fetched on their own, so an old one (e.g. a late card payment) is never pushed out by newer rows.
  const [w, rest] = await Promise.all([
    base().in('status', ['pending', 'card_review']).order('created_at', { ascending: true }).limit(300),
    base().not('status', 'in', '(pending,card_review)').order('created_at', { ascending: false }).limit(300),
  ]);
  const r = { error: w.error || rest.error };
  const waiting = (status: string) => status === 'pending' || status === 'card_review';
  const rows = [...(w.data ?? []), ...(rest.data ?? [])];
  const ids = rows.filter((row) => row.payment_method === 'card').map((row) => row.id);
  const [cardDetails, attempts] = await Promise.all([loadCardDetails(ids), loadRecentCardAttempts()]);
  const fmt = (d: string | null) => d ? new Date(d).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' }) : '';
  const now = Date.now();
  return <div className="space-y-5">
    <h1 className="text-3xl font-bold text-teal-800">אימות תשלומים — אבחון ומעקב קשב</h1>
    <p className="text-slate-700">מטופלי כללית, מאוחדת, לאומית ופרטי משלמים מראש. תשלומי כרטיס שאומתו ב־UPAY מאושרים אוטומטית. בהעברה או בביט, אחרי שבדקתם שהכסף התקבל בחשבון <bdi dir="ltr">731-465946</bdi> או בביט <bdi dir="ltr">050-995-5137</bdi>, לחצו "אישור תשלום". לאחר אישור, הקישור האישי לקביעת תור נשלח להורה בוואטסאפ. מטופלי מכבי קובעים תור ישירות ומשלמים בהעברת כרטיס בביקור.</p>
    {r.error && <p className="card text-red-700">לא ניתן לטעון את הבקשות כרגע.</p>}
    {!rows.length && !r.error && <p className="card">אין עדיין בקשות תשלום.</p>}
    <div className="space-y-3">{rows.map(x => {
      const card = x.payment_method === 'card';
      const detail = card ? cardDetails[x.id] : undefined;
      const linkExpired = x.status === 'approved' && !!x.booking_token_expires_at && Date.parse(x.booking_token_expires_at) <= now;
      const status = linkExpired ? labels.adminLinkExpired : card && x.status === 'approved'
        ? detail?.autoApproved ? labels.adminAutoPaid : 'תשלום הכרטיס אושר'
        : STATUS[x.status] ?? x.status;
      return <div key={x.id} className={`card space-y-2 ${waiting(x.status) ? 'border-amber-400' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">{x.child_name || (card ? '(נמחק)' : '')} · {x.visit_type === 'assessment' ? 'אבחון קשב וריכוז' : 'מעקב קשב וריכוז'}{moxoLabel(x.moxo, x.moxo_stages)}</h2>
        <span className={`rounded-full px-3 py-1 text-sm font-bold ${waiting(x.status) || linkExpired ? 'bg-amber-100 text-amber-900' : x.status === 'rejected' ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-800'}`}>{status}</span>
      </div>
      <p className="text-sm tabular-nums">קופה: <b>{FUND_HE[x.fund as keyof typeof FUND_HE]}</b> · סכום: <b>{x.amount_ils ? `${x.amount_ils.toLocaleString('en-US')} ₪` : 'מעקב — לפי המזכירות'}</b> · אמצעי: <b>{card ? labels.adminCard : x.payment_method === 'bit' ? 'ביט' : 'העברה בנקאית'}</b></p>
      {(!card || x.child_id || x.parent_name || x.phone) && <p className="text-sm">ת״ז: <span dir="ltr">{x.child_id}</span> · הורה: {x.parent_name} · טלפון: <span dir="ltr">{x.phone}</span> · התקבל: {fmt(x.created_at)}{x.reviewed_at ? ` · נבדק: ${fmt(x.reviewed_at)}` : ''}{x.booked_at ? ` · תור נקבע: ${fmt(x.booked_at)}` : ''}</p>}
      {x.review_note && <p className="text-sm text-slate-600">הערה: {x.review_note}</p>}
      {detail && <dl className="flex flex-wrap gap-x-5 gap-y-2 rounded-lg bg-slate-50 p-3 text-sm tabular-nums">
        {detail.paidAt && <div><dt className="text-slate-600">מועד תשלום</dt><dd className="font-bold">{fmt(detail.paidAt)}</dd></div>}
        {detail.redacted && <div><dt className="text-slate-600">{labels.adminUpayReference}</dt><dd className="font-bold"><bdi dir="ltr">{detail.reference}</bdi></dd></div>}
        {detail.cashierId && <div><dt className="text-slate-600">{labels.adminUpayTx}</dt><dd className="font-bold"><bdi dir="ltr">{detail.cashierId}</bdi></dd></div>}
        {detail.last4 && <div><dt className="text-slate-600">{labels.adminLast4} (לפי UPAY)</dt><dd className="font-bold"><bdi dir="ltr">{detail.last4}</bdi></dd></div>}
        {x.status === 'approved' && <div><dt className="text-slate-600">קישור בוואטסאפ</dt><dd className="font-bold">{detail.whatsapp === 'accepted' ? 'נשלח' : 'השליחה לא אומתה'}</dd></div>}
      </dl>}
      {detail?.redacted && <p role="note" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-bold text-amber-900">{labels.adminCardOrphanNote}</p>}
      {linkExpired && <p className="text-sm text-amber-900">{labels.adminLinkExpiredHelp}</p>}
      <PaymentReview id={x.id} status={x.status} card={card} recheck={card && (x.status === 'card_review' || detail?.whatsapp !== 'accepted')} noLink={!!detail?.redacted} />
    </div>})}</div>
    {attempts.length > 0 && <details className="card space-y-3">
      <summary className="cursor-pointer font-bold text-teal-900">ניסיונות תשלום בכרטיס שלא הושלמו ({attempts.length})</summary>
      <p className="text-sm text-slate-600">ניסיונות משבעת הימים האחרונים. תשלום שיאומת יופיע ברשימה הראשית.</p>
      {attempts.map(x => <div key={x.id} className="space-y-2 rounded-xl border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-bold">{x.childName || '(נמחק)'} · {x.visitType === 'assessment' ? 'אבחון קשב וריכוז' : 'מעקב קשב וריכוז'}{moxoLabel(x.moxo, x.moxoStages)}</h2>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-sm text-slate-700">{x.status === 'awaiting_card' ? labels.adminAwaitingCard : labels.adminUnpaid}</span>
        </div>
        <p className="text-sm tabular-nums">{fmt(x.createdAt)} · {x.amount != null ? `${x.amount.toLocaleString('en-US')} ₪ · ` : ''}<bdi dir="ltr">{x.card.reference}</bdi></p>
        <PaymentReview id={x.id} status={x.status} card recheck recheckOnly />
      </div>)}
    </details>}
  </div>;
}
