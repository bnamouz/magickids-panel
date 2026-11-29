'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';

const UPAY_ACTION = 'https://app.upay.co.il/API6/clientsecure/redirectpage.php';
type Payment = {
  reference: string; status: 'created' | 'paid' | 'failed' | 'mismatch'; expected_amount: number; currency: string;
  upay_cashierid: string | null; upay_transfer_status: string | null;
  return_received: boolean; return_count: number; return_param_names: string[];
  ipn_received: boolean; ipn_count: number; ipn_method: string | null; ipn_param_names: string[];
  verify_attempts: number; last_verify_at: string | null; last_decision: { status?: string; reason?: string | null } | null; last_lookup_error: string | null; observed_currency: string;
  paid_at: string | null; created_at: string;
};
const STATUS: Record<Payment['status'], string> = { created: 'ממתין לאימות', paid: 'שולם ואומת מול UPAY', failed: 'העסקה נכשלה או בוטלה', mismatch: 'אי-התאמה – נדרשת בדיקה ידנית' };
const OUTCOME: Record<string, string> = {
  paid: 'התשלום אומת.', already_final: 'הסטטוס כבר סופי.', pending: 'UPAY עדיין לא מחזירה עסקה מוצלחת עבור האסמכתא.', failed: 'העסקה נכשלה או בוטלה.',
  mismatch: 'נמצאה אי-התאמה (סכום, מטבע או עסקה כפולה).', throttled: 'בדיקה נעשתה לפני פחות מ-10 שניות – נסו שוב בעוד רגע.',
  attempts_exhausted: 'הגענו למספר הבדיקות המרבי לאסמכתא זו.', lookup_error: 'הבדיקה מול UPAY נכשלה (רשת, זמן או תשובה לא תקינה).', not_configured: 'UPAY אינה מוגדרת בשרת.',
};
const ERR: Record<string, string> = {
  not_configured: 'UPAY אינה מוגדרת בשרת (UPAY_ENABLED / UPAY_MERCHANT_EMAIL / UPAY_API_KEY).', forbidden: 'אין הרשאה.', invalid_base_url: 'כתובת האתר לחזרה מ-UPAY אינה https.',
  not_found: 'האסמכתא לא נמצאה.', invalid_reference: 'אסמכתא לא תקינה.', db: 'מסד הנתונים אינו זמין (ייתכן שהטבלה upay_payments טרם נוצרה).', unavailable: 'השירות אינו זמין כרגע.',
};
const fmt = (d: string | null) => (d ? new Date(d).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' }) : '—');

function Details({ p }: { p: Payment }) {
  const rows: [string, ReactNode][] = [
    ['אסמכתא', <bdi key="r" dir="ltr">{p.reference}</bdi>], ['סטטוס', STATUS[p.status]], ['סכום', `${p.expected_amount} ₪`],
    ['מזהה עסקה ב-UPAY (cashierid)', p.upay_cashierid ? <bdi key="c" dir="ltr">{p.upay_cashierid}</bdi> : '—'], ['סטטוס העברה ב-UPAY', p.upay_transfer_status ?? '—'],
    ['מטבע שהחזיר UPAY', p.observed_currency === 'not_seen' ? 'טרם נמצאה עסקה' : <bdi key="cur" dir="ltr">{p.observed_currency === 'null' ? 'null (ריק)' : p.observed_currency}</bdi>],
    ['חזרת דפדפן (return)', p.return_received ? `התקבלה (${p.return_count})` : 'לא התקבלה'],
    ['הודעת שרת (IPN)', p.ipn_received ? `התקבלה (${p.ipn_count}, ${p.ipn_method ?? ''})` : 'לא התקבלה'],
    ['שמות פרמטרים ב-return', p.return_param_names.length ? <bdi key="rp" dir="ltr">{p.return_param_names.join(', ')}</bdi> : '—'],
    ['שמות פרמטרים ב-IPN', p.ipn_param_names.length ? <bdi key="ip" dir="ltr">{p.ipn_param_names.join(', ')}</bdi> : '—'],
    ['בדיקות מול UPAY', `${p.verify_attempts} · אחרונה ${fmt(p.last_verify_at)}`],
    ['החלטה אחרונה', p.last_decision ? <bdi key="d" dir="ltr">{`${p.last_decision.status ?? ''}${p.last_decision.reason ? ` / ${p.last_decision.reason}` : ''}`}</bdi> : p.last_lookup_error ? <bdi key="e" dir="ltr">{`error / ${p.last_lookup_error}`}</bdi> : '—'],
    ['נוצרה', fmt(p.created_at)], ['שולמה', fmt(p.paid_at)],
  ];
  return <dl className="grid gap-x-4 gap-y-2 rounded-xl bg-slate-50 p-4 text-sm sm:grid-cols-[max-content_1fr]">
    {rows.map(([k, v]) => <div key={k} className="contents"><dt className="font-bold">{k}</dt><dd className="[overflow-wrap:anywhere]">{v}</dd></div>)}
  </dl>;
}

export default function UpayTest() {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [current, setCurrent] = useState<Payment | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const ref = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('ref');

  const refresh = useCallback(async () => {
    try {
      const list = await fetch('/api/admin/upay/test', { cache: 'no-store' }).then((r) => r.json());
      setConfigured(list.configured === true); setPayments(Array.isArray(list.payments) ? list.payments : []);
      if (list.error) setMsg(ERR[list.error] ?? ERR.unavailable);
      if (ref) {
        const one = await fetch(`/api/admin/upay/test?ref=${encodeURIComponent(ref)}`, { cache: 'no-store' }).then((r) => r.json());
        setCurrent(one.payment ?? null); if (one.error) setMsg(ERR[one.error] ?? ERR.unavailable);
      }
    } catch { setMsg(ERR.unavailable); }
  }, [ref]);
  useEffect(() => { void refresh(); }, [refresh]);

  async function start() {
    if (busy || !reviewed || !configured) return;
    setBusy(true); setMsg('יוצר עסקה ומעביר לעמוד התשלום של UPAY…');
    try {
      const res = await fetch('/api/admin/upay/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'create', confirm: true }) });
      const d = await res.json();
      if (!res.ok || d.action !== UPAY_ACTION || !d.fields) { setMsg(ERR[d.error] ?? ERR.unavailable); setBusy(false); return; }
      const form = document.createElement('form');
      form.method = 'POST'; form.action = UPAY_ACTION; form.style.display = 'none';
      for (const [name, value] of Object.entries(d.fields as Record<string, string>)) {
        const input = document.createElement('input'); input.type = 'hidden'; input.name = name; input.value = value; form.appendChild(input);
      }
      document.body.appendChild(form); form.submit();
    } catch { setMsg(ERR.unavailable); setBusy(false); }
  }

  async function verify(reference: string) {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/upay/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'verify', reference }) });
      const d = await res.json();
      if (d.payment) setCurrent(d.payment);
      setMsg(d.outcome ? OUTCOME[d.outcome] ?? d.outcome : ERR[d.error] ?? ERR.unavailable);
      await refresh();
    } catch { setMsg(ERR.unavailable); } finally { setBusy(false); }
  }

  return <section dir="rtl" className="mx-auto max-w-3xl space-y-5 rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 sm:p-7">
    <div>
      <p className="mb-2 text-sm font-bold text-teal-800">בדיקה מוגבלת למנהל המכון</p>
      <h1 className="text-xl font-bold">בדיקת סליקה – UPAY</h1>
      <p className="mt-3 text-sm leading-7 text-slate-600">עסקת ניסיון אחת של 1 ₪ בכרטיס אשראי או ב-Bit בעמוד התשלום של UPAY. לא נוצרת חשבונית או קבלה, ואין לעסקה השפעה על תורים, מטופלים או הודעות. התשלום נחשב מאומת רק לאחר בדיקה ישירה מול UPAY בשרת.</p>
    </div>
    <p className={`rounded-xl border p-3 text-sm ${configured ? 'border-teal-200 bg-teal-50 text-teal-950' : 'border-amber-200 bg-amber-50 text-amber-950'}`}>
      {configured === null ? 'בודק הגדרות…' : configured ? 'UPAY מוגדרת בשרת.' : ERR.not_configured}
    </p>
    {current && <div className="space-y-3">
      <h2 className="text-base font-bold">תוצאת העסקה</h2>
      <Details p={current} />
      {(current.status === 'created' || current.status === 'failed') && <button type="button" disabled={busy} onClick={() => verify(current.reference)}
        className="rounded-lg border border-slate-300 px-5 py-3 text-sm font-bold hover:bg-slate-50 disabled:opacity-50">בדיקה חוזרת מול UPAY</button>}
    </div>}
    {msg && <p role="status" aria-live="polite" className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">{msg}</p>}
    <label className="flex items-start gap-3 text-sm leading-6">
      <input type="checkbox" checked={reviewed} disabled={busy || !configured} onChange={(e) => setReviewed(e.target.checked)} className="mt-1 h-5 w-5 shrink-0 accent-teal-700" />
      <span>אני מבין שזו עסקה אמיתית של 1 ₪, ואני מאשר לפתוח עסקת ניסיון אחת.</span>
    </label>
    <button type="button" disabled={busy || !reviewed || !configured} onClick={start}
      className="rounded-lg bg-teal-700 px-5 py-3 text-sm font-bold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50">עסקת ניסיון של 1 ₪</button>
    {payments.length > 0 && <div className="space-y-2">
      <h2 className="text-base font-bold">עסקאות ניסיון אחרונות</h2>
      <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 text-sm">
        {payments.map((p) => <li key={p.reference} className="flex flex-wrap items-center justify-between gap-2 p-3">
          <a className="font-bold text-teal-800 underline" href={`/admin/upay-test?ref=${encodeURIComponent(p.reference)}`}><bdi dir="ltr">{p.reference}</bdi></a>
          <span>{STATUS[p.status]}</span><span className="text-slate-600">{fmt(p.created_at)}</span>
        </li>)}
      </ul>
    </div>}
  </section>;
}
