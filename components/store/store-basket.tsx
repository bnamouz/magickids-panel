'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ADDRESS_LIMITS, DELIVERY_FEE_AGOROT, LIMITS, ORDER_NUMBER_RE, orderTotal, ZIP_RE, type PublicProduct, type StoreLang } from '@/lib/store/shared';
import { STORE_BUSINESS } from '@/lib/store/business';
import { submitHostedCheckout } from '@/components/payments/hosted-checkout';
import { storeCopy, storeDetailsCopy } from './store-copy';
import { Delivery, Price, Steps, StoreBusinessText, StorePhoto, storeHref } from './store-ui';
import { clearStoreAttempt, readCart, readCartProducts, readStoreAttempt, saveStoreAttempt, storeMobile, validatedBookmark, watchCart, writeCart, type CartLine, type StoreAttempt } from './store-cart-data';

type PricedLine = CartLine & { product?: PublicProduct };

function useBasket(lang: StoreLang) {
  const [cart, setCart] = useState<CartLine[] | null>(null);
  const [storageError, setStorageError] = useState(false);
  const [revision, changeRevision] = useState(0);
  const [response, setResponse] = useState<{ key: string; products: PublicProduct[] | null } | null>(null);
  const ids = cart === null ? null : cart.map(row => row.productId).join(',');
  const priceKey = `${lang}:${revision}:${ids}`;
  useEffect(() => {
    const read = () => {
      const lines = readCart();
      setStorageError(lines === null);
      setCart(lines ?? []);
      changeRevision(n => n + 1);
    };
    read();
    return watchCart(read);
  }, []);
  useEffect(() => {
    if (!ids) return;
    const items = ids.split(',').map(productId => ({ productId, qty: 1 }));
    const active = new AbortController();
    readCartProducts(lang, items, active.signal).then(products => {
      if (!active.signal.aborted) setResponse({ key: priceKey, products });
    }).catch(() => {
      if (!active.signal.aborted) setResponse({ key: priceKey, products: null });
    });
    return () => active.abort();
  }, [ids, priceKey, lang]);
  const products = response?.key === priceKey ? response.products : undefined;
  const pricing = new Map(products?.map(p => [p.id, p]));
  const lines = (cart ?? []).map(item => ({ ...item, product: pricing.get(item.productId) }));
  const soldOut = lines.some(row => !row.product?.in_stock);
  const items = lines.reduce((sum, row) => sum + row.qty * (row.product?.price_agorot ?? 0), 0);
  // Display and comparison only: the server recomputes products + the flat delivery fee.
  const total = orderTotal(items);
  const limit = total > LIMITS.maxTotalAgorot;
  return {
    lines, storageError, failed: products === null, loading: cart === null || (!!cart.length && products === undefined),
    demo: products?.some(p => p.demo) === true, soldOut, items, total, limit,
    replace(id: string, qty: number | null) {
      if (!cart) return;
      const next = qty === null ? cart.filter(p => p.productId !== id) : cart.map(row => row.productId === id ? { ...row, qty } : row);
      if (writeCart(next)) setCart(next);
      else setStorageError(true);
    },
    retry: () => changeRevision(n => n + 1),
  };
}

function BasketState({ basket, lang }: { basket: ReturnType<typeof useBasket>; lang: StoreLang }) {
  const t = storeCopy[lang];
  if (basket.storageError) return <p className="mks-notice mks-error" role="alert">{t.storageBlocked}</p>;
  if (basket.loading) return <p className="mks-notice" role="status">{t.loading}</p>;
  if (basket.failed) return <div className="mks-card mks-panel">
    <p className="mks-notice mks-error" role="alert">{t.loadError}</p>
    <button type="button" onClick={basket.retry} className="mks-button mks-button-light">{t.retry}</button>
  </div>;
  if (!basket.lines.length) return <div className="mks-card mks-panel"><p>{t.cartEmpty}</p><a className="mks-link" href={storeHref('/store', lang)}>{t.backCatalog}</a></div>;
  return <>
    {basket.demo && <p className="mks-demo-banner">{t.demo}</p>}
    {basket.soldOut && <p className="mks-notice mks-caution" role="alert">{t.unavailableItems}</p>}
    {basket.limit && <p className="mks-notice mks-caution" role="alert">{t.errors.total}</p>}
  </>;
}

