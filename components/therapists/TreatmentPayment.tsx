'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import PaymentShell from '@/components/payments/PaymentShell';
import PaymentContact from '@/components/payments/PaymentContact';
import { submitHostedCheckout } from '@/components/payments/hosted-checkout';
import { formatIls, type PayLanguage } from '@/components/payments/public-payment';
import { treatmentPaymentCopy } from './treatment-payment-copy';

type View = {
  state: 'choose' | 'pending' | 'review' | 'confirmed' | 'balance_due' | 'done' | 'released' | 'cancelled';
  patient: string; therapist: string; label: string; starts_at: string | null; duration: number | null;
  price: number; deposit: number; paid: number; balance: number; deadline: string;
  method: 'cash' | 'card' | null; share: 'full' | 'deposit' | null; card: boolean; manual?: boolean;
};
type Choice = 'full' | 'deposit' | 'cash';
type Key = { id: string; token: string };
const STORE = 'mk-treatment-payment';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCALES: Record<PayLanguage, string> = { he: 'he-IL-u-nu-latn', ar: 'ar-u-nu-latn', en: 'en-GB' };
const NAMES: Record<PayLanguage, string> = { he: 'עברית', ar: 'العربية', en: 'English' };

function parseKey(raw: string): Key | null {
  const p = new URLSearchParams(raw), id = p.get('id') ?? '', token = p.get('token') ?? '';
  return UUID.test(id) && /^[a-f0-9]{64}$/.test(token) ? { id, token } : null;
}
const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? '');

