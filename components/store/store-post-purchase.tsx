'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ORDER_NUMBER_RE, ORDER_STATUSES, type OrderView, type StoreLang } from '@/lib/store/shared';
import { STORE_BUSINESS, STORE_CANCEL_URL, STORE_TERMS_URL } from '@/lib/store/business';
import { storeBrandCopy, storeCopy, storeDetailsCopy } from './store-copy';
import { clearStoreAttempt, readStoreAttempt, storeMobile, TOKEN_RE, writeCart } from './store-cart-data';
import { Pickup, Price, StoreBusinessDetails, StoreBusinessText, StoreIcon, StoreProductWarnings, storeHref } from './store-ui';

function orderPayload(payload: unknown): OrderView | null {
  const p = payload as Partial<OrderView> | null;
  if (!p || typeof p.number !== 'string' || !ORDER_NUMBER_RE.test(p.number) || !p.status || !ORDER_STATUSES.includes(p.status) ||
      !Array.isArray(p.items) || !Number.isSafeInteger(p.total_agorot) || (p.total_agorot ?? 0) < 0 ||
      !p.business || !p.created_at || !Number.isFinite(Date.parse(p.created_at))) return null;
  return p as OrderView;
}

export function StoreOrder({ lang }: { lang: StoreLang }) {
  const t = storeCopy[lang], labels = storeDetailsCopy[lang], b = storeBrandCopy[lang];
  const [view, setView] = useState<OrderView | null>(null);
  const [checking, setChecking] = useState(true);
  const [revision, refresh] = useState(0);
  const [bookmark, setBookmark] = useState<string>();
  const [attemptKey, setAttemptKey] = useState<string>();
  const [storageError, setStorageError] = useState(false);
  const feedback = useRef<HTMLDivElement>(null);
  const manualRefresh = useRef(false);
  const capability = useRef<string>();
  const invalidCapability = useRef(false);
  useEffect(() => {
    const active = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let reads = 0;
    const hash = window.location.hash.slice(1);
    if (hash) {
      capability.current = TOKEN_RE.test(hash) ? hash : undefined;
      invalidCapability.current = !capability.current;
      history.replaceState(history.state, '', location.pathname + location.search);
    }
    if (invalidCapability.current) {
      setView(null); setBookmark(undefined); setAttemptKey(undefined);
      setChecking(false);
      return;
    }
    async function poll() {
      reads++;
      let current: OrderView | null = null;
      const submittedToken = capability.current;
      try {
        const r = await fetch('/api/store/order/status', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: active.signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ lang, ...(submittedToken ? { token: submittedToken } : {}) }),
        });
        if (r.ok) current = orderPayload(await r.json());
      } catch { /* display generic unavailable status */ }
      if (active.signal.aborted) return;
      const attempt = readStoreAttempt();
      const matched = current && attempt && attempt !== 'blocked' && attempt.number === current.number ? attempt : null;
      setBookmark(current ? (submittedToken ? `${storeHref('/store/order', lang)}#${submittedToken}`
        : matched?.bookmark?.replace(/\?lang=(he|ar|en)#/, `?lang=${lang}#`)) : undefined);
      setAttemptKey(matched?.key);
      setView(current);
      setChecking(false);
      if (current?.status === 'awaiting_payment' && current.payment !== 'failed' && reads < 12) timer = setTimeout(poll, 6_000);
    }
    void poll();
    return () => { active.abort(); clearTimeout(timer); };
  }, [lang, revision]);
  useEffect(() => {
    const hashChanged = () => { setView(null); setChecking(true); refresh(n => n + 1); };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) { setView(null); setChecking(true); refresh(n => n + 1); }
    };
    window.addEventListener('hashchange', hashChanged);
    window.addEventListener('pageshow', restore);
    return () => { window.removeEventListener('hashchange', hashChanged); window.removeEventListener('pageshow', restore); };
  }, []);
  useEffect(() => {
    if (!checking && manualRefresh.current) { manualRefresh.current = false; feedback.current?.focus(); }
  }, [checking]);

  const failed = view?.status === 'awaiting_payment' && view.payment === 'failed';
  const retryOrder = failed || view?.status === 'expired';
  const paid = view?.status === 'paid' || view?.status === 'ready' || view?.status === 'collected';
  const date = (ts: string) => new Intl.DateTimeFormat(lang === 'ar' ? 'ar-IL-u-nu-latn' : `${lang}-IL`, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jerusalem' }).format(new Date(ts));
  const phone = view?.business.phone ?? STORE_BUSINESS.phone;
  const state = view?.status;
  const text = !state ? null : state === 'expired' ? labels.expired : failed ? labels.failed : t.states[state === 'awaiting_payment' ? (view?.payment === 'pending' ? 'pending' : 'awaiting') : state];
  const retry = () => { manualRefresh.current = true; setChecking(true); refresh(n => n + 1); };
  const startAgain = (empty: boolean) => {
    if ((empty && !writeCart([])) || (attemptKey && !clearStoreAttempt(attemptKey))) { setStorageError(true); return; }
    location.assign(storeHref(empty ? '/store' : '/store/cart', lang));
  };
  return <div className="mks-panel">
    <section className="mks-card mks-panel mks-no-print" aria-labelledby="mks-order-title">
      <div ref={feedback} tabIndex={-1} className="mks-panel" role="status">
        {paid && <span className="mks-status-icon"><StoreIcon name="check" /></span>}
        <p className="mks-kicker">{t.order}</p>
        <h1 id="mks-order-title">{text?.[0] ?? t.order}</h1>
        {checking ? <p>{t.loading}</p> : <p className="mks-intro">{text?.[1] ?? t.statusUnavailable}</p>}
        {view && <p><strong>{t.orderNumber}:</strong> <bdi dir="ltr">{view.number}</bdi></p>}
      </div>
      {(!view || (view.status === 'awaiting_payment' && !failed) || view.status === 'review') &&
        <button className="mks-button mks-button-light" type="button" onClick={retry} disabled={checking}>{t.retry}</button>}
      {retryOrder && (attemptKey ?
        <button className="mks-button mks-button-light" type="button" onClick={() => startAgain(false)}>{t.openCart}</button> :
        <a className="mks-button mks-button-light" href={storeHref('/store/cart', lang)}>{t.openCart}</a>)}
    </section>
    {view && <section className="mks-card mks-panel" aria-labelledby="mks-order-summary">
      <h2 id="mks-order-summary">{b.detailDocument}</h2>
      <div className="text-sm"><p>{t.orderNumber}: <bdi dir="ltr">{view.number}</bdi></p><p>{b.date}: <bdi>{date(view.created_at)}</bdi></p>
        {view.paid_at && Number.isFinite(Date.parse(view.paid_at)) && <p>{b.paidDate}: <bdi>{date(view.paid_at)}</bdi></p>}</div>
      <ul>{view.items.map((item, i) => <li key={i} className="mks-order-row items-start">
        <div><p className="font-bold">{item.name}</p><p className="flex flex-wrap items-baseline gap-x-1 text-sm"><bdi dir="ltr">×{item.qty}</bdi><Price small value={item.unit_agorot} lang={lang} /></p>
          <dl className="text-sm">{[[b.brand, item.brand], [b.model, item.model], [b.manufacturer, item.manufacturer], [b.country, item.country_of_origin], [b.warranty, item.warranty]].map(([label, value]) =>
            <div key={label}><dt className="inline">{label}: </dt><dd className="inline"><bdi>{value?.trim() || b.unknown}</bdi></dd></div>)}</dl>
        </div><Price small value={item.line_agorot} lang={lang} />
        <StoreProductWarnings ageMonths={item.age_months} smallParts={item.small_parts_warning} lang={lang} />
      </li>)}</ul>
      <div className="mks-total"><strong>{t.total}</strong><Price value={view.total_agorot} lang={lang} total /></div>
      <Pickup lang={lang} business={view.business} detail />
      <div className="grid gap-2 text-sm sm:grid-cols-2"><StoreBusinessDetails lang={lang} business={view.business} /></div>
      <div className="flex flex-wrap gap-3">
        <a className="mks-link" href={storeHref(view.terms_url === STORE_TERMS_URL ? view.terms_url : STORE_TERMS_URL, lang)}>{t.terms}</a>
        <a className="mks-link" href={storeHref(view.cancel_url === STORE_CANCEL_URL ? view.cancel_url : STORE_CANCEL_URL, lang)}>{t.cancel}</a>
      </div>
      <button type="button" onClick={() => window.print()} className="mks-button mks-button-light mks-no-print">{b.print}</button>
    </section>}
    <div className="mks-card mks-panel mks-no-print">
      <p>{t.orderHelp} {!phone.todo && <a className="mks-link" href={`tel:${phone.value.replace(/[^+\d]/g, '')}`}><bdi dir="ltr">{phone.value}</bdi></a>}</p>
      {bookmark && <div><a className="mks-link" href={bookmark}>{labels.bookmark}</a><p className="text-sm text-slate-700">{labels.bookmarkWarning}</p></div>}
      {!checking && attemptKey && (paid || view?.status === 'cancelled') &&
        <button className="mks-button mks-button-light" type="button" onClick={() => startAgain(true)}>{labels.newOrder}</button>}
      {storageError && <p role="alert">{t.storageBlocked}</p>}
    </div>
  </div>;
}