function Summary({ lang, lines, items, total, children }: { lang: StoreLang; lines: PricedLine[]; items?: number; total?: number; children?: React.ReactNode }) {
  const t = storeCopy[lang];
  return <aside className="mks-card mks-panel">
    <h2>{t.summary}</h2>
    {total !== undefined && <ul>
      {lines.map(({ product, productId, qty }) => product && <li key={productId} className="mks-order-row">
        <span>{product.name} <bdi dir="ltr">×{qty}</bdi></span>
        <Price small value={product.price_agorot * qty} lang={lang} />
      </li>)}
    </ul>}
    {total !== undefined && items !== undefined && <>
      <div className="mks-order-row"><span>{t.itemsTotal}</span><Price small value={items} lang={lang} total /></div>
      <div className="mks-order-row"><span>{t.shipping}</span><Price small value={DELIVERY_FEE_AGOROT} lang={lang} total /></div>
    </>}
    {total !== undefined && <div className="mks-total"><strong>{t.total}</strong><Price value={total} lang={lang} total /></div>}
    <Delivery lang={lang} detail />
    {children}
  </aside>;
}

export function StoreCart({ lang }: { lang: StoreLang }) {
  const t = storeCopy[lang], basket = useBasket(lang);
  const show = !basket.storageError && !basket.loading && !basket.failed && basket.lines.length > 0;
  const canCheckout = !basket.soldOut && !basket.limit;
  return <>
    <Steps lang={lang} current={0} />
    <div className="mks-heading"><h1>{t.cart}</h1><p className="mks-intro">{t.priceNote}</p><a className="mks-link w-fit" href={storeHref('/store', lang)}>{t.backCatalog}</a></div>
    <BasketState basket={basket} lang={lang} />
    {show && <div className="mks-sheet mt-3">
      <section className="mks-card" aria-label={t.cart}>
        <ul>{basket.lines.map(({ productId, product, qty }) => <li className="mks-line" key={productId}>
          <StorePhoto src={product?.images[0]} name="" lang={lang} />
          <div className="grid min-w-0 gap-2">
            <div className="flex flex-wrap justify-between gap-2">
              {product ? <a className="mks-link font-bold" href={storeHref(`/store/${encodeURIComponent(product.slug)}`, lang)}>{product.name}</a> : <strong>{t.missingProduct}</strong>}
              {product && <Price small value={product.price_agorot} lang={lang} />}
            </div>
            {!product?.in_stock && <p className="w-fit mks-tag mks-tag-out">{t.outOfStock}</p>}
            <div className="mks-line-actions">
              <label className="mks-field">{t.quantity}<span className="sr-only">: {product?.name ?? t.missingProduct}</span>
                <select value={qty} disabled={!product?.in_stock} onChange={e => basket.replace(productId, Number(e.target.value))} className="w-[4.5rem]">
                  {Array.from({ length: LIMITS.maxQty }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
                </select>
              </label>
              <button type="button" className="mks-link" onClick={() => basket.replace(productId, null)}>{t.remove}<span className="sr-only">: {product?.name ?? t.missingProduct}</span></button>
            </div>
          </div>
        </li>)}</ul>
      </section>
      <Summary lang={lang} lines={basket.lines} items={basket.soldOut ? undefined : basket.items} total={basket.soldOut ? undefined : basket.total}>
        {canCheckout && <a className="mks-button" href={storeHref('/store/checkout', lang)}>{t.continue}</a>}
      </Summary>
    </div>}
  </>;
}

const CONTROL = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
/** Same rules as the server (lib/store/input.ts addressSchema); the server validates again. */
function storeAddress(form: FormData) {
  const field = (name: string) => String(form.get(name) ?? '').trim();
  const city = field('city'), street = field('street'), unit = field('unit');
  const zip = field('zip').replace(/[\u0660-\u0669\u06f0-\u06f9]/g, c => String(c.charCodeAt(0) & 15)).replace(/[\s-]/g, '');
  const fits = (v: string, [min, max]: readonly [number, number]) => v.length >= min && v.length <= max && !CONTROL.test(v);
  if (!fits(city, ADDRESS_LIMITS.city) || !fits(street, ADDRESS_LIMITS.street) || !fits(unit, ADDRESS_LIMITS.unit) || (zip && !ZIP_RE.test(zip))) return null;
  return { city, street, unit, zip };
}

function existingAttempt() {
  return readStoreAttempt();
}

export function StoreCheckout({ lang }: { lang: StoreLang }) {
  const t = storeCopy[lang], copy = storeDetailsCopy[lang], basket = useBasket(lang);
  const [attempt, setAttempt] = useState<StoreAttempt | 'blocked' | null | undefined>(undefined);
  const [storageError, setStorageError] = useState(false);
  const [problem, setProblem] = useState<'invalid' | 'address' | 'busy' | 'priceChanged' | 'checkoutUnknown' | 'limit' | 'submitError' | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false);
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    setAttempt(existingAttempt());
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      const current = existingAttempt();
      setAttempt(current);
      submitLock.current = Boolean(current);
      setSubmitting(false);
    };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);
  useEffect(() => { if (problem) notice.current?.focus(); }, [problem]);
  const ready = !basket.storageError && !basket.loading && !basket.failed && !!basket.lines.length && !basket.soldOut && !basket.limit;
  const orderLink = storeHref('/store/order', lang);
  const contact = STORE_BUSINESS.phone;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!ready || attempt !== null || submitLock.current) return;
    const prior = readStoreAttempt();
    if (prior) { setAttempt(prior); return; }
    const form = new FormData(e.currentTarget);
    const phone = storeMobile(form.get('phone'));
    const address = storeAddress(form);
    if (!phone || form.get('agree') !== 'on') { setProblem('invalid'); return; }
    if (!address) { setProblem('address'); return; }
    const key = crypto.randomUUID();
    if (!saveStoreAttempt({ key })) { setAttempt('blocked'); setStorageError(true); return; }
    submitLock.current = true;
    setSubmitting(true);
    setProblem(null);
    try {
      const r = await fetch('/api/store/checkout', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          lang, idempotencyKey: key, expectedTotalAgorot: basket.total,
          name: String(form.get('name') ?? '').trim(), phone, email: String(form.get('email') ?? '').trim(),
          note: String(form.get('note') ?? '').trim(), address, acceptTerms: true,
          items: basket.lines.map(({ productId, qty }) => ({ productId, qty })),
        }),
      });
      const result = await r.json();
      if (r.ok) {
        const bookmark = validatedBookmark(result?.orderUrl);
        if (!bookmark || !ORDER_NUMBER_RE.test(result?.order?.number ?? '')) throw new Error('store_checkout_response');
        const current = { key, number: result.order.number as string };
        if (!saveStoreAttempt(current, bookmark)) { setStorageError(true); throw new Error('store_checkout_storage'); }
        setAttempt(current);
        if (result.order.total_agorot !== basket.total) throw new Error('store_checkout_total');
        submitHostedCheckout(result.checkout);
        return;
      }
      const rejected = r.status === 400 && result?.error === 'invalid' ? 'invalid'
        : r.status === 409 && ['unavailable', 'price_changed'].includes(result?.error) ? 'priceChanged'
        : r.status === 422 && result?.error === 'limits' ? 'limit'
        : r.status === 429 && result?.error === 'rate_limited' ? 'busy'
        : (r.status === 403 || r.status === 404 || r.status === 413) ? 'submitError' : null;
      if (!rejected) throw new Error('store_checkout_unknown');
      if (!clearStoreAttempt(key)) { setStorageError(true); throw new Error('store_checkout_storage'); }
      submitLock.current = false;
      setAttempt(null);
      setProblem(rejected);
      if (rejected === 'priceChanged') basket.retry();
    } catch {
      setAttempt(readStoreAttempt() || 'blocked');
      setProblem('checkoutUnknown');
    } finally {
      setSubmitting(false);
    }
  }
  const locked = attempt !== undefined && attempt !== null;
  return <>
    <Steps lang={lang} current={1} />
    <div className="mks-heading"><h1>{t.checkout}</h1><p className="mks-intro">{t.checkoutIntro}</p></div>
    <BasketState basket={basket} lang={lang} />
    {(storageError || (attempt === 'blocked' && !problem)) && <p className="mks-notice mks-error mt-3" role="alert">{t.storageBlocked}</p>}
    {locked && <div className="mks-card mks-panel mt-3">
      <p className="mks-notice mks-caution" role="alert">{t.checkoutUnknown}</p>
      <a className="mks-button mks-button-light" href={orderLink}>{t.order}</a>
      {!contact.todo && <p>{t.orderHelp} <a className="mks-link" href={`tel:${contact.value.replace(/[^+\d]/g, '')}`}><bdi dir="ltr">{contact.value}</bdi></a></p>}
    </div>}
    {ready && attempt === null && <div className="mks-sheet mt-3">
      <form id="mks-checkout-form" className="mks-card mks-panel" onSubmit={submit}>
        <label className="mks-field">{t.name}<input name="name" autoComplete="name" required minLength={2} maxLength={100} /></label>
        <div className="grid gap-1"><label className="mks-field">{t.phone}<input name="phone" type="tel" autoComplete="tel" dir="ltr" required minLength={10} maxLength={20} aria-describedby="mks-phone-help" /></label><p className="text-sm text-slate-700" id="mks-phone-help">{t.phoneHelp}</p></div>
        <label className="mks-field">{t.email}<input name="email" type="email" autoComplete="email" dir="ltr" maxLength={254} /></label>
        <fieldset className="mks-panel">
          <legend className="font-bold">{t.addressTitle}</legend>
          <p className="text-sm text-slate-700" id="mks-area-help"><StoreBusinessText text={t.areaNote} lang={lang} /></p>
          <label className="mks-field">{t.city}<input name="city" dir="auto" autoComplete="address-level2" aria-describedby="mks-area-help" required minLength={ADDRESS_LIMITS.city[0]} maxLength={ADDRESS_LIMITS.city[1]} /></label>
          <label className="mks-field">{t.street}<input name="street" dir="auto" autoComplete="street-address" required minLength={ADDRESS_LIMITS.street[0]} maxLength={ADDRESS_LIMITS.street[1]} /></label>
          <label className="mks-field">{t.unit}<input name="unit" dir="auto" autoComplete="address-line2" maxLength={ADDRESS_LIMITS.unit[1]} /></label>
          <label className="mks-field">{t.zip}<input name="zip" dir="ltr" inputMode="numeric" autoComplete="postal-code" maxLength={12} /></label>
        </fieldset>
        <div className="grid gap-1"><label className="mks-field">{t.note}<textarea name="note" dir="auto" rows={2} maxLength={300} aria-describedby="mks-note-help" /></label><p className="text-sm text-slate-700" id="mks-note-help">{t.noteHelp}</p></div>
        <p className="mks-notice"><StoreBusinessText text={t.privacyNotice} lang={lang} /> <a className="mks-link" href={`${storeHref('/store/terms', lang)}#privacy`} target="_blank" rel="noopener noreferrer">{t.privacy}</a></p>
        <label className="mks-check"><input type="checkbox" name="agree" required /><span>{t.consent}</span></label>
        <a className="mks-link w-fit text-sm" href={storeHref('/store/terms', lang)} target="_blank" rel="noopener noreferrer">{t.consentLink}</a>
      </form>
      <Summary lang={lang} lines={basket.lines} items={basket.items} total={basket.total}>
        <button className="mks-button" disabled={submitting} type="submit" form="mks-checkout-form">{submitting ? t.paying : t.pay}</button>
        <p className="text-sm text-slate-700">{t.cardNote}</p>
      </Summary>
    </div>}
    {problem && problem !== 'checkoutUnknown' && <p className="mks-notice mks-error mt-3" role="alert" ref={notice} tabIndex={-1}>{problem === 'address' ? t.errors.address : problem === 'invalid' || problem === 'busy' ? copy[problem] : t[problem]}</p>}
    <a className="mks-link mt-3 inline-flex min-h-11 items-center" href={storeHref('/store/cart', lang)}>{t.openCart}</a>
  </>;
}