export default function TreatmentPayment({ initialLanguage, returned }: { initialLanguage: PayLanguage; returned: boolean }) {
  const key = useRef<Key | null>(null);
  const sending = useRef(false);
  const polls = useRef(0);
  const feedback = useRef<HTMLDivElement>(null);
  const [language, setLanguage] = useState<PayLanguage>(initialLanguage);
  const [view, setView] = useState<View | null>(null);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'invalid' | 'reopen'>('loading');
  const [choice, setChoice] = useState<Choice | null>(null);
  const [busy, setBusy] = useState<'' | 'card' | 'send'>('');
  const [note, setNote] = useState('');
  const [declining, setDeclining] = useState(false);
  const t = treatmentPaymentCopy[language];

  const call = useCallback(async (body: Record<string, unknown>) => {
    const k = key.current;
    if (!k) return null;
    const r = await fetch('/api/treatment-payment', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: k.id, token: k.token, ...body }) });
    return { status: r.status, data: await r.json().catch(() => null) as { view?: View; checkout?: unknown; error?: string } | null };
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await call({ action: 'view' });
      if (!r) return;
      if (r.status === 404 || r.status === 400) { setPhase('invalid'); return; }
      if (r.data?.view) { setView(r.data.view); setPhase('ready'); setNote(''); }
      else setNote(r.status === 429 ? 'busy' : 'unavailable');
    } catch { setNote('unavailable'); }
  }, [call]);

  useEffect(() => {
    function read() {
      // The personal link carries its credential in the URL fragment only. It is kept for this tab
      // (session storage) so that the return from the hosted payment page can show the result.
      let found = location.hash.length > 1 ? parseKey(location.hash.slice(1)) : null;
      if (location.hash.length > 1) history.replaceState(history.state, '', location.pathname + location.search);
      try {
        if (found) sessionStorage.setItem(STORE, JSON.stringify(found));
        else { const saved = JSON.parse(sessionStorage.getItem(STORE) ?? 'null'); found = saved ? parseKey(new URLSearchParams(saved).toString()) : null; }
      } catch { /* storage blocked: the link still works for this page view */ }
      if (!found) { setPhase(returned ? 'reopen' : 'invalid'); return; }
      key.current = found;
      void load();
    }
    function restore(event: PageTransitionEvent) {
      if (!event.persisted) return;
      sending.current = false; setBusy(''); void load();
    }
    read();
    window.addEventListener('hashchange', read);
    window.addEventListener('pageshow', restore);
    return () => { window.removeEventListener('hashchange', read); window.removeEventListener('pageshow', restore); };
  }, [load, returned]);

  // After the return from the hosted page the result may take a few seconds to be verified.
  useEffect(() => {
    if (view?.state !== 'pending' || polls.current >= 8) return;
    const timer = setTimeout(() => { polls.current++; void load(); }, 5000);
    return () => clearTimeout(timer);
  }, [view, load]);

  async function act(body: { action: 'cash' | 'decline' } | { action: 'card'; share: 'full' | 'deposit' | 'balance' }) {
    if (sending.current) return;
    sending.current = true; setBusy(body.action === 'card' ? 'card' : 'send'); setNote('');
    let leaving = false;
    try {
      const r = await call(body);
      if (!r) return;
      if (r.status === 404) { setPhase('invalid'); return; }
      if (r.data?.view) setView(r.data.view);
      if (r.status === 200 && r.data?.checkout) { submitHostedCheckout(r.data.checkout); leaving = true; }
      else if (r.status === 429) setNote('busy');
      else if (r.status !== 200) setNote(r.data?.view ? 'closed' : 'unavailable');
      setDeclining(false);
      feedback.current?.focus();
    } catch { setNote('unavailable'); }
    finally { if (!leaving) { sending.current = false; setBusy(''); } }
  }

  const when = (iso: string) => new Intl.DateTimeFormat(LOCALES[language], { timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
  const ils = (n: number) => formatIls(n);
  const options: Choice[] = view?.card ? ['full', 'deposit', 'cash'] : ['cash'];
  const selected = choice && options.includes(choice) ? choice : options.length === 1 ? options[0] : null;
  const heading = phase === 'loading' ? t.loading : phase === 'invalid' ? t.invalid.title : phase === 'reopen' ? t.reopen.title
    : view?.state === 'choose' ? t.choose.title : view?.state === 'pending' ? t.pending.title : view?.state === 'review' ? t.review.title
      : view?.state === 'confirmed' ? t.confirmed.title : view?.state === 'balance_due' ? t.balance.title : view?.state === 'done' ? t.done.title
        : view?.state === 'released' ? t.released.title : t.cancelled.title;

  return <PaymentShell language={language}>
    <nav aria-label="Language" className="-mt-2 flex gap-3 text-sm">
      {(['he', 'ar', 'en'] as const).map(l => <button key={l} type="button" lang={l} onClick={() => setLanguage(l)} aria-pressed={l === language}
        className={l === language ? 'font-bold text-teal-900' : 'text-slate-600 underline'}>{NAMES[l]}</button>)}
    </nav>
    <div ref={feedback} tabIndex={-1} role="status" aria-live="polite" className="space-y-3 outline-none">
      <h1 id="payment-heading" className="text-2xl font-bold text-teal-950">{heading}</h1>
      {phase === 'invalid' && <p className="text-slate-700">{t.invalid.body}</p>}
      {phase === 'reopen' && <p className="text-slate-700">{t.reopen.body}</p>}
      {note && <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{note === 'busy' ? t.busy : note === 'closed' ? t.closed : t.unavailable}</p>}
      {phase === 'ready' && view && <>
        {view.state === 'choose' && <p className="text-slate-700">{t.choose.body}</p>}
        {view.state === 'pending' && <p className="text-slate-700">{t.pending.body}</p>}
        {view.state === 'review' && <p className="text-slate-700">{t.review.body}</p>}
        {view.state === 'released' && <p className="text-slate-700">{t.released.body}</p>}
        {view.state === 'cancelled' && <p className="text-slate-700">{t.cancelled.body}</p>}
        {view.starts_at && !['released', 'cancelled'].includes(view.state) && <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-xl bg-slate-50 p-4 text-sm">
          <dt className="text-slate-600">{t.details.child}</dt><dd className="font-semibold"><bdi>{view.patient}</bdi> · <bdi>{view.label}</bdi></dd>
          <dt className="text-slate-600">{t.details.therapist}</dt><dd className="font-semibold"><bdi>{view.therapist}</bdi></dd>
          <dt className="text-slate-600">{t.details.when}</dt><dd className="font-semibold"><bdi>{when(view.starts_at)}</bdi></dd>
          {view.duration ? <><dt className="text-slate-600">{t.details.duration}</dt><dd className="font-semibold">{view.duration} {t.details.minutes}</dd></> : null}
          <dt className="text-slate-600">{t.details.price}</dt><dd className="font-semibold"><bdi dir="ltr" className="tabular-nums">{ils(view.price)} ₪</bdi></dd>
        </dl>}
        {view.state === 'choose' && <p className="text-sm text-slate-700">{fill(t.choose.deadline, { when: when(view.deadline) })}</p>}
        {view.state === 'confirmed' && <>
          <p className="rounded-xl bg-teal-50 p-4 font-semibold text-teal-950">{view.manual ? t.confirmed.manual : view.method === 'cash' ? fill(t.confirmed.cash, { amount: ils(view.price) })
            : view.balance > 0 ? fill(t.confirmed.deposit, { amount: ils(view.paid), rest: ils(view.balance) }) : fill(t.confirmed.full, { amount: ils(view.paid) })}</p>
          <p className="text-sm text-slate-700">{t.confirmed.sent}</p>
        </>}
        {view.state === 'balance_due' && <p className="rounded-xl bg-teal-50 p-4 font-semibold text-teal-950">{fill(t.balance.body, { paid: ils(view.paid), amount: ils(view.balance) })}</p>}
        {view.state === 'done' && <p className="text-slate-700">{view.method === 'card' || view.balance <= 0 ? t.done.paid : t.done.cash}</p>}
      </>}
    </div>
    {phase === 'ready' && view?.state === 'choose' && !declining && <>
      <fieldset className="grid gap-2" disabled={!!busy}>
        <legend className="mb-2 font-semibold text-slate-900">{t.choose.legend}</legend>
        {options.map(o => {
          const title = o === 'full' ? t.choose.full : o === 'deposit' ? t.choose.deposit : t.choose.cash;
          const hint = o === 'full' ? fill(t.choose.fullHint, { amount: ils(view.price) })
            : o === 'deposit' ? fill(t.choose.depositHint, { amount: ils(view.deposit), rest: ils(view.price - view.deposit) }) : fill(t.choose.cashHint, { amount: ils(view.price) });
          return <label key={o} className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 ${selected === o ? 'border-teal-700 bg-teal-50' : 'border-slate-300 bg-white'}`}>
            <input type="radio" name="pay-choice" className="mt-1 h-5 w-5 shrink-0 accent-teal-700" checked={selected === o} onChange={() => setChoice(o)} />
            <span><span className="block font-semibold text-slate-900">{title}</span><span className="block text-sm text-slate-700">{hint}</span></span>
          </label>;
        })}
      </fieldset>
      <button type="button" className="btn-primary min-h-12 w-full" disabled={!selected || !!busy}
        onClick={() => selected && void act(selected === 'cash' ? { action: 'cash' } : { action: 'card', share: selected })}>
        {busy === 'card' ? t.choose.redirecting : busy === 'send' ? t.choose.sending : selected === 'cash' ? t.choose.confirmCash : t.choose.payCard}</button>
      {selected && selected !== 'cash' && <p className="text-sm text-slate-600">{t.choose.cardNotice}</p>}
      <button type="button" className="justify-self-start text-sm font-semibold text-slate-700 underline" disabled={!!busy} onClick={() => setDeclining(true)}>{t.choose.decline}</button>
    </>}
    {phase === 'ready' && view?.state === 'choose' && declining && <div className="grid gap-3 rounded-xl border border-slate-300 p-4">
      <p className="text-slate-800">{t.choose.declineAsk}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary min-h-12" disabled={!!busy} onClick={() => void act({ action: 'decline' })}>{busy ? t.choose.sending : t.choose.declineYes}</button>
        <button type="button" className="btn-ghost min-h-12" disabled={!!busy} onClick={() => setDeclining(false)}>{t.choose.declineNo}</button>
      </div>
    </div>}
    {phase === 'ready' && view?.state === 'balance_due' && (view.card
      ? <><button type="button" className="btn-primary min-h-12 w-full" disabled={!!busy} onClick={() => void act({ action: 'card', share: 'balance' })}>{busy ? t.choose.redirecting : t.balance.pay}</button>
        <p className="text-sm text-slate-600">{t.choose.cardNotice}</p></>
      : <p className="text-slate-700">{t.balance.noCard}</p>)}
    {phase === 'ready' && view?.state === 'pending' && <button type="button" className="btn-ghost min-h-12 w-full" onClick={() => { polls.current = 0; void load(); }}>{t.pending.refresh}</button>}
    <PaymentContact label={t.contact} />
  </PaymentShell>;
}
