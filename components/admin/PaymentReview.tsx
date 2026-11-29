'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { cardAdminLabels } from '@/lib/booking/payment-copy';

const WA: Record<string, string> = { accepted: 'נשלחה הודעת וואטסאפ להורה.', failed: 'הודעת הוואטסאפ לא נשלחה — העבירו את הקישור ידנית.', unknown: 'לא ודאי שהוואטסאפ נשלח — בדקו או העבירו ידנית.', not_configured: 'וואטסאפ המכון לא מחובר — העבירו את הקישור ידנית.' };
const RECHECK: Record<string, string> = {
  paid: 'התשלום אומת מול UPAY.',
  approved: cardAdminLabels.adminRecheckPaid,
  already_final: 'הבדיקה הסתיימה. ראו את הסטטוס המעודכן.',
  pending: cardAdminLabels.adminRecheckStill,
  failed: 'התשלום לא הושלם.',
  mismatch: 'נדרשת בדיקה ידנית במערכת UPAY.',
  throttled: 'בוצעה בדיקה לאחרונה. נסו שוב מאוחר יותר.',
  lookup_error: cardAdminLabels.adminRecheckFailed,
  not_configured: 'חיבור הבדיקה ל־UPAY אינו זמין.',
};

export default function PaymentReview({ id, status, card = false, recheck = false, recheckOnly = false, noLink = false }: { id: string; status: string; card?: boolean; recheck?: boolean; recheckOnly?: boolean; noLink?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState(''), [link, setLink] = useState('');
  const [checking, setChecking] = useState(false);
  const acting = useRef(false);
  const canReview = !recheckOnly && (status === 'pending' || (card && status === 'card_review'));
  async function call(action: 'proof' | 'approve' | 'reject' | 'card_recheck', note?: string) {
    if (acting.current) return;
    acting.current = true;
    if (action === 'card_recheck') setChecking(true);
    setBusy(true); setMsg('');
    try {
      const r = await fetch('/api/admin/adhd-payments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, id, note }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg(d.error === 'already_booked' ? 'כבר נקבע תור לבקשה הזו.' : 'הפעולה לא הצליחה. נסו שוב.'); return; }
      if (action === 'proof') { window.open(d.url, '_blank', 'noopener'); return; }
      if (action === 'card_recheck') { setMsg(RECHECK[d.outcome] ?? 'ראו את הסטטוס המעודכן.'); router.refresh(); return; }
      if (d.link) setLink(d.link);
      setMsg(WA[d.whatsapp] ?? 'בוצע.');
      router.refresh();
    } catch { setMsg('הפעולה לא הצליחה. נסו שוב.'); }
    finally { acting.current = false; setBusy(false); if (action === 'card_recheck') setChecking(false); }
  }
  return <div className="space-y-2">
    <div className="flex flex-wrap gap-2">
      {!card && <button className="btn-ghost" disabled={busy} onClick={() => call('proof')}>צפייה באסמכתה</button>}
      {!noLink && (canReview || (!recheckOnly && status === 'approved')) && <button className="btn-primary" disabled={busy} onClick={() => { if (confirm(status === 'approved' ? 'לשלוח להורה קישור חדש? הקישור הקודם יבוטל.' : 'לאשר שהתשלום התקבל ולשלוח להורה קישור לקביעת תור?')) call('approve'); }}>{status === 'approved' ? 'שליחת קישור חדש' : 'אישור תשלום ושליחת קישור'}</button>}
      {canReview && <button className="btn-ghost text-red-700" disabled={busy} onClick={() => { const note = prompt('סיבת הדחייה שתישלח להורה (לא חובה):', card ? '' : 'התשלום לא התקבל בחשבון.'); if (note !== null) call('reject', note); }}>דחייה</button>}
      {card && recheck && <button className="btn-ghost" disabled={busy} onClick={() => call('card_recheck')}>{checking ? cardAdminLabels.adminRecheckBusy : cardAdminLabels.adminRecheck}</button>}
    </div>
    {msg && <p role={card ? 'status' : undefined} className="text-sm font-bold text-teal-900">{msg}</p>}
    {link && <p className="break-all rounded bg-slate-50 p-2 text-xs" dir="ltr">{link}</p>}
  </div>;
}
