'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';

const MAX_REPLY_LENGTH = 1500;
const failureText: Record<number, { code: string; text: string }> = {
  400: { code: 'invalid_request', text: 'לא ניתן לשלוח את הטקסט כפי שנכתב. יש להזין 1 עד 1,500 תווים ולהסיר תווים שאינם נתמכים.' },
  403: { code: 'forbidden', text: 'נדרשת התחברות מחדש.' },
  404: { code: 'not_found', text: 'השיחה לא נמצאה. רעננו את הדף ובחרו שוב את השיחה.' },
  429: { code: 'rate_limited', text: 'נשלחו הרבה הודעות בזמן קצר. נסו שוב בעוד כמה דקות.' },
};
const failedWhilePaused = 'ההודעה לא נשלחה. הבוט נשאר מושהה בשיחה. נסו שוב, או חדשו את המענה האוטומטי.';
const uncertain = 'לא ודאי שההודעה נשלחה. בדקו בוואטסאפ של המכון לפני שליחה חוזרת.';
const storageBlocked = 'לא ניתן לשמור את פרטי ניסיון השליחה בלשונית. ההודעה לא נשלחה.';
type PendingReply = { client_id: string; text_hash: string; created_at: number };
type Feedback = { tone: 'success' | 'warning' | 'error'; text: string; pending?: PendingReply };

const normalize = (text: string) => text.replace(/\r\n?/g, '\n').trim();
const sha256 = async (text: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
};
// Hash the chat key too: sessionStorage contains neither the phone number nor the message text.
const replyKey = async (phone: string) => `mk-wa-pending-v1:${await sha256(phone)}`;
function dropPending(key: string) {
  sessionStorage.removeItem(key);
  if (sessionStorage.getItem(key) !== null) throw new Error('reply_pending_remove');
}
function readPending(key: string): PendingReply | null {
  const raw = sessionStorage.getItem(key);
  if (raw === null) return null;
  const value = JSON.parse(raw) as Partial<PendingReply> | null;
  if (!value || typeof value.client_id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.client_id) ||
      typeof value.text_hash !== 'string' || !/^[0-9a-f]{64}$/.test(value.text_hash) ||
      typeof value.created_at !== 'number' || !Number.isSafeInteger(value.created_at)) throw new Error('reply_pending_invalid');
  return { client_id: value.client_id, text_hash: value.text_hash, created_at: value.created_at };
}
function rememberPending(key: string, textHash: string, checkedClientId?: string) {
  const current = readPending(key);
  if (checkedClientId) {
    // Confirmation applies to this exact old attempt, not to a newer attempt made in the meantime.
    if (current?.client_id !== checkedClientId || current.text_hash !== textHash) return null;
  } else if (current?.text_hash === textHash) {
    return current;
  }
  // Compare complete wording on Send, not per-keystroke: retyping after reload must not evict the old ID.
  const pending = { client_id: crypto.randomUUID(), text_hash: textHash, created_at: Date.now() };
  const raw = JSON.stringify(pending);
  sessionStorage.setItem(key, raw);
  if (sessionStorage.getItem(key) !== raw) throw new Error('reply_pending_save');
  return pending;
}
function resolvePending(key: string, clientId: string) {
  try {
    if (readPending(key)?.client_id === clientId) dropPending(key);
  } catch { /* Keep a stale marker rather than risk re-sending an already accepted message. */ }
}

