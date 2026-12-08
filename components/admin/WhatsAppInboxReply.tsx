'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { PDF_MAX_PAGES, pdfFilename, photosToPdf, readJpeg } from '@/lib/institute-wa/photo-pdf';

const MAX_REPLY_LENGTH = 1500;
/** With a document the text is its caption (the provider's limit). */
const MAX_CAPTION_LENGTH = 1024;
const MAX_SOURCE_BYTES = 40_000_000;
// Up to three pages keep more detail; four to six are compressed further so the whole request stays under the upload limit.
const TIERS = { fine: { side: 2000, bytes: 900_000 }, compact: { side: 1600, bytes: 460_000 } } as const;
type Tier = keyof typeof TIERS;
const tierFor = (count: number): Tier => count <= 3 ? 'fine' : 'compact';
type Page = { hash: string; file: File; tier: Tier; bytes: Uint8Array; url: string };
const failureText: Record<number, { code: string; text: string }> = {
  400: { code: 'invalid_request', text: 'לא ניתן לשלוח את ההודעה כפי שהוכנה. טקסט בלי מסמך: 1 עד 1,500 תווים. כיתוב למסמך: עד 1,024 תווים. יש להסיר תווים שאינם נתמכים.' },
  403: { code: 'forbidden', text: 'נדרשת התחברות מחדש.' },
  404: { code: 'not_found', text: 'השיחה לא נמצאה. רעננו את הדף ובחרו שוב את השיחה.' },
  429: { code: 'rate_limited', text: 'נשלחו הרבה הודעות בזמן קצר. נסו שוב בעוד כמה דקות.' },
};
const failedWhilePaused = 'ההודעה לא נשלחה. הבוט נשאר מושהה בשיחה. נסו שוב, או חדשו את המענה האוטומטי.';
const uncertain = 'לא ודאי שההודעה נשלחה. בדקו בוואטסאפ של המכון לפני שליחה חוזרת.';
const storageBlocked = 'לא ניתן לשמור את פרטי ניסיון השליחה בלשונית. ההודעה לא נשלחה.';
const tooLarge = 'המסמך גדול מדי לשליחה ולא נשלח. הסירו עמוד או צלמו מחדש, ונסו שוב.';
type PendingReply = { client_id: string; text_hash: string; created_at: number };
type Feedback = { tone: 'success' | 'warning' | 'error'; text: string; pending?: PendingReply };

const normalize = (text: string) => text.replace(/\r\n?/g, '\n').trim();
const sha256Bytes = async (bytes: BufferSource) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
const sha256 = (text: string) => sha256Bytes(new TextEncoder().encode(text));
/** What one send attempt consists of. Without a document it is the text alone, as before. */
const attemptKey = (text: string, pages: Page[], name: string) =>
  pages.length ? `${text}\u0000pdf\u0000${pdfFilename(name)}\u0000${pages.map(page => page.hash).join(',')}` : text;
