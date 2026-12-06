'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { adminPaymentCopy as t } from './payment-link-copy';
import { formatIls, type PayLanguage, type PaymentStage } from './public-payment';
import { payLinkWhatsapp } from './stage3-copy';
import { payAdminSource as sourceCopy } from './parent-checkout-copy';

const categories = ['home_moxo', 'clinic_moxo', 'clinic_moxo_first', 'therapy', 'abroad', 'class', 'home_visit_phone', 'other'] as const;
type Category = typeof categories[number];
export type AdminPaymentLinkPrefill = { name: string; phone: string; category: 'therapy'; amount: string };
type Row = {
  id: string;
  category: Category;
  note: string | null;
  name: string | null;
  phone: string | null;
  language: PayLanguage;
  amount_agorot: number;
  status: PaymentStage;
  expires_at: string | null;
  created_at: string | null;
  reference?: string | null;
  source?: 'staff' | 'parent';
  child_name?: string | null;
  cashier_id?: string | null;
  extra_cashiers?: string[];
  review_reason?: 'mismatch' | 'duplicate' | 'late' | 'binding' | null;
};
type LinkAction = 'revoke' | 'recheck' | 'rotate';

const field = 'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-slate-400 bg-white px-3 py-2 text-base text-slate-950 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/30';
const date = (value: string | null) => value && Number.isFinite(Date.parse(value))
  ? new Intl.DateTimeFormat('he-IL-u-nu-latn', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Jerusalem' }).format(new Date(value)) : '';
const reviewReasons = { mismatch: 'התשלום לא תאם את הצפוי', duplicate: 'נמצא יותר מחיוב אחד',
  late: 'התשלום אומת לאחר סגירת הקישור', binding: 'לא ניתן לשייך את התשלום לקישור' };

function shareUrl(value: unknown) {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value, location.origin);
    if ((url.origin === location.origin || url.origin === 'https://app.magickidsinstitute.com') && url.pathname === '/pay/link' && /^[A-Za-z0-9_-]{43}$/.test(url.hash.slice(1))) return url.href;
  } catch { /* Never expose an invalid or off-site link. */ }
}

