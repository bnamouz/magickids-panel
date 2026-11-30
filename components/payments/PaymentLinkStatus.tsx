'use client';

import { useEffect, useRef, useState } from 'react';
import PaymentShell from './PaymentShell';
import { publicPaymentCopy } from './payment-link-copy';
import { paySelfService } from './parent-checkout-copy';
import { paymentView, type PayLanguage, type PayView } from './public-payment';
import PaymentContact from './PaymentContact';
import { clearParentAttempt, readParentAttempt } from './parent-checkout-attempt';

const POLL_MS = 4_500;
const MAX_CHECKS = 18;

export default function PaymentLinkStatus({ initialLanguage, expectParent = false }: { initialLanguage: PayLanguage; expectParent?: boolean }) {
  const [view, setView] = useState<PayView | null>(null);
  const [revision, setRevision] = useState(0);
  const [checking, setChecking] = useState(true);
  const [paidKey, setPaidKey] = useState<string | null>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  const language = view?.language ?? initialLanguage;
  const t = publicPaymentCopy[language];
  const parent = paySelfService[language];
  useEffect(() => {
    const active = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let checks = 0;
    async function poll() {
      checks++;
      let current: PayView;
      let verifiedKey: string | null = null;
      const attempt = readParentAttempt();
      const key = attempt && attempt !== 'unavailable' ? attempt.key : null;
      try {
        const response = await fetch(`/api/payment-links/status?lang=${initialLanguage}`, {
          cache: 'no-store', credentials: 'same-origin', signal: active.signal,
          ...(key ? { headers: { 'X-MK-Parent-Checkout': key } } : {}),
        });
        const payload = response.ok ? await response.json().catch(() => null) : null;
        current = paymentView(payload, initialLanguage);
        const matches = !!key && current.kind === 'parent' && payload?.matchesParentCheckout === true;
        if (key && !matches && (expectParent || current.kind === 'parent')) {
          current = { ...paymentView(null, initialLanguage), kind: 'parent' };
        } else if (expectParent && current.kind !== 'parent') {
          current = { ...paymentView(null, initialLanguage), kind: 'parent' };
        }
        if (matches && current.status === 'paid') verifiedKey = key;
      } catch {
        current = { ...paymentView(null, initialLanguage), kind: expectParent ? 'parent' : 'link' };
      }
      if (active.signal.aborted) return;
      setView(current);
      setPaidKey(verifiedKey);
      setChecking(false);
      if (current.status === 'pending' && checks < MAX_CHECKS) timer = setTimeout(poll, POLL_MS);
    }
    void poll();
    return () => {
      active.abort();
      clearTimeout(timer);
    };
  }, [expectParent, initialLanguage, revision]);
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setPaidKey(null);
      setChecking(true);
      setRevision(n => n + 1);
    };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);
  useEffect(() => {
    if (!checking && moveFocus.current) {
      moveFocus.current = false;
      feedback.current?.focus();
    }
  }, [checking]);

  const rx = view?.kind === 'prescription';
  const content = !view ? t.loading
    : view.kind === 'parent' ? (view.status === 'paid' ? { title: parent.paidTitle, body: parent.paidText }
      : view.status === 'pending' || view.status === 'open' ? { title: parent.pendingTitle, body: parent.pendingText }
      : view.status === 'failed' ? { title: parent.declinedTitle, body: parent.declinedText }
      : { title: parent.unknownTitle, body: parent.unknownText })
    : rx && view.status === 'paid' ? t.prescriptionPaid
    : rx && view.status === 'failed' ? t.prescriptionFailed
    : rx && view.status === 'pending' ? t.prescriptionPending
    : rx && view.status === 'review' ? t.prescriptionReview
    : t.stages[view.status];
  return <PaymentShell language={language}>
    <div ref={feedback} tabIndex={-1} role="status" aria-live="polite" className="space-y-3">
      <h1 id="payment-heading" className="text-2xl font-bold text-teal-950">{content.title}</h1>
      {content.body && <p className="text-slate-700">{content.body}</p>}
    </div>
    {view && ['open', 'pending', 'unavailable', 'review'].includes(view.status) && <button type="button" className="btn-ghost min-h-12" disabled={checking} onClick={() => {
      moveFocus.current = true;
      setChecking(true);
      setRevision(n => n + 1);
    }}>{checking ? t.loading.title : t.refresh}</button>}
    {paidKey && !checking && <div className="space-y-2">
      <p className="text-sm text-slate-700">{parent.newSeparateHelp}</p>
      <button type="button" className="btn-ghost min-h-12" onClick={() => {
        setPaidKey(null);
        if (clearParentAttempt(paidKey)) location.assign(`/pay?lang=${language}`);
      }}>{parent.newSeparate}</button>
    </div>}
    <PaymentContact label={t.contact} />
  </PaymentShell>;
}