function toBase64(bytes: Uint8Array) {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(at, at + 0x8000) as unknown as number[]);
  return btoa(binary);
}
const sizeLabel = (bytes: number) => bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`;

/** Decodes a photo upright (the camera's rotation flag is applied). */
async function decode(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; close(): void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch { /* Fall back to an image element. */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, close() {} };
  } finally { URL.revokeObjectURL(url); }
}
/** One photographed page as a plain JPEG on a white background, small enough for its tier. Null when unreadable. */
async function photoPage(file: File, tier: Tier): Promise<Uint8Array | null> {
  const image = await decode(file).catch(() => null);
  if (!image) return null;
  try {
    let scale = Math.min(1, TIERS[tier].side / Math.max(image.width, image.height));
    for (let attempt = 0; attempt < 6; attempt++, scale *= 0.8) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext('2d');
      if (!context) return null;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image.source, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.82, 0.7, 0.55]) {
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (!blob || blob.size > TIERS[tier].bytes) continue;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        return readJpeg(bytes) ? bytes : null;
      }
    }
    return null;
  } finally { image.close(); }
}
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
  const [matchedDraft, setMatchedDraft] = useState<{ key: string; clientId: string } | null>(null);
  const [pages, setPages] = useState<Page[]>([]);
  const [fileName, setFileName] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [attachNote, setAttachNote] = useState('');
  const [pdf, setPdf] = useState<{ url: string; bytes: number } | null>(null);
  const pagesValue = useRef<Page[]>([]);
  const fileNameValue = useRef('');
  const working = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const [sentId, setSentId] = useState<string | null>(null);
  const draftValue = useRef('');
  const inFlight = useRef(false);
  const latestInput = useRef<HTMLTextAreaElement>(null);
  const normalizedDraft = normalize(draft);
  const unresolved = feedback?.pending;
  const draftKey = attemptKey(normalizedDraft, pages, fileName);
  const checkedClientId = unresolved && matchedDraft?.clientId === unresolved.client_id && matchedDraft.key === draftKey
    ? unresolved.client_id : undefined;
  const maxLength = pages.length ? MAX_CAPTION_LENGTH : MAX_REPLY_LENGTH;
  const sendable = pages.length ? normalizedDraft.length <= MAX_CAPTION_LENGTH : !!normalizedDraft && normalizedDraft.length <= MAX_REPLY_LENGTH;
  const locked = sending || preparing;

  function applyPages(next: Page[]) {
    const kept = new Set(next.map(page => page.url));
    for (const page of pagesValue.current) if (!kept.has(page.url)) URL.revokeObjectURL(page.url);
    pagesValue.current = next;
    setPages(next);
  }
  /** Rebuilds the page list from the chosen photos. Pages are re-encoded when the number of pages changes their tier. */
  async function setSources(sources: { hash: string; file: File; page?: Page }[], note = '') {
    const tier = tierFor(sources.length), next: Page[] = [];
    let unreadable = 0;
    for (const source of sources) {
      if (source.page?.tier === tier) { next.push(source.page); continue; }
      const bytes = await photoPage(source.file, tier);
      if (!bytes) { unreadable++; continue; }
      next.push({ hash: source.hash, file: source.file, tier, bytes, url: URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' })) });
    }
    applyPages(next);
    setAttachNote([note, unreadable ? (unreadable === 1 ? 'צילום אחד לא נקרא ולא צורף. נסו לצלם שוב או לבחור קובץ תמונה אחר.' : `${unreadable} צילומים לא נקראו ולא צורפו.`) : ''].filter(Boolean).join(' '));
  }
  async function change(work: () => Promise<void>) {
    if (working.current || inFlight.current) return;
    working.current = true;
    setPreparing(true);
    if (feedback?.tone !== 'warning') setFeedback(null);
    try { await work(); }
    catch { setAttachNote('לא ניתן היה להכין את הצילום. נסו שוב.'); }
    finally { working.current = false; setPreparing(false); }
  }
  const addPhotos = (files: File[]) => change(async () => {
    const sources: { hash: string; file: File; page?: Page }[] = pagesValue.current.map(page => ({ hash: page.hash, file: page.file, page }));
    const notes: string[] = [];
    for (const file of files) {
      if (!file.type.startsWith('image/') || file.size > MAX_SOURCE_BYTES || !file.size) { notes.push('אפשר לצרף קובצי תמונה בלבד.'); continue; }
      if (sources.length >= PDF_MAX_PAGES) { notes.push(`אפשר לצרף עד ${PDF_MAX_PAGES} עמודים. שאר הצילומים לא צורפו.`); break; }
      const hash = await sha256Bytes(await file.arrayBuffer());
      if (sources.some(source => source.hash === hash)) { notes.push('צילום שכבר צורף לא נוסף שוב.'); continue; }
      sources.push({ hash, file });
    }
    await setSources(sources, Array.from(new Set(notes)).join(' '));
  });
  const removePage = (hash: string) => change(() =>
    setSources(pagesValue.current.filter(page => page.hash !== hash).map(page => ({ hash: page.hash, file: page.file, page }))));

  // The exact file that will be sent, so staff can open it before sending. The server builds the same file again.
  useEffect(() => {
    if (!pages.length) { setPdf(null); return; }
    const built = photosToPdf(pages.map(page => page.bytes));
    if (!built.ok) { setPdf(null); return; }
    const url = URL.createObjectURL(new Blob([new Uint8Array(built.pdf)], { type: 'application/pdf' }));
    setPdf({ url, bytes: built.pdf.length });
    return () => URL.revokeObjectURL(url);
  }, [pages]);
  useEffect(() => () => { for (const page of pagesValue.current) URL.revokeObjectURL(page.url); }, []);

  useEffect(() => {
    let active = true;
    void replyKey(chatPhone).then(key => {
      if (!active || inFlight.current) return;
      const pending = readPending(key);
      if (pending) setFeedback({ tone: 'warning', text: uncertain, pending });
    }).catch(() => { /* Storage is verified again before any send. */ });
    return () => { active = false; };
  }, [chatPhone]);

  // After a reload no raw draft is restored. Show the confirmation only once the retyped text (and the same photos
  // and file name, when a document was attached) match.
  useEffect(() => {
    if (!unresolved || !draftKey) return;
    let active = true;
    void sha256(draftKey).then(hash => {
      if (active && hash === unresolved.text_hash) setMatchedDraft({ key: draftKey, clientId: unresolved.client_id });
    }).catch(() => {});
    return () => { active = false; };
  }, [draftKey, unresolved]);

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
    const text = normalize(draftValue.current), attached = pagesValue.current, name = fileNameValue.current;
    if (inFlight.current || working.current) return;
    if (attached.length ? text.length > MAX_CAPTION_LENGTH : !text || text.length > MAX_REPLY_LENGTH) return;
    const attempt = attemptKey(text, attached, name);
    const wantsHandled = needsStaff && markHandled;
    inFlight.current = true;
    setSending(true);
    setFeedback(null);
    setSentId(null);
    let pending: PendingReply | null = null;
    const showUncertain = () => {
      if (pending) setMatchedDraft({ key: attempt, clientId: pending.client_id });
      setFeedback({ tone: 'warning', text: uncertain, pending: pending ?? undefined });
    };
    try {
      const [key, textHash] = await Promise.all([replyKey(chatPhone), sha256(attempt)]);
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
          ...(attached.length ? { attachment: { filename: pdfFilename(name), pages: attached.map(page => toBase64(page.bytes)) } } : {}),
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        const known = failureText[response.status];
        if (response.status === 413) {
          // Refused by the platform for its size, before the request reached the system: nothing was sent.
          resolvePending(key, client_id);
          setFeedback({ tone: 'error', text: tooLarge });
        } else if (known && result?.error === known.code) {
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
        applyPages([]);
        fileNameValue.current = '';
        setFileName('');
        setAttachNote('');
        setMarkHandled(true);
        const done = attached.length ? 'המסמך נשלח.' : 'ההודעה נשלחה.';
        setFeedback({ tone: 'success', text: wantsHandled && result.handled === false
          ? `${done} השיחה לא סומנה כטופלה כי התקבלה הודעה חדשה.` : done });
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
        maxLength={Math.max(maxLength, draft.length)}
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
      <p id={`${id}-count`} className={`text-end text-xs ${draft.length > maxLength ? 'font-semibold text-red-800' : 'text-slate-600'}`}>
        {pages.length > 0 && 'כיתוב למסמך, לא חובה · '}<bdi dir="ltr">{draft.length.toLocaleString('en-US')} / {maxLength.toLocaleString('en-US')}</bdi> תווים
      </p>
    </div>
    <div className="space-y-2">
      <input ref={picker} type="file" accept="image/*" multiple hidden tabIndex={-1} aria-hidden="true"
        onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void addPhotos(files); }} />
      <div className="flex flex-col gap-x-3 gap-y-1 sm:flex-row sm:items-center">
        <button type="button" onClick={() => picker.current?.click()} disabled={locked || pages.length >= PDF_MAX_PAGES} aria-describedby={`${id}-attach`}
          className="min-h-11 shrink-0 rounded-full border border-teal-700 bg-white px-5 py-2 text-sm font-bold text-teal-800 hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:border-slate-300 disabled:text-slate-500">
          {preparing ? 'מכינים את הצילום…' : pages.length ? 'הוספת עמוד' : 'צירוף צילום מסמך'}
        </button>
        <p id={`${id}-attach`} className="text-sm leading-relaxed text-slate-700">הצילום יומר לקובץ PDF אחד ויישלח כמסמך. עד {PDF_MAX_PAGES} עמודים.</p>
      </div>
      <p role="status" aria-live="polite" className={attachNote ? 'rounded-lg bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900' : 'sr-only'}>{attachNote}</p>
      {pages.length > 0 && <div className="space-y-3 rounded-xl border border-slate-300 bg-slate-50 p-3">
        <p className="text-sm font-bold text-slate-800">
          מסמך PDF לשליחה · {pages.length === 1 ? 'עמוד אחד' : `${pages.length} עמודים`}{pdf && <> · <bdi dir="ltr">{sizeLabel(pdf.bytes)}</bdi></>}
        </p>
        <ol className="flex flex-wrap gap-3">
          {pages.map((page, index) => <li key={page.hash} className="w-24 space-y-1 text-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={page.url} alt={`עמוד ${index + 1}`} className="h-28 w-24 rounded-lg border border-slate-300 bg-white object-contain" />
            <p className="text-xs text-slate-700">עמוד {index + 1}</p>
            <button type="button" onClick={() => void removePage(page.hash)} disabled={locked} aria-label={`הסרת עמוד ${index + 1}`}
              className="min-h-11 w-full rounded-full border border-slate-400 bg-white px-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:opacity-50">
              הסרה
            </button>
          </li>)}
        </ol>
        <div className="space-y-1">
          <label htmlFor={`${id}-name`} className="block text-sm font-bold text-slate-800">שם הקובץ שהמשפחה תראה</label>
          <div className="flex items-center gap-2">
            <input id={`${id}-name`} dir="auto" value={fileName} maxLength={80} placeholder="מסמך" readOnly={locked} autoComplete="off"
              onChange={event => { fileNameValue.current = event.target.value; setFileName(event.target.value); }}
              className="min-h-11 w-full min-w-0 rounded-xl border border-slate-500 bg-white px-3 py-2 text-base text-slate-900 placeholder:text-slate-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 read-only:bg-slate-50 sm:max-w-xs" />
            <span dir="ltr" className="shrink-0 text-sm text-slate-700">.pdf</span>
          </div>
        </div>
        {pdf && <a href={pdf.url} target="_blank" rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center text-sm font-bold text-teal-800 underline underline-offset-4 hover:text-teal-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700">
          פתיחת ה־PDF לבדיקה לפני השליחה
        </a>}
        <p className="text-xs leading-relaxed text-slate-700">הצילום והקובץ אינם נשמרים במערכת. בשיחה יירשמו רק שם הקובץ, מספר העמודים והגודל.</p>
      </div>}
    </div>
    <p id={`${id}-hint`} className="text-sm leading-relaxed text-slate-700">
      {pages.length ? 'המסמך נשלח' : 'ההודעה נשלחת'} מיד למשפחה ממספר המכון <bdi dir="ltr" className="whitespace-nowrap">054-402-0043</bdi>, והבוט מושהה בשיחה למשך {pauseHours === 1 ? 'שעה אחת' : `${pauseHours} שעות`} לפחות.
    </p>
    {needsStaff && <label className="flex min-h-11 w-fit cursor-pointer items-center gap-2 text-sm font-medium text-slate-800">
      <input type="checkbox" checked={markHandled} disabled={sending} onChange={event => setMarkHandled(event.target.checked)}
        className="h-4 w-4 accent-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700" />
      לסמן כטופל אחרי השליחה
    </label>}
    <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
      <button type="button" onClick={() => send()} disabled={locked || !sendable}
        className="min-h-11 shrink-0 rounded-full bg-teal-700 px-6 py-2 text-sm font-bold text-white hover:bg-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600">
        {sending ? 'שולחים…' : pages.length ? 'שליחת המסמך' : 'שליחה'}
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
