'use client';

import { useEffect, useState } from 'react';
import { type BookingLanguage } from '@/lib/booking/copy';
import { cardPaymentCopy, paymentCopy } from '@/lib/booking/payment-copy';
import styles from './booking.module.css';

type PaymentState =
  | { status: 'checking' | 'pending' | 'unknown' }
  | { status: 'failed'; followup: boolean }
  | { status: 'paid'; assessment: boolean; notified: boolean };
const MAX_CHECKS = 25;
const INTERVAL_MS = 4500;
const POLL_LIMIT_MS = 120_000;
const SECRETARY_PHONE = '054-402-0043';
const telephoneText = (text: string) => text.split(SECRETARY_PHONE).map((part, index) =>
  index === 0 ? part : <span key={index}><bdi dir="ltr">{SECRETARY_PHONE}</bdi>{part}</span>);

export default function CardPaymentStatus({ language, reference }: { language: BookingLanguage; reference: string | null }) {
  const c = cardPaymentCopy[language];
  const p = paymentCopy[language];
  const [state, setState] = useState<PaymentState>({ status: reference ? 'checking' : 'unknown' });
  const booking = `/book/adhd?lang=${language}${state.status === 'failed' && state.followup ? '&visitType=followup' : ''}`;
  useEffect(() => {
    if (!reference) return;
    let cancelled = false;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let checks = 0;
    const stopAt = Date.now() + POLL_LIMIT_MS;
    async function poll() {
      checks++;
      request = new AbortController();
      const timeout = setTimeout(() => request?.abort(), 4500);
      try {
        const response = await fetch(`/api/booking/adhd/payment/card/status?ref=${encodeURIComponent(reference!)}`, {
          cache: 'no-store', signal: request.signal,
        });
        if (response.status === 400 || response.status === 404) {
          if (!cancelled) setState({ status: 'unknown' });
          return;
        }
        const result = response.ok ? await response.json() : null;
        if (cancelled) return;
        if (result?.status === 'paid') {
          setState({ status: 'paid', assessment: result.visitType === 'assessment', notified: result.notified === true });
          return;
        }
        if (result?.status === 'failed') { setState({ status: 'failed', followup: result.visitType === 'followup' }); return; }
      } catch { /* Keep checking; a network error is not a failed charge. */ }
      finally { clearTimeout(timeout); }
      if (cancelled) return;
      const remaining = stopAt - Date.now();
      if (checks >= MAX_CHECKS || remaining <= 0) setState({ status: 'pending' });
      else timer = setTimeout(poll, Math.min(INTERVAL_MS, remaining));
    }
    void poll();
    return () => { cancelled = true; request?.abort(); clearTimeout(timer); };
  }, [reference]);

  const status = state.status;
  const content = {
    checking: [c.cardCheckingTitle, c.cardCheckingText],
    pending: [c.cardPendingTitle, c.cardPendingText],
    paid: [c.cardPaidTitle, state.status === 'paid' && state.notified ? c.cardPaidText : c.cardPaidTextNotifyPending],
    failed: [c.cardFailedTitle, c.cardFailedText],
    unknown: [c.cardUnknownTitle, c.cardUnknownText],
  }[status];
  return <div className={styles.page} dir={language === 'en' ? 'ltr' : 'rtl'} lang={language}>
    <main className={styles.cardStatus}>
      <section className={styles.panel} aria-labelledby="payment-status-title">
        <div className={styles.confirmation}>
          <div role="status" aria-live="polite" aria-atomic="true">
            <span className={styles.check} data-tone={status === 'failed' || status === 'unknown' ? 'error' : status === 'paid' ? 'success' : 'warn'} aria-hidden="true">
              {status === 'paid' ? '✓' : status === 'checking' || status === 'pending' ? '…' : '!'}
            </span>
            <h1 id="payment-status-title">{content[0]}</h1>
            <p>{telephoneText(content[1])}</p>
          </div>
          {state.status === 'paid' && state.assessment && <>
            <p className={styles.fundNote}>{c.cardIntakeNeeded}</p>
            <a className={styles.primary} href={`/register?lang=${language}`}>{p.openFile}</a>
          </>}
          {(status === 'paid' || status === 'failed' || status === 'unknown') && <div className={styles.statusActions}>
            {status === 'failed' && <>
              <a className={styles.primary} href={`${booking}&method=card`}>{c.cardRetry}</a>
              <a href={`${booking}&method=bank`}>{c.cardOtherMethod}</a>
            </>}
            <a href="https://wa.me/972544020043">{c.cardContact} <bdi dir="ltr">{SECRETARY_PHONE}</bdi></a>
          </div>}
        </div>
      </section>
    </main>
  </div>;
}
