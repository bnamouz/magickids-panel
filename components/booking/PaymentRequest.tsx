'use client';
import { track } from '@/lib/analytics/client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { BookingLanguage } from '@/lib/booking/copy';
import { cardPaymentCopy, paymentCopy } from '@/lib/booking/payment-copy';
import { FOLLOWUP_PRICE, PAYMENT, PRICES, moxoPrice as moxoPriceFor, withVat, type MoxoStages } from '@/lib/booking/payments';
import styles from './booking.module.css';

export type CardPrices = { assessment: number; assessmentMoxo: number; assessmentMoxoFirst: number; followup: number | null };
type PaymentMethod = 'card' | 'bank' | 'bit';
type Props = { language: BookingLanguage; visitType: 'assessment' | 'followup'; fund: 'clalit' | 'meuhedet' | 'leumit' | 'private'; labels: { child: string; patientId: string; parent: string; phone: string; institute: string }; cardEnabled?: boolean; cardPrices?: CardPrices | null; initialMethod?: PaymentMethod | null };
const fmt = (n: number) => n.toLocaleString('en-US');
const UPAY_ACTION = 'https://app.upay.co.il/API6/clientsecure/redirectpage.php';

function submitHostedPayment(result: unknown) {
  if (!result || typeof result !== 'object') throw new Error('invalid_checkout_response');
  const { action, fields, reference } = result as Record<string, unknown>;
  if (typeof action !== 'string' || new URL(action).href !== UPAY_ACTION || typeof reference !== 'string' || !/^MK-[A-Z2-7]{10}$/.test(reference) ||
    !fields || typeof fields !== 'object' || Array.isArray(fields) || !Object.keys(fields).length) throw new Error('invalid_checkout_response');
  const form = document.createElement('form');
  form.hidden = true;
  for (const [name, value] of Object.entries(fields)) {
    if (!/^[a-z]+$/.test(name) || typeof value !== 'string') throw new Error('invalid_checkout_response');
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.append(input);
  }
  form.setAttribute('method', 'POST');
  form.setAttribute('action', UPAY_ACTION);
  form.setAttribute('target', '_top');
  document.body.append(form);
  try { HTMLFormElement.prototype.submit.call(form); }
  finally { form.remove(); }
}