export function StoreCancel({ lang }: { lang: StoreLang }) {
  const t = storeCopy[lang], labels = storeDetailsCopy[lang], b = storeBrandCopy[lang];
  const [state, setState] = useState<'ready' | 'sending' | 'sent' | 'invalid' | 'busy' | 'failed'>('ready');
  const focus = useRef<HTMLParagraphElement>(null);
  const submitting = useRef(false);
  useEffect(() => {
    if (!['ready', 'sending'].includes(state)) focus.current?.focus();
  }, [state]);
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || state === 'sent') return;
    const form = new FormData(event.currentTarget);
    const orderNumber = String(form.get('order') ?? '').trim().toUpperCase();
    const phone = storeMobile(form.get('phone'));
    const name = String(form.get('name') ?? '').trim();
    const idNumber = String(form.get('idNumber') ?? '').trim().replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 0xf));
    if (!ORDER_NUMBER_RE.test(orderNumber) || !phone || name.length < 2 || !/^[0-9]{5,9}$/.test(idNumber)) { setState('invalid'); return; }
    submitting.current = true;
    setState('sending');
    try {
      const response = await fetch('/api/store/cancel-request', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ lang, orderNumber, name, idNumber, phone, reason: String(form.get('reason') ?? '').trim() }),
      });
      if (response.status === 202 && (await response.json())?.received === true) setState('sent');
      else setState(response.status === 400 ? 'invalid' : response.status === 429 ? 'busy' : 'failed');
    } catch { setState('failed'); }
    finally { submitting.current = false; }
  }
  return <section className="mks-card mks-panel" aria-labelledby="mks-cancel-title">
    <h1 id="mks-cancel-title">{t.cancel}</h1><p className="mks-intro"><StoreBusinessText text={t.cancellationIntro} lang={lang} /></p>
    {state !== 'sent' && <form className="mks-panel" onSubmit={send}>
      <label className="mks-field">{t.orderNumber}<input name="order" dir="ltr" autoCapitalize="characters" autoComplete="off" placeholder="MKS-123456" required maxLength={12} /></label>
      <label className="mks-field">{b.cancelName}<input name="name" dir="auto" autoComplete="name" required minLength={2} maxLength={100} /></label>
      <div className="grid gap-1"><label className="mks-field">{b.cancelId}<input name="idNumber" dir="ltr" inputMode="numeric" autoComplete="off" pattern="[0-9٠-٩۰-۹]{5,9}" maxLength={9} aria-describedby="mks-id-help" required /></label><p id="mks-id-help" className="text-sm">{b.cancelIdHelp}</p></div>
      <label className="mks-field">{t.cancelPhone}<input name="phone" type="tel" dir="ltr" autoComplete="tel" required minLength={10} maxLength={20} /></label>
      <div className="grid gap-1"><label className="mks-field">{t.optionalReason}<textarea name="reason" rows={3} maxLength={500} dir="auto" aria-describedby="mks-reason-help" /></label><p className="text-sm text-slate-700" id="mks-reason-help">{t.reasonHelp}</p></div>
      <button type="submit" className="mks-button" disabled={state === 'sending'}>{state === 'sending' ? t.loading : t.sendCancel}</button>
    </form>}
    {state !== 'ready' && state !== 'sending' && <p role={state === 'sent' ? 'status' : 'alert'} ref={focus} tabIndex={-1}
      className={`mks-notice ${state === 'sent' ? 'mks-success' : 'mks-error'}`}>{state === 'sent' ? t.cancelSent : state === 'invalid' ? b.cancelInvalid : state === 'busy' ? labels.busy : t.submitError}</p>}
    <a className="mks-link w-fit" href={storeHref('/store/terms', lang)}>{t.terms}</a>
  </section>;
}
