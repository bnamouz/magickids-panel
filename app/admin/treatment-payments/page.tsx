import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireStaff } from '@/lib/admin/auth';
import { adminPlans, cardAvailable } from '@/lib/therapists/payment-step';
import { paymentStepEnabled, seriesEnabled } from '@/lib/therapists/payment-step-core';
import { slugForTherapist } from '@/lib/therapists/parent-booking';
import AdminCashReceived from '@/components/therapists/AdminCashReceived';

export const dynamic = 'force-dynamic';

type Row = Awaited<ReturnType<typeof adminPlans>>[number];
const when = (s: string | null) => s ? new Intl.DateTimeFormat('he-IL-u-nu-latn', { timeZone: 'Asia/Jerusalem', weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(s)) : 'ללא מועד';
const ATTENTION: Record<NonNullable<Row['attention']>, string> = {
  review: 'תשלום בכרטיס אשראי ממתין לבדיקה בדף קישורי התשלום',
  refund: 'שולם בכרטיס אשראי, אך התור אינו פעיל. נדרשת החלטה על החזר',
  prior: 'התקבל תשלום בכרטיס אשראי למועד קודם שבוטל. נדרשת החלטה על החזר או קיזוז',
  extra: 'התקבל תשלום בכרטיס אשראי בנוסף למזומן. נדרשת החלטה על החזר',
  balance: 'היתרה טרם שולמה',
};
function state(r: Row) {
  const p = r.summary;
  if (p.status === 'awaiting') return `ממתין לבחירת ההורים עד ${when(p.deadline)}`;
  if (p.status === 'released') return 'המועד שוחרר';
  if (p.status === 'void') return 'התור בוטל';
  return r.completed_at ? 'המפגש הסתיים' : 'התור אושר';
}
function payment(r: Row) {
  const p = r.summary;
  if (!p.method) return p.status === 'awaiting' ? 'טרם נבחר' : 'לא נבחר';
  if (p.manual) return 'סוכם מול הצוות' + (p.cash_received ? ' · התקבל במזומן' : '');
  if (p.method === 'cash') return 'מזומן' + (p.cash_received ? ' · התקבל' : '');
  return `אשראי · ${p.share === 'deposit' ? 'מקדמה' : 'תשלום מלא'}` + (p.cash_received ? ' · היתרה במזומן' : '');
}

export default async function TreatmentPaymentsPage() {
  const staff = await requireStaff().catch(() => null);
  if (!staff) redirect('/admin/login');
  if (staff.role !== 'admin') return <section className="card"><h1 className="text-xl font-bold">תשלומי טיפולים</h1><p className="mt-2">הדף זמין למנהל בלבד.</p></section>;
  let rows: Row[] = [], failed = false;
  try { rows = await adminPlans(); } catch { failed = true; }
  const slugs = new Map<string, string | null>();
  for (const id of new Set(rows.flatMap(r => r.therapist_id ? [r.therapist_id] : []))) slugs.set(id, await slugForTherapist(id).catch(() => null));
  const attention = rows.filter(r => r.attention), waiting = rows.filter(r => !r.attention && r.summary.status === 'awaiting');
  const rest = rows.filter(r => !r.attention && r.summary.status !== 'awaiting');
  const table = (list: Row[], action = false) => <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-right text-sm">
    <thead><tr className="border-b text-slate-600"><th className="p-2 font-semibold">מטופל</th><th className="p-2 font-semibold">מטפלת · מועד</th><th className="p-2 font-semibold">מצב</th>
      <th className="p-2 font-semibold">אמצעי תשלום</th><th className="p-2 font-semibold">מחיר</th><th className="p-2 font-semibold">שולם באשראי</th><th className="p-2 font-semibold">יתרה</th><th className="p-2 font-semibold">פעולות</th></tr></thead>
    <tbody>{list.map(r => { const slug = r.therapist_id ? slugs.get(r.therapist_id) : null; return <tr key={r.id} className="border-b align-top">
      <td className="p-2"><strong>{r.patient}</strong><br /><span className="text-slate-600">{r.contact} · <bdi dir="ltr" className="whitespace-nowrap">{r.phone}</bdi></span></td>
      <td className="p-2">{r.therapist}<br /><span className="text-slate-600">{when(r.scheduled_at)}{r.room ? ` · ${r.room}` : ''}</span></td>
      <td className="p-2">{state(r)}{r.attention && <><br /><span className="font-semibold text-amber-800">{ATTENTION[r.attention]}</span></>}</td>
      <td className="p-2">{payment(r)}</td>
      <td className="whitespace-nowrap p-2 tabular-nums"><bdi dir="ltr">{r.summary.price} ₪</bdi></td>
      <td className="whitespace-nowrap p-2 tabular-nums"><bdi dir="ltr">{r.summary.paid} ₪</bdi></td>
      <td className="whitespace-nowrap p-2 tabular-nums"><bdi dir="ltr">{['released', 'void'].includes(r.summary.status) ? '—' : `${r.summary.balance} ₪`}</bdi></td>
      <td className="p-2"><span className="flex flex-wrap items-center gap-2">
        {slug && <Link className="text-teal-700 underline" href={`/admin/therapy/${slug}`}>יומן המטפלת</Link>}
        {r.attention && r.attention !== 'balance' && <Link className="text-teal-700 underline" href="/admin/payment-links">קישורי תשלום</Link>}
        {action && r.attention === 'balance' && <AdminCashReceived id={r.id} amount={r.summary.balance} />}
      </span></td>
    </tr>; })}</tbody></table></div>;
  return <div className="grid gap-5" dir="rtl">
    <section className="card">
      <h1 className="text-xl font-bold">תשלומי טיפולים</h1>
      <p className="mt-2 text-sm text-slate-700">אחרי שמטפלת קובעת מועד, ההורים בוחרים אמצעי תשלום בקישור אישי. התור נרשם ביומן רק לאחר הבחירה. כאן מוצגים מצב הבחירה, הסכומים ששולמו והיתרות.</p>
      <p className="mt-2 text-sm">שלב התשלום: <strong>{paymentStepEnabled() ? 'פעיל' : 'כבוי'}</strong> · חדרים ופגישות המשך: <strong>{seriesEnabled() ? 'פעיל' : 'כבוי'}</strong> · תשלום באשראי: <strong>{cardAvailable() ? 'זמין' : 'לא זמין (מזומן בלבד)'}</strong></p>
      {failed && <p role="alert" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">לא ניתן לטעון את הנתונים כעת.</p>}
    </section>
    <section className="card"><h2 className="text-lg font-bold">דורש טיפול ({attention.length})</h2>
      {attention.length ? table(attention, true) : <p className="mt-2 text-sm text-slate-600">אין מקרים שדורשים טיפול.</p>}</section>
    <section className="card"><h2 className="text-lg font-bold">ממתינים לבחירת ההורים ({waiting.length})</h2>
      {waiting.length ? table(waiting) : <p className="mt-2 text-sm text-slate-600">אין מועדים שמורים שממתינים לבחירה.</p>}
      <p className="mt-3 text-sm text-slate-600">אישור ידני של תור (כשהתשלום סוכם ישירות מול המשפחה) נעשה ביומן המטפלת.</p></section>
    <section className="card"><h2 className="text-lg font-bold">תורים שאושרו והיסטוריה ({rest.length})</h2>
      {rest.length ? table(rest) : <p className="mt-2 text-sm text-slate-600">עדיין אין רשומות.</p>}</section>
  </div>;
}
