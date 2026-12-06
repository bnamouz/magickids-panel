'use client';
import { useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { MOXO_UPDATE_KEYS, MOXO_UPDATE_LABELS, MOXO_UPDATE_SENDERS, MOXO_UPDATE_SENDER_INFO, moxoUpdateText, type MoxoUpdateKey, type MoxoUpdateLanguage, type MoxoUpdateSender } from '@/lib/moxo/update-templates';

const LANGUAGES: Record<MoxoUpdateLanguage, string> = { he: 'עברית', ar: 'ערבית', en: 'אנגלית' };
const FAILURES: Record<string, string> = {
  not_mobile: 'למספר שבבקשה אין נייד ישראלי תקין.',
  forbidden: 'נדרשת כניסה מחדש למערכת.',
};
const senderName = (sender: MoxoUpdateSender) => `${MOXO_UPDATE_SENDER_INFO[sender].label} ${MOXO_UPDATE_SENDER_INFO[sender].local}`;
/** Failures that depend on the number the message was meant to leave from. */
const failure = (error: string, sender: MoxoUpdateSender) => error === 'send_uncertain' ? `לא ודאי שההודעה נשלחה. אין לשלוח שוב לפני בדיקה בוואטסאפ של ${senderName(sender)}.`
  : error === 'not_configured' ? `${senderName(sender)} אינו מחובר כרגע. ההודעה לא נשלחה, וגם לא ממספר אחר. אפשר לבחור מספר שולח אחר.`
  : FAILURES[error] ?? 'ההודעה לא נשלחה. אפשר לנסות שוב.';

/**
 * Staff → whoever asked for the MOXO test, on WhatsApp. The institute number is the first choice and the default;
 * the staff member may pick the doctor's or the pediatric clinic's number instead.
 * The number is chosen in the same row as the send button, in the one dialog, so the sender is in view at the moment of sending.
 * A ready reply fills the editor; the staff member reads it, may change it, and sends one message per click.
 */
export default function RequestUpdate({ id, contactName, patientName, phone, language, suggested }: { id: string; contactName: string; patientName: string; phone: string; language: MoxoUpdateLanguage; suggested: MoxoUpdateKey }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [status, setStatus] = useState<{ text: string; bad: boolean } | null>(null);
  const [key, setKey] = useState<MoxoUpdateKey>(suggested), [lang, setLang] = useState<MoxoUpdateLanguage>(language);
  const [text, setText] = useState(''), [requestId, setRequestId] = useState(''), [locked, setLocked] = useState(false);
  const [sender, setSender] = useState<MoxoUpdateSender>(MOXO_UPDATE_SENDERS[0]);
  const names = { contact: contactName, patient: patientName };
  const fill = (nextKey: MoxoUpdateKey, nextLang: MoxoUpdateLanguage) => { setKey(nextKey); setLang(nextLang); setText(moxoUpdateText(nextKey, nextLang, names)); setStatus(null); };
  const start = () => { fill(suggested, language); setSender(MOXO_UPDATE_SENDERS[0]); setRequestId(crypto.randomUUID()); setLocked(false); setOpen(true); };
  async function send(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setStatus(null);
    try {
      const res = await fetch('/api/admin/moxo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, action: 'message', text, template: key, request_id: requestId, sender }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.sent === true) { setLocked(true); setStatus({ text: `ההודעה נשלחה מ${senderName(sender)}.`, bad: false }); return; }
      // An unclear outcome is never sent again from here: the same message could reach the family twice.
      if (data.error === 'send_uncertain') setLocked(true);
      setStatus({ text: failure(String(data.error ?? ''), sender), bad: true });
    } catch { setLocked(true); setStatus({ text: failure('send_uncertain', sender), bad: true }); } finally { setBusy(false); }
  }
  return <>
    <button type="button" onClick={start} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-700" data-moxo-update>
      <MessageCircle size={16} aria-hidden /> עדכון למבקש בוואטסאפ
    </button>
    {open && <div role="dialog" aria-modal="true" aria-label={`עדכון בוואטסאפ לגבי הבקשה של ${patientName}`} className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 text-right font-normal sm:items-center">
      <form onSubmit={send} className="card w-full max-w-xl space-y-4">
        <h2 className="text-xl font-bold text-slate-800">עדכון בוואטסאפ · {patientName}</h2>
        <p className="text-sm text-slate-600">אל {contactName} <span dir="ltr" className="font-mono">{phone}</span> · הודעה אחת בכל שליחה.</p>
        <fieldset className="space-y-2" disabled={busy || locked}><legend className="font-semibold">תשובה מוכנה</legend>
          {MOXO_UPDATE_KEYS.map(option => <label key={option} className="flex gap-3"><input type="radio" name="template" value={option} checked={key === option} onChange={() => fill(option, lang)} /><span>{MOXO_UPDATE_LABELS[option]}</span></label>)}
        </fieldset>
        <label className="block font-semibold">שפת ההודעה
          <select value={lang} disabled={busy || locked} onChange={e => fill(key, e.target.value as MoxoUpdateLanguage)} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal">
            {(Object.keys(LANGUAGES) as MoxoUpdateLanguage[]).map(option => <option key={option} value={option}>{LANGUAGES[option]}{option === language ? ' (שפת הבקשה)' : ''}</option>)}
          </select></label>
        <label className="block font-semibold">נוסח ההודעה (אפשר לערוך לפני השליחה)
          <textarea dir="auto" required minLength={2} maxLength={1000} rows={16} value={text} disabled={busy || locked} onChange={e => setText(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal" /></label>
        {lang !== 'he' && key !== 'free' && <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700"><span className="font-semibold">הנוסח המוכן בעברית, לעיון: </span>{moxoUpdateText(key, 'he', names)}</p>}
        {status && <p role={status.bad ? 'alert' : 'status'} className={`text-sm font-bold ${status.bad ? 'text-red-700' : 'text-teal-800'}`}>{status.text}</p>}
        {/* The number and the send button are one step: the message leaves from the number shown beside the button. */}
        <div className="flex flex-wrap items-end gap-3" data-moxo-send-row>
          {!locked && <label className="block min-w-[15rem] flex-1 font-semibold">מספר שולח
            <select value={sender} disabled={busy} onChange={e => { setSender(e.target.value as MoxoUpdateSender); setStatus(null); }} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal" data-moxo-sender>
              {MOXO_UPDATE_SENDERS.map(option => <option key={option} value={option}>{senderName(option)}</option>)}
            </select></label>}
          {!locked && <button disabled={busy || text.trim().length < 2} className="btn-primary">{busy ? 'שולח…' : 'שליחה'}</button>}
          <button type="button" className="btn-ghost" onClick={() => { setOpen(false); if (locked && status && !status.bad) location.reload(); }}>סגירה</button>
        </div>
      </form>
    </div>}
  </>;
}
