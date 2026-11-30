'use client';

import { useEffect, useRef, useState } from 'react';
import PaymentShell from './PaymentShell';
import { publicPaymentCopy } from './payment-link-copy';
import { formatIls, paymentView, type PayLanguage, type PayView } from './public-payment';
import { submitHostedCheckout } from './hosted-checkout';
import PaymentContact from './PaymentContact';

export default function PublicPaymentLink({ initialLanguage }: { initialLanguage: PayLanguage }) {
  const capability = useRef<string>();
  const request = useRef<AbortController | null>(null);
  const sending = useRef(false);
  const feedback = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  const [view, setView] = useState<PayView | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusLink, setStatusLink] = useState(false);
  const language = view?.language ?? initialLanguage;
  const t = publicPaymentCopy[language];
  const open = !invalid && view?.status === 'open' && view.amount !== null;

  async function load(token: string, fallback: PayLanguage) {
    const active = new AbortController();
    request.current?.abort();
    request.current = active;
    setView(null);
    try {
      const r = await fetch('/api/payment-links/public', {
        method: 'POST', cache: 'no-store', signal: active.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'view', token }),
      });
      const data = await r.json().catch(() => null);
      if (active.signal.aborted) return;
      setInvalid(r.status === 400 || r.status === 404);
      setView(paymentView(data, fallback));
    } catch {
      if (!active.signal.aborted) setView(paymentView(null, fallback));
    }
  }

  useEffect(() => {
    function read() {
      if (location.href.includes('#')) {
        capability.current = location.hash.slice(1);
        history.replaceState(history.state, '', location.pathname + location.search);
      }
      const token = capability.current;
      if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
        request.current?.abort();
        setInvalid(true);
        setView(null);
        setStatusLink(false);
        return;
      }
      setInvalid(false);
      setStatusLink(false);
      void load(token, initialLanguage);
    }
    function restore(event: PageTransitionEvent) {
      if (!event.persisted) return;
      sending.current = false;
      setBusy(false);
      moveFocus.current = true;
      read();
    }
    read();
    window.addEventListener('hashchange', read);
    window.addEventListener('pageshow', restore);
    return () => {
      request.current?.abort();
      window.removeEventListener('hashchange', read);
      window.removeEventListener('pageshow', restore);
    };
  }, [initialLanguage]);
  useEffect(() => {
    if (moveFocus.current && (view || invalid)) {
      feedback.current?.focus();
      moveFocus.current = false;
    }
  }, [view, invalid]);

  async function checkout() {
    const token = capability.current;
    if (!token || sending.current || !open) return;
    sending.current = true;
    setBusy(true);
    moveFocus.current = true;
    let leaving = false;
    try {
      const response = await fetch('/api/payment-links/public', {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'checkout', token }),
      });
      if (capability.current !== token) return;
      const data = await response.json().catch(() => null);
      if (capability.current !== token) return;
      if (response.ok && data?.checkout) {
        submitHostedCheckout(data.checkout);
        leaving = true;
      } else if (data?.status && data.status !== 'open' && data.status !== 'unavailable') {
        setView(paymentView(data, language));
        setStatusLink(data.statusAvailable === true);
      } else {
        setView(current => current ? { ...current, status: 'unavailable' } : current);
      }
    } catch {
      if (capability.current === token) {
        setView(current => current ? { ...current, status: 'unavailable' } : current);
      }
    } finally {
      if (!leaving) {
        sending.current = false;
        setBusy(false);
      }
    }
  }

  const content = invalid ? t.invalid : view ? t.stages[open || view.status !== 'open' ? view.status : 'unavailable'] : t.loading;
  const [amountBefore, amountAfter] = t.amount.split('{amount}');
  return <PaymentShell language={language}>
    <div ref={feedback} tabIndex={-1} role="status" aria-live="polite" className="space-y-3">
      <h1 id="payment-heading" className="text-2xl font-bold text-teal-950">{content.title}</h1>
      {content.body && <p className="text-slate-700">{content.body}</p>}
      {open && <>
        <p className="rounded-xl bg-teal-50 p-4 text-lg font-semibold text-teal-950">{amountBefore}<bdi dir="ltr" className="text-2xl font-bold tabular-nums">{formatIls(view.amount!)}</bdi>{amountAfter}</p>
        <p className="text-slate-700">{t.notice}</p>
        <p className="text-sm text-slate-600">{t.scope}</p>
      </>}
    </div>
    {open && <button type="button" onClick={() => void checkout()} className="btn-primary min-h-12 w-full" disabled={busy}>{busy ? t.redirecting : t.checkout}</button>}
    {statusLink && <a className="btn-ghost min-h-12" href={`/pay/status?lang=${language}`}>{t.checkStatus}</a>}
    {view && ['unavailable', 'pending'].includes(view.status) && !statusLink && !invalid && capability.current && <button type="button" className="btn-ghost min-h-12 w-full" onClick={() => {
      moveFocus.current = true;
      void load(capability.current!, language);
    }}>{t.refresh}</button>}
    {open && <p className="text-sm text-slate-600">{t.personal}</p>}
    <PaymentContact label={t.contact} />
  </PaymentShell>;
}
