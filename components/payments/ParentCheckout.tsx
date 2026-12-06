'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import PaymentShell from './PaymentShell';
import { submitHostedCheckout } from './hosted-checkout';
import { paySelfService } from './parent-checkout-copy';
import { formatIls, type PayLanguage } from './public-payment';
import { publicPaymentCopy } from './payment-link-copy';
import PaymentContact from './PaymentContact';
import { readMoxoPayPrefill, type MoxoPayPrefill } from './moxo-pay-prefill';
import { clearParentAttempt, markParentHandoff, readParentAttempt, startParentAttempt } from './parent-checkout-attempt';

const categories = ['home_moxo', 'clinic_moxo', 'clinic_moxo_first', 'therapy', 'class', 'home_visit_phone', 'abroad', 'other'] as const;
type Category = typeof categories[number];
type Choice = Category | 'adhd' | 'rx';
/** The amount of these types is fixed by the server (₪944, or ₪472 for the first MOXO stage alone); the form never sends one. */
const fixedPrice = (category: string) => category === 'home_moxo' || category === 'clinic_moxo' || category === 'clinic_moxo_first';
/** Opened from the MOXO request form: the details just entered there are filled in. */
const fromMoxoRequest = (category: string) => category === 'clinic_moxo' || category === 'clinic_moxo_first';
type Feedback = 'invalid' | 'amount' | 'rate_limited' | 'already_started' | 'storage';
const choices = [...categories, 'adhd', 'rx'] as const;
const languages = { he: 'עברית', ar: 'العربية', en: 'English' } as const;
const field = 'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-slate-400 bg-white px-3 py-2 text-base text-slate-950 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/30';

function asciiDigits(input: string) {
  return input.replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x06f0)).replace(/٫/g, '.');
}
function validAmount(input: string) {
  return /^[0-9]{1,4}(?:\.[0-9]{1,2})?$/.test(input) && Number(input) >= 1 && Number(input) <= 5000;
}