export default function AdminPaymentLinks({ prefill }: { prefill?: AdminPaymentLinkPrefill }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [category, setCategory] = useState<Category>(prefill?.category ?? 'home_moxo');
  const [amount, setAmount] = useState(prefill?.amount ?? '944');
  const [payerName, setPayerName] = useState(prefill?.name ?? '');
  const [payerPhone, setPayerPhone] = useState(prefill?.phone ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [issued, setIssued] = useState<{ url: string; row: Row } | null>(null);
  const [showDraft, setShowDraft] = useState(false);
  const [confirm, setConfirm] = useState<{ action: 'revoke' | 'rotate'; id: string } | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const issuedRef = useRef<HTMLInputElement>(null);
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const confirmTrigger = useRef<HTMLButtonElement | null>(null);
  const dismissRef = useRef<HTMLButtonElement>(null);
  const operation = useRef(false);
  const draft = useRef<{ key: string; fingerprint: string }>();

  async function load(signal?: AbortSignal) {
    const response = await fetch('/api/admin/payment-links', { cache: 'no-store', signal });
    const data = await response.json().catch(() => null);
    if (signal?.aborted) return;
    if (!response.ok || !Array.isArray(data?.links)) throw Error(t.loadError);
    setEnabled(data.enabled === true);
    setRows(data.links);
  }

  useEffect(() => {
    const active = new AbortController();
    void load(active.signal).catch(() => { if (!active.signal.aborted) setError(t.loadError); });
    return () => active.abort();
  }, []);
  useEffect(() => {
    if (error || feedback) statusLine.current?.focus();
  }, [error, feedback]);
  useEffect(() => { if (showDraft) { draftRef.current?.focus(); draftRef.current?.select(); } }, [showDraft]);
  useEffect(() => { if (confirm) dismissRef.current?.focus(); }, [confirm]);

  function confirmAction(action: 'revoke' | 'rotate', id: string, trigger: HTMLButtonElement) {
    confirmTrigger.current = trigger;
    setConfirm({ action, id });
  }
  function dismissConfirmation() {
    setConfirm(null);
    requestAnimationFrame(() => confirmTrigger.current?.focus());
  }

  async function run(task: () => Promise<void>) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try { await task(); }
    catch (error) { setError(error instanceof Error && [t.loadError, t.createError, t.actionError, t.urlError].includes(error.message) ? error.message : t.actionError); }
    finally { setBusy(false); operation.current = false; }
  }
  async function post(payload: Record<string, string>) {
    const r = await fetch('/api/admin/payment-links', {
      method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    const data = await r.json().catch(() => null);
    if (data?.error === 'already_created') {
      await load().catch(() => {});
      throw Error(t.urlError);
    }
    if (!r.ok || !data) throw Error(payload.action === 'create' ? t.createError : t.actionError);
    return data;
  }
  function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fields = new FormData(form);
    const payload = Object.fromEntries(['category', 'amount', 'note', 'name', 'phone', 'language'].map(key => [key, String(fields.get(key) ?? '').trim()]));
    const fingerprint = JSON.stringify(payload);
    if (draft.current?.fingerprint !== fingerprint) draft.current = { key: crypto.randomUUID(), fingerprint };
    const idempotencyKey = draft.current.key;
    void run(async () => {
      const data = await post({ action: 'create', ...payload, idempotencyKey });
      const url = shareUrl(data.url);
      if (!url || !data.link) throw Error(t.urlError);
      setIssued({ url, row: data.link });
      setShowDraft(false);
      setFeedback(t.created);
      draft.current = undefined;
      form.reset();
      setCategory('home_moxo');
      setAmount('944');
      setPayerName('');
      setPayerPhone('');
      await load().catch(() => setError(t.loadError));
    });
  }
  function act(action: LinkAction, id: string) {
    void run(async () => {
      const data = await post({ action, id });
      setConfirm(null);
      if (action === 'rotate') {
        setIssued(null);
        const url = shareUrl(data.url);
        if (!url || !data.link) throw Error(t.urlError);
        setIssued({ url, row: data.link });
        setShowDraft(false);
      } else if (action === 'revoke') setIssued(value => value?.row.id === id ? null : value);
      setFeedback(t.actionDone[action]);
      await load().catch(() => setError(t.loadError));
    });
  }
  const message = issued && issued.row.expires_at && payLinkWhatsapp[issued.row.language]?.replace('{amount}', formatIls(issued.row.amount_agorot / 100))
    .replace('{link}', issued.url).replace('{date}', date(issued.row.expires_at));
  async function copy(whatsapp: boolean) {
    const text = whatsapp ? message : issued?.url;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setFeedback(t.copied);
    } catch {
      if (whatsapp) {
        setShowDraft(true);
        draftRef.current?.focus();
        draftRef.current?.select();
      } else {
        issuedRef.current?.focus();
        issuedRef.current?.select();
      }
    }
  }

  return <div className="space-y-5" lang="he" dir="rtl">
    <header>
      <h1 className="text-3xl font-bold text-teal-900">{t.title}</h1>
      <p className="mt-2 max-w-2xl text-slate-700">{t.intro}</p>
    </header>
    <p ref={statusLine} role={error ? 'alert' : 'status'} tabIndex={-1} className={error ? 'rounded-lg bg-red-50 p-3 text-red-900' : feedback ? 'rounded-lg bg-teal-50 p-3 text-teal-900' : 'sr-only'}>{error || feedback}</p>
    {issued && <section className="card space-y-3 border-teal-500">
      <h2 className="text-lg font-bold">{t.shareTitle}</h2>
      <label className="block">{t.link}<input ref={issuedRef} readOnly dir="ltr" className={field} value={issued.url} onFocus={e => e.currentTarget.select()} /></label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary min-h-11" onClick={() => void copy(false)}>{t.copy}</button>
        {message && <button type="button" className="btn-ghost min-h-11" onClick={() => void copy(true)}>{t.copyWhatsapp}</button>}
      </div>
      {showDraft && message && <textarea aria-label={t.copyWhatsapp} ref={draftRef} readOnly dir="auto" className={field} rows={6} value={message} />}
    </section>}
    {enabled === false && <p role="status" className="rounded-lg bg-amber-50 p-4 text-amber-900">{t.disabled}</p>}
    {enabled && <section className="card space-y-4">
      <h2 className="text-xl font-bold text-teal-900">{t.createTitle}</h2>
      <form onSubmit={create}>
        <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
          <label className="block">{t.category}<select className={field} name="category" value={category} onChange={e => {
            const next = e.currentTarget.value as Category;
            setAmount(next === 'home_moxo' || next === 'clinic_moxo' ? '944' : next === 'clinic_moxo_first' ? '472' : '');
            setCategory(next);
          }}>{categories.map(item => <option key={item} value={item}>{t.categories[item]}</option>)}</select></label>
          <label className="block">{t.amount}<input className={field} dir="ltr" required name="amount" inputMode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" maxLength={12} value={amount} onChange={e => setAmount(e.currentTarget.value)} /></label>
          <label className="block">{t.name}<input className={field} name="name" autoComplete="off" required minLength={2} maxLength={100} value={payerName} onChange={e => setPayerName(e.currentTarget.value)} /></label>
          <label className="block">{t.phone}<input className={field} type="tel" name="phone" dir="ltr" autoComplete="off" required minLength={7} maxLength={22} value={payerPhone} onChange={e => setPayerPhone(e.currentTarget.value)} /></label>
          <label className="block">{t.language}<select name="language" className={field} defaultValue="he"><option value="he">עברית</option><option value="ar">العربية</option><option value="en">English</option></select></label>
          <label className="block sm:col-span-2">{t.note}<input className={field} name="note" maxLength={140} /><span className="mt-1 block text-sm text-slate-600">{t.internalOnly}</span></label>
          <button type="submit" className="btn-primary min-h-11 sm:justify-self-start">{busy ? t.loading : t.create}</button>
        </fieldset>
      </form>
    </section>}
    <section className="space-y-3" aria-labelledby="existing-payment-links">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="existing-payment-links" className="text-xl font-bold text-teal-900">{t.existingTitle}</h2>
        <button type="button" className="btn-ghost min-h-11" disabled={busy} onClick={() => void run(() => load())}>{t.refresh}</button>
      </div>
      {enabled === null && !error ? <p role="status">{t.loading}</p> : !rows.length && !error && <p className="card">{t.empty}</p>}
      {rows.map(row => {
        const cancellable = ['open', 'pending', 'failed'].includes(row.status);
        const rotate = enabled && row.status === 'open' && row.source !== 'parent';
        const highlighted = row.status === 'pending' || row.status === 'review';
        const recheck = !!row.reference;
        return <article key={row.id} className="card min-w-0 space-y-3 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-lg font-bold">{t.categories[row.category] ?? t.categories.other}</h3>
            <span className={`rounded-full px-3 py-1 text-sm font-bold ${row.status === 'paid' ? 'bg-emerald-50 text-emerald-900' : highlighted ? 'bg-amber-100 text-amber-950' : 'bg-slate-100 text-slate-800'}`}>{t.stages[row.status] ?? t.stages.unavailable}</span>
          </div>
          <dl className="flex flex-wrap gap-x-6 gap-y-2 rounded-lg bg-slate-50 p-3 text-sm">
            <div><dt>{t.amount}</dt><dd className="font-bold"><bdi dir="ltr">{formatIls(row.amount_agorot / 100)} ₪</bdi></dd></div>
            <div><dt>{sourceCopy.sourceLabel}</dt><dd><bdi>{sourceCopy.source[row.source === 'parent' ? 'parent' : 'staff']}</bdi></dd></div>
            {row.name && <div><dt>{row.source === 'parent' ? sourceCopy.payerName : t.name}</dt><dd><bdi>{row.name}</bdi></dd></div>}
            {row.child_name && <div><dt>{sourceCopy.childName}</dt><dd><bdi>{row.child_name}</bdi></dd></div>}
            {row.phone && <div><dt>{t.phone}</dt><dd><bdi dir="ltr">{row.phone}</bdi></dd></div>}
            {row.created_at && <div><dt>{t.createdAt}</dt><dd><bdi>{date(row.created_at)}</bdi></dd></div>}
            {row.expires_at && <div><dt>{t.expiresAt}</dt><dd><bdi>{date(row.expires_at)}</bdi></dd></div>}
            {row.reference && <div><dt>{t.reference}</dt><dd><bdi dir="ltr">{row.reference}</bdi></dd></div>}
            {row.cashier_id && <div><dt>מזהה העסקה ב־UPAY</dt><dd><bdi dir="ltr">{row.cashier_id}</bdi></dd></div>}
            {!!row.extra_cashiers?.length && <div><dt>{row.cashier_id ? 'מזהי עסקאות נוספות' : 'מזהי עסקאות שנמצאו'}</dt><dd><bdi dir="ltr">{row.extra_cashiers.join(', ')}</bdi></dd></div>}
            {row.note && <div className="basis-full"><dt>{t.note}</dt><dd className="whitespace-pre-wrap"><bdi>{row.note}</bdi></dd></div>}
          </dl>
          {row.source === 'parent' && row.category !== 'home_moxo' && row.category !== 'clinic_moxo' && row.category !== 'clinic_moxo_first' && <p className="text-sm text-slate-700">{sourceCopy.declaredAmountNote}</p>}
          {row.review_reason && <p className="text-sm text-amber-900">{reviewReasons[row.review_reason]}</p>}
          {row.status === 'paid' && <p className="text-sm text-slate-700">{t.paidNote}</p>}
          {(cancellable || recheck) && <div className="flex flex-wrap gap-2">
            {recheck && <button type="button" className="btn-ghost min-h-11" disabled={busy} onClick={() => act('recheck', row.id)}>{t.actions.recheck}</button>}
            {rotate && <button type="button" className="btn-ghost min-h-11" disabled={busy} onClick={e => confirmAction('rotate', row.id, e.currentTarget)}>{t.actions.rotate}</button>}
            {cancellable && <button type="button" className="btn-ghost min-h-11 text-red-800" disabled={busy} onClick={e => confirmAction('revoke', row.id, e.currentTarget)}>{t.actions.revoke}</button>}
          </div>}
          {confirm?.id === row.id && <div className="rounded-xl border border-amber-300 bg-amber-50 p-3" role="group" aria-label={t.actions[confirm.action]}>
            <p>{t.confirm[confirm.action]}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button ref={dismissRef} type="button" className="btn-ghost min-h-11" disabled={busy} onClick={dismissConfirmation}>{t.dismiss}</button>
              <button type="button" className="btn-primary min-h-11" disabled={busy} onClick={() => act(confirm.action, row.id)}>{t.actions[confirm.action]}</button>
            </div>
          </div>}
        </article>;
      })}
    </section>
  </div>;
}