export default function WhatsAppInboxReply({ chatPhone, needsStaff, pauseHours }: { chatPhone: string; needsStaff: boolean; pauseHours: number }) {
  const router = useRouter();
  const id = useId();
  const [draft, setDraft] = useState('');
  const [markHandled, setMarkHandled] = useState(true);
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [matchedDraft, setMatchedDraft] = useState<{ text: string; clientId: string } | null>(null);
  const [sentId, setSentId] = useState<string | null>(null);
  const draftValue = useRef('');
  const inFlight = useRef(false);
  const latestInput = useRef<HTMLTextAreaElement>(null);
  const normalizedDraft = normalize(draft);
  const unresolved = feedback?.pending;
  const checkedClientId = unresolved && matchedDraft?.clientId === unresolved.client_id && matchedDraft.text === normalizedDraft
    ? unresolved.client_id : undefined;

  useEffect(() => {
    let active = true;
    void replyKey(chatPhone).then(key => {
      if (!active || inFlight.current) return;
      const pending = readPending(key);
      if (pending) setFeedback({ tone: 'warning', text: uncertain, pending });
    }).catch(() => { /* Storage is verified again before any send. */ });
    return () => { active = false; };
  }, [chatPhone]);

  // After a reload no raw draft is restored. Show the confirmation only once the retyped text matches.
  useEffect(() => {
    if (!unresolved || !normalizedDraft) return;
    let active = true;
    void sha256(normalizedDraft).then(hash => {
      if (active && hash === unresolved.text_hash) setMatchedDraft({ text: normalizedDraft, clientId: unresolved.client_id });
    }).catch(() => {});
    return () => { active = false; };
  }, [normalizedDraft, unresolved]);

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

  async function send(confirmedClientId?: string) {
    const text = normalize(draftValue.current);
    if (inFlight.current || !text || text.length > MAX_REPLY_LENGTH) return;
    const wantsHandled = needsStaff && markHandled;
    inFlight.current = true;
    setSending(true);
    setFeedback(null);
    setSentId(null);
    let pending: PendingReply | null = null;
    const showUncertain = () => {
      if (pending) setMatchedDraft({ text, clientId: pending.client_id });
      setFeedback({ tone: 'warning', text: uncertain, pending: pending ?? undefined });
    };
    try {
      const [key, textHash] = await Promise.all([replyKey(chatPhone), sha256(text)]);
      pending = rememberPending(key, textHash, confirmedClientId);
      if (!pending) { showUncertain(); router.refresh(); return; }
      const { client_id } = pending;
      // Persisted and read back before making a request with side effects.
      const response = await fetch('/api/admin/whatsapp-inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({
          chat_phone: chatPhone, action: 'reply', text, client_id,
          ...(needsStaff ? { mark_handled: wantsHandled } : {}),
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        const known = failureText[response.status];
        if (known && result?.error === known.code) {
          if (response.status === 400 || response.status === 404) resolvePending(key, client_id);
          setFeedback({ tone: 'error', text: known.text });
        } else if (response.status === 502 && result?.error === 'send_failed') {
          resolvePending(key, client_id);
          setFeedback({ tone: 'error', text: failedWhilePaused });
          router.refresh();
        } else {
          showUncertain();
        }
        return;
      }
      const duplicate = result?.ok === true && result.state === 'duplicate';
      if (result?.ok === true && (result.state === 'sent' || (duplicate && result.prior_state === 'sent'))) {
        resolvePending(key, client_id);
        draftValue.current = '';
        setDraft('');
        setMarkHandled(true);
        setFeedback({ tone: 'success', text: wantsHandled && result.handled === false
          ? 'ההודעה נשלחה. השיחה לא סומנה כטופלה כי התקבלה הודעה חדשה.' : 'ההודעה נשלחה.' });
        setSentId(typeof result.message_id === 'string' && result.message_id ? result.message_id : null);
        router.refresh();
      } else if (duplicate && result.prior_state === 'failed') {
        resolvePending(key, client_id);
        setFeedback({ tone: 'error', text: 'ההודעה לא נשלחה. נסו שוב.' });
        router.refresh();
      } else if (result?.ok === true && (result.state === 'uncertain' || duplicate)) {
        showUncertain();
        router.refresh();
      } else {
        showUncertain();
      }
    } catch {
      if (pending) showUncertain();
      else setFeedback({ tone: 'error', text: storageBlocked });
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
      <button type="button" onClick={() => send()} disabled={sending || !normalizedDraft || normalizedDraft.length > MAX_REPLY_LENGTH}
        className="min-h-11 shrink-0 rounded-full bg-teal-700 px-6 py-2 text-sm font-bold text-white hover:bg-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600">
        {sending ? 'שולחים…' : 'שליחה'}
      </button>
      <p role="status" aria-live="polite" aria-atomic="true"
        className={`break-words text-sm font-semibold ${feedback ? `rounded-lg px-3 py-2 ${feedback.tone === 'success' ? 'bg-teal-50 text-teal-900' : feedback.tone === 'warning' ? 'bg-amber-50 text-amber-900' : 'bg-red-50 text-red-800'}` : 'sr-only'}`}>
        {feedback?.text}
      </p>
    </div>
    {checkedClientId && <button type="button" onClick={() => send(checkedClientId)} disabled={sending}
      className="min-h-11 w-full rounded-full border border-amber-700 bg-white px-4 py-2 text-sm font-semibold text-amber-900 hover:bg-amber-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-800 disabled:opacity-50 sm:w-auto">
      בדקתי בוואטסאפ, ההודעה לא הגיעה. לשלוח שוב
    </button>}
  </div>;
}
