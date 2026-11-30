'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { nationalIdSchema } from '@/lib/shared/national-id';
import { FUNDS, PAYMENT } from '@/lib/booking/payments';
import { FUND_LABELS, renewalCopy, type RenewalLanguage } from '@/lib/prescriptions/copy';
import { isStorableFile, shrinkImage } from '@/lib/shared/shrink-image';
import { MAX_SUMMARY_FILES, MAX_TOTAL_BYTES, RENEWAL_BASE, RENEWAL_MONTHS, RENEWAL_PRICE, type RenewalMonths } from '@/lib/prescriptions/pricing';
import { submitHostedCheckout } from '@/components/payments/hosted-checkout';
import { prescriptionCardCopy, prescriptionPaymentInProgress } from '@/components/payments/stage3-copy';
import { formatIls } from '@/components/payments/public-payment';

const WHATSAPP = 'https://wa.me/972544020043';
const field = 'mt-1 block w-full rounded-lg border border-slate-300 bg-white p-3 text-base focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/30';
const fileField = `${field} file:me-3 file:rounded-md file:border-0 file:bg-teal-50 file:px-3 file:py-2 file:font-semibold file:text-teal-900`;
type Method = '' | 'card' | 'bank' | 'bit';

export default function RenewalForm({ language, enabled, cardEnabled = false, initialMethod = '' }: {
  language: RenewalLanguage; enabled: boolean; cardEnabled?: boolean; initialMethod?: Method;
}) {
  const t = renewalCopy[language], funds = FUND_LABELS[language];
  const c = prescriptionCardCopy[language];
  const errors = { ...t.errors, ...c.errors };
  const requestId = useRef<string>('');
  const submitting = useRef(false);
  const handedOff = useRef(false);
  const summaryBox = useRef<HTMLElement>(null);
  const paymentFeedback = useRef<HTMLDivElement>(null);
  const [months, setMonths] = useState<RenewalMonths>(1);
  const [stage, setStage] = useState<'' | 'preparing' | 'sending' | 'redirecting'>('');
  const [error, setError] = useState<keyof typeof errors | ''>('');
  const [method, setMethod] = useState<Method>(initialMethod === 'card' && !cardEnabled ? '' : initialMethod);
  const [inProgress, setInProgress] = useState(false);
  const [needSummary, setNeedSummary] = useState(false);
  const [done, setDone] = useState('');
  const today = new Date().toISOString().slice(0, 10);
  const card = cardEnabled && method === 'card';

  function showPaymentUncertain() {
    setInProgress(true);
    requestAnimationFrame(() => paymentFeedback.current?.focus());
  }

  useEffect(() => {
    function restore(event: PageTransitionEvent) {
      if (!event.persisted || !handedOff.current) return;
      handedOff.current = false;
      submitting.current = false;
      setStage('');
      showPaymentUncertain();
    }
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget; if (submitting.current || !form.reportValidity()) return;
    const raw = new FormData(form);
    const paymentMethod = raw.get('method');
    const isCard = paymentMethod === 'card' && cardEnabled;
    if (!isCard && paymentMethod !== 'bank' && paymentMethod !== 'bit') return;
    const proof = raw.get('proof'), summaries = raw.getAll('summary').filter((f): f is File => f instanceof File && f.size > 0);
    if (!isCard && (!(proof instanceof File) || !proof.size)) { setError('invalid_file'); return; }
    if (summaries.length > MAX_SUMMARY_FILES) { setError('too_many'); return; }
    submitting.current = true;
    let leaving = false;
    let attempted = false;
    setError(''); setStage('preparing');
    try {
      const files = await Promise.all((isCard ? summaries : [proof as File, ...summaries]).map(shrinkImage));
      if (!files.every(isStorableFile)) { setError('invalid_file'); return; }
      if (files.reduce((n, f) => n + f.size, 0) > MAX_TOTAL_BYTES) { setError('too_large'); return; }
      requestId.current ||= crypto.randomUUID();
      const data = new FormData();
      for (const name of ['patientName', 'nationalId', 'birthDate', 'contactName', 'phone', 'fund', 'medication', 'note', 'method', 'website']) data.set(name, String(raw.get(name) ?? ''));
      data.set('id', requestId.current); data.set('months', String(months)); data.set('language', language); data.set('consent', raw.get('consent') === 'on' ? 'true' : 'false');
      if (!isCard) data.set('proof', files[0]);
      for (const f of files.slice(isCard ? 0 : 1)) data.append('summary', f);
      setStage('sending');
      attempted = true;
      const r = await fetch('/api/prescriptions', { method: 'POST', body: data, cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.received) {
        if (isCard) {
          setStage('redirecting');
          submitHostedCheckout(j.checkout);
          handedOff.current = true;
          leaving = true;
        } else setDone(String(j.reference).slice(0, 8).toUpperCase());
        return;
      }
      if (j.error === 'summary_required') { setNeedSummary(true); setTimeout(() => summaryBox.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50); return; }
      if (j.error === 'payment_in_progress' || (isCard && (j.error === 'unavailable' || (!j.error && r.status >= 500)))) {
        showPaymentUncertain();
        return;
      }
      if (j.error === 'duplicate') requestId.current = '';
      setError(r.status === 413 ? 'too_large' : typeof j.error === 'string' && Object.hasOwn(errors, j.error) ? j.error : 'unavailable');
    } catch {
      if (isCard && attempted) showPaymentUncertain();
      else setError(isCard ? 'card_failed' : 'unavailable');
    }
    finally { if (!leaving) { setStage(''); submitting.current = false; } }
  }

  const heading = (n: number, text: string) => <h2 className="flex items-center gap-3 text-xl font-bold text-teal-900"><span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-teal-700 text-base text-white" aria-hidden="true">{n}</span>{text}</h2>;
  const busy = stage !== '';
  return <div className="card mx-auto max-w-2xl" dir={language === 'en' ? 'ltr' : 'rtl'} lang={language}>
    <nav aria-label="Language" className="mb-3 flex gap-3 text-sm">{(['ar', 'he', 'en'] as const).map(l => <a key={l} href={`/prescription?lang=${l}`} aria-current={l === language ? 'page' : undefined} className={l === language ? 'font-bold text-teal-900' : 'text-teal-800 underline'}>{{ ar: 'العربية', he: 'עברית', en: 'English' }[l]}</a>)}</nav>
    <h1 className="text-3xl font-bold text-teal-800">{t.title}</h1>
    <p className="my-4 text-slate-800">{cardEnabled ? c.introCard : t.intro}</p>
    <p className="mb-6 rounded-lg border border-amber-300 bg-amber-50 p-4 font-semibold text-amber-950">{t.doctorNote}</p>
    {!enabled ? <p role="status" className="rounded-lg bg-amber-50 p-4">{t.errors.inactive}</p>
      : done ? <div role="status" className="rounded-lg border border-teal-200 bg-teal-50 p-5"><h2 className="text-2xl font-bold text-teal-900">{t.doneTitle}</h2><p className="my-3">{t.doneText}</p><p className="text-sm text-slate-700">{t.reference}: <code dir="ltr" className="font-bold">{done}</code></p></div>
      : inProgress ? <div ref={paymentFeedback} tabIndex={-1} role="status" className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-950">
        <p>{prescriptionPaymentInProgress[language]}</p>
      </div>
      : <form onSubmit={submit} className="space-y-8" noValidate={false}>
        <fieldset disabled={busy} className="space-y-8">
          <section className="space-y-3">{heading(1, t.stepPeriod)}
            <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label={t.stepPeriod}>{RENEWAL_MONTHS.map(m => <label key={m} className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl border-2 p-4 ${months === m ? 'border-teal-700 bg-teal-50' : 'border-slate-200 bg-white'}`}>
              <span className="flex items-center gap-3"><input type="radio" name="months" value={m} checked={months === m} onChange={() => setMonths(m)} className="h-5 w-5 accent-teal-700" /><span className="font-semibold">{m === 1 ? t.oneMonth : t.threeMonths}<small className="block font-normal text-slate-600"><span dir="ltr">{RENEWAL_BASE[m]}</span> {t.plusVat}</small></span></span>
              <b className="whitespace-nowrap text-xl text-teal-900" dir="ltr">{RENEWAL_PRICE[m]} {t.currency}</b>
            </label>)}</div>
            <p className="text-sm text-slate-600">{t.vatNote}</p>
          </section>

          <section className="space-y-4">{heading(2, t.stepPatient)}
            <label className="block">{t.patient}<input className={field} name="patientName" required minLength={2} maxLength={100} autoComplete="off" /></label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">{t.nationalId}<input className={field} name="nationalId" required type="text" inputMode="numeric" dir="ltr" minLength={9} maxLength={9} pattern="[0-9٠-٩۰-۹]{9}" autoComplete="off" onInput={e => e.currentTarget.setCustomValidity(nationalIdSchema.safeParse(e.currentTarget.value).success ? '' : t.idError)} /></label>
              <label className="block">{t.birth}<input className={field} name="birthDate" required type="date" min="1920-01-01" max={today} /></label>
            </div>
            <label className="block">{t.fund}<select className={field} name="fund" required defaultValue=""><option value="" disabled>—</option>{FUNDS.map(f => <option key={f} value={f}>{funds[f]}</option>)}</select></label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">{t.contact}<input className={field} name="contactName" required minLength={2} maxLength={100} autoComplete="name" /><small className="mt-1 block text-slate-600">{t.contactHint}</small></label>
              <label className="block">{t.phone}<input className={field} name="phone" required type="tel" dir="ltr" minLength={9} maxLength={20} autoComplete="tel" placeholder="05X-XXXXXXX" /></label>
            </div>
          </section>

          <section className="space-y-4">{heading(3, t.stepTreatment)}
            <label className="block">{t.medication}<input className={field} name="medication" required minLength={2} maxLength={200} autoComplete="off" /><small className="mt-1 block text-slate-600">{t.medicationHint}</small></label>
            <label className="block">{t.note}<textarea className={field} name="note" rows={3} maxLength={500} /></label>
          </section>

          <section ref={summaryBox} className={`space-y-3 rounded-xl ${needSummary ? 'border-2 border-red-400 bg-red-50 p-4' : ''}`}>{heading(4, t.stepSummary)}
            {needSummary ? <p role="alert" className="font-semibold text-red-800">{t.summaryRequired}</p> : <p className="text-slate-700">{t.summaryIntro}</p>}
            {card && <p className="text-sm text-slate-600">{c.cardSummaryStill}</p>}
            <label className="block">{t.summary}<input className={fileField} name="summary" type="file" multiple accept="image/*,application/pdf" required={needSummary} /></label>
          </section>

          <section className="space-y-4">{heading(5, t.stepPayment)}
            <p className="text-slate-700">{cardEnabled ? c.payIntroCard : t.payIntro}</p>
            {cardEnabled && <fieldset>
              <legend className="sr-only">{c.payIntroCard}</legend>
              <div className="grid gap-2 sm:grid-cols-3">{(['card', 'bank', 'bit'] as const).map(m => <label key={m} className={`flex min-h-12 cursor-pointer items-center gap-2 rounded-xl border p-3 ${method === m ? 'border-teal-700 bg-teal-50' : 'border-slate-200'}`}>
                <input type="radio" name="method" value={m} required checked={method === m} onChange={() => { setMethod(m); setError(''); }} className="h-5 w-5 shrink-0 accent-teal-700" />
                <span>{m === 'card' ? c.card : m === 'bank' ? t.bank : t.bit}</span>
              </label>)}</div>
            </fieldset>}
            {card ? <p className="rounded-xl border border-teal-200 bg-teal-50 p-4 text-teal-950">{c.cardHint}</p> : (!cardEnabled || method) && <div className="grid gap-3 sm:grid-cols-2">
              {(!cardEnabled || method === 'bank') && <div className="rounded-lg border border-slate-200 bg-slate-50 p-4"><strong className="block text-teal-900">{t.bank}</strong>{t.bankAccount}: <b dir="ltr">{PAYMENT.bankAccount}</b><br />{t.beneficiary}: {t.institute}</div>}
              {(!cardEnabled || method === 'bit') && <div className="rounded-lg border border-slate-200 bg-slate-50 p-4"><strong className="block text-teal-900">{t.bit}</strong>{t.bitTo}: <b dir="ltr">{PAYMENT.bit}</b></div>}
            </div>}
            {card ? <p className="rounded-lg bg-teal-700 px-4 py-3 text-lg font-bold text-white">{c.cardAmount.split('{amount}')[0]}<bdi dir="ltr">{formatIls(RENEWAL_PRICE[months])}</bdi>{c.cardAmount.split('{amount}')[1]}</p>
              : <p className="flex items-center justify-between rounded-lg bg-teal-700 px-4 py-3 text-lg font-bold text-white"><span>{t.total}</span><span dir="ltr">{RENEWAL_PRICE[months]} {t.currency}</span></p>}
            {!cardEnabled && <fieldset><legend className="mb-1">{t.method}</legend><div className="flex flex-wrap gap-5">{(['bank', 'bit'] as const).map(m => <label key={m} className="flex items-center gap-2 py-2"><input type="radio" name="method" value={m} required checked={method === m} onChange={() => setMethod(m)} className="h-5 w-5 accent-teal-700" />{m === 'bank' ? t.bank : t.bit}</label>)}</div></fieldset>}
            {!card && (!cardEnabled || method) && <label className="block">{t.proof}<input className={fileField} name="proof" type="file" required accept="image/*,application/pdf" /></label>}
          </section>

          <label className="flex items-start gap-3"><input name="consent" type="checkbox" required className="mt-1 h-5 w-5 shrink-0 accent-teal-700" /><span>{t.consent}</span></label>
          <input name="website" type="text" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" defaultValue="" />
        </fieldset>
        {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 font-semibold text-red-800">{errors[error]}</p>}
        <button disabled={busy} className="btn-primary w-full text-lg" type="submit">{stage === 'redirecting' ? c.cardRedirecting : stage === 'preparing' ? t.preparing : stage === 'sending' ? t.sending : card ? c.cardSubmit : t.submit}</button>
      </form>}
    <a className="mt-6 block text-teal-800 underline" href={WHATSAPP} target="_blank" rel="noopener noreferrer">{t.contactUs}</a>
  </div>;
}
