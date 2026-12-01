'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';

const MAX_REPLY_LENGTH = 1500;
const failureText: Record<number, string> = {
  400: 'לא ניתן לשלוח את הטקסט כפי שנכתב. יש להזין 1 עד 1,500 תווים ולהסיר תווים שאינם נתמכים.',
  403: 'נדרשת התחברות מחדש.',
  404: 'השיחה לא נמצאה. רעננו את הדף ובחרו שוב את השיחה.',
  429: 'נשלחו הרבה הודעות בזמן קצר. נסו שוב בעוד כמה דקות.',
};
const failed = 'ההודעה לא נשלחה. נסו שוב.';
const uncertain = 'לא ודאי שההודעה נשלחה. בדקו בוואטסאפ של המכון לפני שליחה חוזרת.';
type Feedback = { tone: 'success' | 'warning' | 'error'; text: string };

export default function WhatsAppInboxReply({ chatPhone, needsStaff, pauseHours }: { chatPhone: string; needsStaff: boolean; pauseHours: number }) {
  const router = useRouter();
  const id = useId();
  const [draft, setDraft] = useState('');
  const [markHandled, setMarkHandled] = useState(true);
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [sentId, setSentId] = useState<string | null>(null);
  const draftValue = useRef('');
  const inFlight = useRef(false);
  const attempt = useRef<{ text: string; id: string }>();
  const latestInput = useRef<HTMLTextAreaElement>(null);

  // The list is server-rendered. Wait for router.refresh() to insert the specific message before moving focus.
  useEffect(() => {
    if (!sentId) return;
    let timeout: number | undefined;
    const focusMessage = () => {
      const item = document.getElementById(`wa-inbox-message-${sentId}`);
      if (!item) return false;
      item.focus({ preventScroll: true });
      item.scrollIntoView({ block: 'nearest' });
      return true;
    };
    if (focusMessage()) return;
    const thread = latestInput.current?.closest('section');
    if (!thread) return;
    const observer = new MutationObserver(() => {
      if (focusMessage()) { observer.disconnect(); window.clearTimeout(timeout); }
    });
    observer.observe(thread, { childList: true, subtree: true });
    timeout = window.setTimeout(() => observer.disconnect(), 5000);
    return () => { observer.disconnect(); window.clearTimeout(timeout); };
  }, [sentId]);

  async function send() {
    const text = draftValue.current.trim();
    if (inFlight.current || !text || text.length > MAX_REPLY_LENGTH) return;
    inFlight.current = true;
    setSending(true);
    setFeedback(null);
    setSentId(null);
    try {
      if (attempt.current?.text !== text) attempt.current = { text, id: crypto.randomUUID() };
      const response = await fetch('/api/admin/whatsapp-inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({
          chat_phone: chatPhone, action: 'reply', text, client_id: attempt.current.id,
          ...(needsStaff ? { mark_handled: markHandled } : {}),
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        setFeedback({ tone: 'error', text: failureText[response.status] ?? failed });
        // A failed panel attempt is retained in the thread as a distinct, clearly labelled record.
        if (response.status === 502) {
          if (result?.error === 'send_failed') attempt.current = undefined;
          router.refresh();
        }
        return;
      }
      const duplicate = result?.ok === true && result.state === 'duplicate';
      if (result?.ok === true && (result.state === 'sent' || (duplicate && result.prior_state === 'sent'))) {
        draftValue.current = '';
        setDraft('');
        setMarkHandled(true);
        attempt.current = undefined;
        setFeedback({ tone: 'success', text: 'ההודעה נשלחה.' });
        setSentId(typeof result.message_id === 'string' && result.message_id ? result.message_id : null);
        router.refresh();
      } else if (duplicate && result.prior_state === 'failed') {
        attempt.current = undefined;
        setFeedback({ tone: 'error', text: failed });
        router.refresh();
      } else if (result?.ok === true && (result.state === 'uncertain' || duplicate)) {
        setFeedback({ tone: 'warning', text: uncertain });
        router.refresh();
      } else {
        setFeedback({ tone: 'error', text: failed });
      }
    } catch {
      setFeedback({ tone: 'error', text: failed });
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  return <div className="space-y-3 border-t border-slate-200 pt-4">
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-bold text-slate-800">תשובה למשפחה ממספר המכון</label>
      <textarea
        id={id}
        ref={latestInput}
        dir="auto"
        rows={3}
        maxLength={MAX_REPLY_LENGTH}
        value={draft}
        readOnly={sending}
        aria-describedby={`${id}-hint ${id}-count`}
        onChange={event => {
          draftValue.current = event.target.value;
          setDraft(event.target.value);
          if (feedback?.tone !== 'warning') setFeedback(null);
        }}
        className="block min-h-24 w-full min-w-0 resize-y rounded-xl border border-slate-500 bg-white px-3 py-2 text-base leading-relaxed text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 read-only:bg-slate-50"
      />
      <p id={`${id}-count`} className="text-end text-xs text-slate-600"><bdi dir="ltr">{draft.length.toLocaleString('en-US')} / 1,500</bdi> תווים</p>
    </div>
    <p id={`${id}-hint`} className="text-sm leading-relaxed text-slate-700">
      ההודעה נשלחת מיד למשפחה ממספר המכון <bdi dir="ltr" className="whitespace-nowrap">054-402-0043</bdi>, והבוט מושהה בשיחה למשך {pauseHours === 1 ? 'שעה אחת' : `${pauseHours} שעות`} לפחות.
    </p>
    {needsStaff && <label className="flex min-h-11 w-fit cursor-pointer items-center gap-2 text-sm font-medium text-slate-800">
      <input type="checkbox" checked={markHandled} disabled={sending} onChange={event => setMarkHandled(event.target.checked)}
        className="h-4 w-4 accent-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700" />
      לסמן כטופל אחרי השליחה
    </label>}
    <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
      <button type="button" onClick={send} disabled={sending || !draft.trim() || draft.trim().length > MAX_REPLY_LENGTH}
        className="min-h-11 shrink-0 rounded-full bg-teal-700 px-6 py-2 text-sm font-bold text-white hover:bg-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600">
        {sending ? 'שולחים…' : 'שליחה'}
      </button>
      <p role="status" aria-live="polite" aria-atomic="true"
        className={`break-words text-sm font-semibold ${feedback ? `rounded-lg px-3 py-2 ${feedback.tone === 'success' ? 'bg-teal-50 text-teal-900' : feedback.tone === 'warning' ? 'bg-amber-50 text-amber-900' : 'bg-red-50 text-red-800'}` : 'sr-only'}`}>
        {feedback?.text}
      </p>
    </div>
  </div>;
}