export default function ParentCheckout({ enabled, language: initialLanguage, initialService }: { enabled: boolean; language: PayLanguage; initialService?: 'therapy' | 'clinic_moxo' | 'clinic_moxo_first' }) {
  const [language, setLanguage] = useState(initialLanguage);
  const [choice, setChoice] = useState<Choice | ''>(initialService ?? '');
  const [phase, setPhase] = useState<'loading' | 'ready' | 'sending' | 'redirecting' | 'closed'>('loading');
  const [feedback, setFeedback] = useState<Feedback | ''>('');
  const [statusAvailable, setStatusAvailable] = useState(false);
  const [manualAmount, setManualAmount] = useState('');
  const [prefill, setPrefill] = useState<MoxoPayPrefill>({});
  const submitted = useRef(false);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const t = paySelfService[language];
  const p = publicPaymentCopy[language];
  const busy = phase === 'sending' || phase === 'redirecting';
  const separateFlow = choice === 'adhd' || choice === 'rx';
  const category = separateFlow ? '' : choice;
  const amountEntered = asciiDigits(manualAmount.trim());
  const [amountBefore, amountAfter] = t.amountLine.split('{amount}');

  function restoreAttempt() {
    const pending = readParentAttempt();
    submitted.current = !!pending;
    setStatusAvailable(!!pending && pending !== 'unavailable' && pending.handoff);
    setFeedback(pending === 'unavailable' ? 'storage' : pending ? 'already_started' : '');
    setPhase(pending ? 'closed' : 'ready');
  }
  useEffect(() => {
    if (!enabled) return;
    if (initialService && fromMoxoRequest(initialService)) setPrefill(readMoxoPayPrefill());
    restoreAttempt();
    const restore = (event: PageTransitionEvent) => { if (event.persisted) restoreAttempt(); };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, [enabled]);
  useEffect(() => { if (feedback) feedbackRef.current?.focus(); }, [feedback, phase]);

  function changeLanguage(next: PayLanguage) {
    setLanguage(next);
    const url = new URL(location.href);
    url.searchParams.set('lang', next);
    history.replaceState(history.state, '', url.pathname + url.search);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!enabled || !category || phase !== 'ready' || submitted.current || !event.currentTarget.reportValidity()) return;
    const form = new FormData(event.currentTarget);
    const get = (key: string) => String(form.get(key) ?? '').trim();
    const name = get('name'), childName = get('childName');
    const paymentPhone = asciiDigits(get('phone'));
    const amount = asciiDigits(get('amount'));
    if (name.length < 2 || childName.length < 2 || !paymentPhone || form.get('consent') !== 'on') {
      setFeedback('invalid');
      return;
    }
    if (!fixedPrice(category) && !validAmount(amount)) { setFeedback('amount'); return; }
    const data = { category, ...(fixedPrice(category) ? {} : { amount }),
      name, childName, phone: paymentPhone, language, consent: true, website: String(form.get('website') ?? '') };
    let attempt;
    try { attempt = startParentAttempt(crypto.randomUUID()); }
    catch { /* No safe operation marker means no checkout. */ }
    if (!attempt) {
      restoreAttempt();
      if (readParentAttempt() === null) {
        setFeedback('storage');
        setPhase('closed');
      }
      return;
    }
    submitted.current = true;
    setFeedback('');
    setPhase('sending');

    try {
      const r = await fetch('/api/payment-links/parent', {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, idempotencyKey: attempt.key }),
      });
      const result = await r.json().catch(() => null);
      if (r.ok && result?.checkout) {
        if (result.statusAvailable !== true || !markParentHandoff(attempt.key)) throw Error('checkout_marker_unavailable');
        setStatusAvailable(true);
        setPhase('redirecting');
        submitHostedCheckout(result.checkout);
        return;
      }
      if ((r.status === 400 && result?.error === 'invalid') || (r.status === 429 && result?.error === 'rate_limited')) {
        if (!clearParentAttempt(attempt.key)) throw Error('checkout_marker_unavailable');
        setFeedback(result.error);
        setPhase('ready');
        submitted.current = false;
        return;
      }
      setFeedback('already_started');
      setPhase('closed');
    } catch {
      setFeedback('already_started');
      setPhase('closed');
    }
  }

  return <PaymentShell language={language}>
    <nav className="flex flex-wrap gap-1" aria-label={t.languageNav}>
      {Object.entries(languages).map(([code, label]) => <button key={code} type="button" lang={code} dir="auto"
        disabled={busy} aria-pressed={code === language} onClick={() => changeLanguage(code as PayLanguage)}
        className={`min-h-11 rounded-md px-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 ${code === language ? 'bg-teal-50 font-bold text-teal-950' : 'text-teal-800 underline'}`}>{label}</button>)}
    </nav>
    <h1 id="payment-heading" className="text-2xl font-bold text-teal-950">{t.title}</h1>
    <p className="text-slate-700">{t.intro}</p>
    <p className="rounded-lg bg-teal-50 p-3 text-sm text-teal-950">{t.scope}</p>
    {!enabled && <p role="status" className="rounded-lg bg-amber-50 p-3 text-amber-950">{t.errors.disabled}</p>}
    {feedback && <div ref={feedbackRef} tabIndex={-1} role={feedback === 'already_started' && statusAvailable ? 'status' : 'alert'} className="space-y-1 rounded-lg bg-amber-50 p-3 text-amber-950">
      {feedback === 'already_started'
        ? <><h2 className="font-semibold">{statusAvailable ? t.pendingTitle : t.unknownTitle}</h2><p>{statusAvailable ? t.pendingText : t.unknownText}</p></>
        : t.errors[feedback]}
    </div>}
    {phase === 'closed' && statusAvailable && <a className="btn-ghost min-h-11" href={`/pay/status?lang=${language}&from=parent`}>{p.checkStatus}</a>}
    {enabled && phase !== 'closed' && phase !== 'loading' && <form onSubmit={submit} className="space-y-4">
      <fieldset disabled={busy} className="grid min-w-0 gap-4">
        <label>{t.chooseType}
          <select required name="category" className={field} value={choice} onChange={e => {
            setChoice(e.currentTarget.value as Choice | '');
            setManualAmount('');
            setFeedback('');
          }}>
            <option value="" disabled>{t.chooseType}</option>
            {choices.map(code => <option key={code} value={code}>{t.types[code === 'home_moxo' ? 'moxo_home' : code]}</option>)}
          </select>
        </label>
        {separateFlow && <div className="space-y-3 rounded-lg bg-slate-50 p-3 text-slate-800">
          <p>{choice === 'adhd' ? t.adhdLink : t.rxLink}</p>
          <a className="btn-ghost min-h-11" href={choice === 'adhd' ? `/book/adhd?lang=${language}` : `/prescription?lang=${language}`}>{t.goToPage}</a>
        </div>}
        {fixedPrice(category) && <p className="rounded-lg bg-teal-50 p-3 font-semibold text-teal-950">{category === 'clinic_moxo_first' ? t.moxoFirstAmount : t.moxoAmount}</p>}
        {category && !fixedPrice(category) && <label>{t.agreedAmount}
          <input name="amount" type="text" inputMode="decimal" dir="ltr" autoComplete="off" required maxLength={7}
            value={manualAmount} onChange={e => setManualAmount(e.currentTarget.value)}
            aria-describedby="parent-amount-help" className={field} />
          <span id="parent-amount-help" className="mt-1 block text-sm text-slate-600">{t.agreedAmountHelp}</span>
        </label>}
        {category && <>
        <label>{t.payerName}<input name="name" autoComplete="name" required minLength={2} maxLength={100} className={field} defaultValue={fromMoxoRequest(category) ? prefill.name : undefined} /></label>
        <label>{t.childName}<input name="childName" autoComplete="off" required minLength={2} maxLength={100} className={field} aria-describedby="parent-child-help" defaultValue={fromMoxoRequest(category) ? prefill.childName : undefined} />
          <span id="parent-child-help" className="mt-1 block text-sm text-slate-600">{t.childNameHelp}</span>
        </label>
        <label>{t.phone}<input name="phone" type="tel" inputMode="tel" dir="ltr" autoComplete="tel" required minLength={7} maxLength={22} className={field} defaultValue={fromMoxoRequest(category) ? prefill.phone : undefined} /></label>
        <label className="flex items-start gap-3">
          <input name="consent" type="checkbox" required className="mt-1 h-5 w-5 shrink-0 accent-teal-700" />
          <span className="text-sm text-slate-700">{t.consent}</span>
        </label>
        <input name="website" type="text" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" defaultValue="" />
        <p className="text-sm text-slate-600">{p.notice}</p>
        {!fixedPrice(category) && validAmount(amountEntered) && <p className="rounded-lg bg-teal-50 p-3 font-semibold text-teal-950">
          {amountBefore}<bdi dir="ltr">{formatIls(Number(amountEntered))}</bdi>{amountAfter}
        </p>}
        </>}
      </fieldset>
      {category && <button type="submit" className="btn-primary min-h-12 w-full" disabled={busy}>
        {phase === 'redirecting' ? t.redirecting : phase === 'sending' ? p.loading.title : t.submit}
      </button>}
    </form>}
    {!enabled && <div className="flex flex-wrap gap-x-4 gap-y-2 border-t border-slate-200 pt-3">
      <a className="inline-flex min-h-11 items-center text-sm font-semibold text-teal-800 underline" href={`/book/adhd?lang=${language}`}>{t.types.adhd}</a>
      <a className="inline-flex min-h-11 items-center text-sm font-semibold text-teal-800 underline" href={`/prescription?lang=${language}`}>{t.types.rx}</a>
    </div>}
    <PaymentContact label={t.contact} />
  </PaymentShell>;
}