/** Non-Maccabi ADHD visits: show the fee and payment options, then collect the payment confirmation. */
export default function PaymentRequest({ language, visitType, fund, labels, cardEnabled = false, cardPrices, initialMethod = null }: Props) {
  const p = paymentCopy[language];
  const c = cardPaymentCopy[language];
  // MOXO is optional: none, both stages, or the first stage alone.
  const [moxoChoice, setMoxoChoice] = useState<'none' | MoxoStages>('none');
  const moxo = moxoChoice !== 'none';
  const [method, setMethod] = useState<PaymentMethod | null>(initialMethod);
  const [sending, setSending] = useState(false), [error, setError] = useState(''), [done, setDone] = useState('');
  const busy = useRef(false);
  const hosted = useRef(false);
  const cardRequest = useRef<AbortController | null>(null);
  const enabled = cardEnabled && !!cardPrices && (visitType !== 'followup' || cardPrices.followup !== null);
  const card = enabled && method === 'card';
  const assessment = enabled ? cardPrices.assessment : withVat(PRICES.assessment);
  const moxoPrice = !moxo ? 0 : enabled ? (moxoChoice === 'first' ? cardPrices.assessmentMoxoFirst : cardPrices.assessmentMoxo) - cardPrices.assessment : moxoPriceFor(moxoChoice);
  const followup = enabled ? cardPrices.followup : FOLLOWUP_PRICE === null ? null : withVat(FOLLOWUP_PRICE);
  const total = assessment + moxoPrice;
  const charge = visitType === 'assessment' ? total : followup;
  const cardError = error === 'rate_limited' ? c.errors.card_rate_limited : error === 'card_unavailable' ? c.errors.card_unavailable : c.errors.card_failed;
  useEffect(() => {
    const reset = (event: PageTransitionEvent) => {
      if (event.persisted && hosted.current) {
        hosted.current = false;
        busy.current = false;
        setSending(false);
      }
    };
    window.addEventListener('pageshow', reset);
    return () => {
      window.removeEventListener('pageshow', reset);
      cardRequest.current?.abort();
    };
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget; if (busy.current || !form.reportValidity()) return;
    const data = new FormData(form);
    if (enabled && !method) return;
    if (card) {
      if (data.get('consent') !== 'on') return;
      const text = (key: string) => String(data.get(key) ?? '').trim();
      const request = new AbortController();
      cardRequest.current = request;
      busy.current = true;
      setSending(true); setError('');
      try {
        const r = await fetch('/api/booking/adhd/payment/card', {
          method: 'POST', cache: 'no-store', signal: request.signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            visitType, fund, moxo: visitType === 'assessment' && moxo, ...(visitType === 'assessment' && moxo ? { moxoStages: moxoChoice } : {}),
            childName: text('childName'), childId: text('childId'), parentName: text('parentName'),
            phone: text('phone'), language, consent: true, website: text('website'),
          }),
        });
        const j = await r.json().catch(() => ({}));
        if (request.signal.aborted) return;
        if (!r.ok) { setError(typeof j.error === 'string' ? j.error : 'unavailable'); return; }
        submitHostedPayment(j);
        hosted.current = true;
      } catch { if (!request.signal.aborted) setError('unavailable'); }
      finally {
        cardRequest.current = null;
        if (!request.signal.aborted && !hosted.current) { busy.current = false; setSending(false); }
      }
      return;
    }
    const file = data.get('proof');
    if (!(file instanceof File) || !file.size) { setError('invalid_proof'); return; }
    if (file.size > 5 * 1024 * 1024) { setError('too_large'); return; }
    data.set('visitType', visitType); data.set('fund', fund); data.set('moxo', String(visitType === 'assessment' && moxo)); if (visitType === 'assessment' && moxo) data.set('moxoStages', moxoChoice); data.set('language', language);
    if (enabled && method) data.set('method', method);
    data.set('consent', data.get('consent') === 'on' ? 'true' : 'false');
    busy.current = true;
    setSending(true); setError('');
    try {
      const r = await fetch('/api/booking/adhd/payment', { method: 'POST', body: data, cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.received) { setDone(j.reference); track('step', `payment_${visitType}`); return; }
      setError(j.error || 'unavailable');
    } catch { setError('unavailable'); }
    finally { busy.current = false; setSending(false); }
  }

  const tablePrice = (amount: number) => enabled
    ? <bdi dir="ltr">{language === 'en' ? `${p.currency}${fmt(amount)}` : `${fmt(amount)} ${p.currency}`}</bdi>
    : <>{fmt(amount)} {p.currency}</>;
  const cardAmount = charge !== null && c.cardAmount.split('{amount}');

  if (done) return <div className={styles.confirmation} role="status"><span className={styles.check} aria-hidden="true">✓</span><h2>{p.received}</h2><p>{p.receivedText}</p>{visitType === 'assessment' && <><p className={styles.fundNote}>{p.intakeNeeded}</p><a className={styles.primary} href="/register">{p.openFile}</a></>}<div className={styles.receipt}><small>{p.funds[fund]}</small><code dir="ltr">{done}</code></div></div>;
  return <div>
    <h3 className={styles.step}><span>₪</span>{p.paidTitle}</h3>
    <p className={styles.muted}>{enabled ? c.cardPaidIntro : p.paidIntro}</p>
    {visitType === 'assessment' && <p className={styles.fundNote}>{enabled ? c.cardIntakeNeeded : p.intakeNeeded} <a className={enabled ? styles.paymentIntakeLink : undefined} href={enabled ? `/register?lang=${language}` : '/register'}>{p.openFile}</a></p>}
    {visitType === 'assessment' ? <>
      <table className={styles.priceTable}><tbody>
        <tr><td>{p.priceAssessment}</td><td>{tablePrice(assessment)}</td></tr>
        <tr><td><fieldset className={styles.moxoStages} disabled={sending}>
          <legend>{p.priceMoxo}<small>{p.moxoOptional}</small></legend>
          {(['none', 'both', 'first'] as const).map(option => <label key={option}>
            <input type="radio" name="moxo-choice" checked={moxoChoice === option} onChange={() => setMoxoChoice(option)} />
            <span>{option === 'none' ? p.moxoNone : option === 'both' ? p.moxoBoth : p.moxoFirst}</span>
          </label>)}
        </fieldset></td><td>{moxo ? tablePrice(moxoPrice) : '—'}</td></tr>
        <tr className={styles.total}><td>{p.total}</td><td>{tablePrice(total)}</td></tr>
      </tbody></table>
      <p className={styles.muted}>{p.vatNote}</p>
    </> : followup !== null ? <>
      <table className={styles.priceTable}><tbody>
        <tr className={styles.total}><td>{p.priceFollowup}</td><td>{tablePrice(followup)}</td></tr>
      </tbody></table>
      <p className={styles.muted}>{p.vatNote}</p>
    </> : <p className={styles.fundNote}>{p.followupPrice}</p>}
    <h3 className={styles.step} id={enabled ? 'adhd-payment-methods' : undefined}><span>1</span>{enabled ? c.cardChooseMethod : p.methods}</h3>
    {enabled ? <>
      <fieldset className={styles.payChoices} aria-labelledby="adhd-payment-methods" disabled={sending}>
        {(['card', 'bank', 'bit'] as const).map(option => <label key={option}>
          <input type="radio" name="payment-option" checked={method === option} onChange={() => { setMethod(option); setError(''); }} />
          <span>{option === 'card' ? c.card : p[option]}</span>
        </label>)}
      </fieldset>
      {card && <div className={styles.cardInfo}>
        {charge !== null && cardAmount && <p><strong>{cardAmount[0]}<bdi dir="ltr">{fmt(charge)}</bdi>{cardAmount[1]}</strong></p>}
        <p>{c.cardNoticeShortPlain}</p>
      </div>}
      {method === 'bank' && <div className={styles.methods}><div>{p.bankAccount}: <bdi dir="ltr">{PAYMENT.bankAccount}</bdi><br />{p.beneficiary}: {labels.institute}<p className={styles.muted}>{p.transferNote}</p></div></div>}
      {method === 'bit' && <div className={styles.methods}><div>{p.bitTo}: <bdi dir="ltr">{PAYMENT.bit}</bdi><p className={styles.muted}>{p.transferNote}</p></div></div>}
    </> : <><div className={styles.methods}>
      <div><strong>{p.bank}</strong>{p.bankAccount}: <b dir="ltr">{PAYMENT.bankAccount}</b>{p.beneficiary}: {labels.institute}</div>
      <div><strong>{p.bit}</strong>{p.bitTo}: <b dir="ltr">{PAYMENT.bit}</b></div>
    </div>
    <p className={styles.muted}>{p.transferNote} {p.cardSoon}</p></>}
    {(!enabled || method) && <form onSubmit={submit}>
      <h3 className={styles.step}><span>2</span>{card ? c.cardDetailsTitle : p.proof}</h3>
      <fieldset disabled={sending} className={styles.fields}>
        {!enabled && <div><span>{p.method}</span><div className={styles.radioRow}><label><input type="radio" name="method" value="bank" required />{p.bank}</label><label><input type="radio" name="method" value="bit" />{p.bit}</label></div></div>}
        {!card && <label>{p.proof}<input name="proof" type="file" accept="image/jpeg,image/png,application/pdf" required /></label>}
        <label>{labels.child}<input name="childName" required minLength={2} maxLength={100} autoComplete="off" /></label>
        <label>{labels.patientId}<input name="childId" inputMode="numeric" dir="ltr" required minLength={9} maxLength={9} pattern="[0-9]{9}" autoComplete="off" /></label>
        <label>{labels.parent}<input name="parentName" required minLength={2} maxLength={100} autoComplete="name" /></label>
        <label>{labels.phone}<input name="phone" type="tel" dir="ltr" required minLength={7} maxLength={25} autoComplete="tel" /></label>
        <div className={styles.honeypot} aria-hidden="true"><label>Website<input name="website" tabIndex={-1} autoComplete="off" defaultValue="" /></label></div>
        <label className={styles.consent}><input key={card ? 'card' : 'proof'} type="checkbox" name="consent" required /><span>{card ? c.cardConsent : p.consent}</span></label>
      </fieldset>
      {error && <p role="alert" className={styles.error}>{card ? cardError : p.errors[error] ?? ( (language === 'en' ? 'Could not send right now. Please try again or contact the secretary.' : language === 'ar' ? 'تعذّر الإرسال حاليًا. حاولوا مرة أخرى أو تواصلوا مع السكرتارية.' : 'לא ניתן לשלוח כרגע. נסו שוב או פנו למזכירות.'))}</p>}
      <button type="submit" disabled={sending} className={styles.primary}>{card ? sending ? c.cardRedirecting : c.cardSubmit : sending ? p.sending : p.submit}</button>
    </form>}
  </div>;
}
