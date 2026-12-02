import { Fragment, type ReactNode } from 'react';
import type { BusinessField, StoreBusiness, StoreLang } from '@/lib/store/shared';
import { formatPrice } from '@/lib/store/shared';
import { STORE_BUSINESS, STORE_CANCEL_URL, STORE_TERMS_URL } from '@/lib/store/business';
import { storeBrandCopy, storeCopy, storeDetailsCopy, storeLanguages } from './store-copy';
import logo from './mks-logo.png';

export function storeHref(path: string, lang: StoreLang) {
  return `${path}?lang=${lang}`;
}

function businessPlaceholder(field: BusinessField, lang: StoreLang) {
  return field.todo || !field.value.trim() ? storeBrandCopy[lang].pendingBusiness : field.value;
}

export function StoreBusinessText({ text, lang }: { text: string; lang: StoreLang }) {
  const { legal_name, business_number, address, phone, whatsapp, email, delivery_fee, delivery_method, delivery_time, delivery_area, receipt } = STORE_BUSINESS;
  const fields = { legal_name, business_number, address: address[lang], phone, whatsapp, email, delivery_fee,
    delivery_method: delivery_method[lang], delivery_time: delivery_time[lang], delivery_area: delivery_area[lang], receipt: receipt[lang] };
  return <>{text.split(/(\{(?:legal_name|business_number|address|phone|whatsapp|email|delivery_fee|delivery_method|delivery_time|delivery_area|receipt)\})/).map((part, i) => {
    if (!part.startsWith('{')) return <Fragment key={i}>{part}</Fragment>;
    const key = part.slice(1, -1) as keyof typeof fields;
    const field = fields[key];
    if (!field) return <Fragment key={i}>{part}</Fragment>;
    return <bdi key={i} dir={['phone', 'whatsapp', 'email', 'business_number', 'delivery_fee'].includes(key) ? 'ltr' : undefined}>{businessPlaceholder(field, lang)}</bdi>;
  })}</>;
}

export function StoreBusinessDetails({ lang, business = STORE_BUSINESS }: { lang: StoreLang; business?: StoreBusiness }) {
  const t = storeCopy[lang];
  return <>
    <div><p className="font-bold">{t.contact}</p><p><bdi>{businessPlaceholder(business.name, lang)}</bdi> · {t.institute}</p>
      <p>{t.businessName}: <bdi>{businessPlaceholder(business.legal_name, lang)}</bdi></p>
      <p>{t.businessNumber}: <bdi>{businessPlaceholder(business.business_number, lang)}</bdi></p>
      <p>{t.address}: <bdi>{businessPlaceholder(business.address[lang], lang)}</bdi></p>
    </div>
    <div>
      <p>{t.phoneLabel}: {business.phone.todo ? <bdi>{businessPlaceholder(business.phone, lang)}</bdi> : <a className="mks-link" href={`tel:${business.phone.value.replace(/[^+\d]/g, '')}`}><bdi dir="ltr">{business.phone.value}</bdi></a>}</p>
      <p><bdi>{t.whatsappLabel}</bdi>: {business.whatsapp.todo ? <bdi>{businessPlaceholder(business.whatsapp, lang)}</bdi> : <a className="mks-link" href={`https://wa.me/${business.whatsapp.value.replace(/\D/g, '').replace(/^0/, '972')}`}><bdi dir="ltr">{business.whatsapp.value}</bdi></a>}</p>
      <p>{t.emailLabel}: {business.email.todo ? <bdi>{businessPlaceholder(business.email, lang)}</bdi> : <a className="mks-link" href={`mailto:${business.email.value}`}><bdi dir="ltr">{business.email.value}</bdi></a>}</p>
    </div>
  </>;
}

export function StoreIcon({ name, className }: { name: 'cart' | 'pin' | 'box' | 'check' | 'arrow' | 'image'; className?: string }) {
  return <svg className={className} width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === 'cart' ? <><path d="M3 4h2l2.4 11h11.2L21 7H6"/><circle cx="9" cy="20" r="1"/><circle cx="18" cy="20" r="1"/></> :
      name === 'pin' ? <><path d="M19 10c0 5-7 10-7 10S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2"/></> :
      name === 'box' ? <><path d="m4 8 8-4 8 4v9l-8 4-8-4V8Zm0 0 8 4 8-4m-8 4v9m-4-15 8 4v3"/></> :
      name === 'check' ? <path d="m5 12 4 4L19 6"/> :
      name === 'arrow' ? <path d="M4 12h15m-5-5 5 5-5 5"/> :
      <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="m4 17 5-5 4 4 3-3 4 4"/><circle cx="15.5" cy="8.5" r="1"/></>}
  </svg>;
}

export function StoreShell({ lang, page, children, narrow, demo, salesOpen = true, otherSession = false }: {
  lang: StoreLang; page: string; children: ReactNode; narrow?: boolean; demo?: boolean; salesOpen?: boolean; otherSession?: boolean;
}) {
  const t = storeCopy[lang];
  const brand = <>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={logo.src} alt="" width={36} height={36} />
    <span><bdi dir="ltr">MKS<span aria-hidden="true">✦</span></bdi><small>{t.institute}</small></span>
  </>;
  return <div className="mks min-h-screen" lang={lang} dir={lang === 'en' ? 'ltr' : 'rtl'}>
    <a className="mks-skip sr-only focus:not-sr-only" href="#mks-content">{t.skip}</a>
    <header className="mks-header">
      <div className="mks-topline">{storeBrandCopy[lang].stripe}</div>
      <div className="mks-wrap mks-header-inner">
        {salesOpen ? <a className="mks-brand" href={storeHref('/store', lang)}>{brand}</a> : <div className="mks-brand">{brand}</div>}
        <nav aria-label={t.language} className="mks-lang">
          {storeLanguages.map(l => <a key={l.code} href={`${storeHref(page, l.code)}${otherSession ? '&session=other' : ''}`} hrefLang={l.code} lang={l.code} dir={l.code === 'en' ? 'ltr' : 'rtl'} aria-current={l.code === lang ? 'true' : undefined}>{l.label}</a>)}
        </nav>
        {salesOpen && <a className="mks-cart-link" href={storeHref('/store/cart', lang)} aria-current={page === '/store/cart' ? 'page' : undefined}><StoreIcon name="cart" />{t.cart}</a>}
      </div>
    </header>
    <main className={`mks-wrap mks-content${narrow ? ' mks-narrow' : ''}`} id="mks-content" tabIndex={-1}>
      {demo && <p className="mks-demo-banner"><StoreIcon name="box" />{t.demo}</p>}
      {children}
    </main>
    <footer className="mks-footer">
      <div className="mks-wrap mks-footer-inner">
        <StoreBusinessDetails lang={lang} />
        <nav aria-label={t.terms}>
          <a href={storeHref(STORE_TERMS_URL, lang)}>{t.terms}</a>
          <a className="font-bold" href={storeHref(STORE_CANCEL_URL, lang)}>{t.cancel}</a>
          <a href={`https://magickidsinstitute.com${lang === 'ar' ? '' : `/${lang}`}/accessibility.html`}>{t.accessibility}</a>
        </nav>
      </div>
    </footer>
  </div>;
}

export function Price({ value, lang, small, total }: { value: number; lang: StoreLang; small?: boolean; total?: boolean }) {
  return <span className={`mks-price${small ? ' mks-price-small' : ''}`}><bdi dir="ltr">{formatPrice(value, lang)}</bdi>{!total && <span>{storeCopy[lang].vat}</span>}</span>;
}

export function StoreProductWarnings({ ageMonths, smallParts, lang }: {
  ageMonths: number | null; smallParts: boolean; lang: StoreLang;
}) {
  const copy = storeCopy[lang];
  const ageWarning = ageMonths != null && ageMonths >= 36;
  if (!ageWarning && smallParts !== true) return null;
  return <div className="mks-notice mks-caution w-full">
    {ageWarning && <p>{copy.warning}</p>}
    {smallParts === true && <p>{copy.smallPartsWarning}</p>}
  </div>;
}

/** Delivery terms (s.14ג(א)(4)): flat fee, method, time and area. Unknown owner details show "not yet confirmed". */
export function Delivery({ lang, detail, business = STORE_BUSINESS }: { lang: StoreLang; detail?: boolean; business?: StoreBusiness }) {
  const t = storeCopy[lang], b = storeBrandCopy[lang];
  return <div className="mks-delivery"><StoreIcon name="box" /><div><strong>{t.delivery}</strong>
    <p><StoreBusinessText text={t.deliveryDetail} lang={lang} /></p>
    {detail && <>
      <p>{b.deliveryMethod}: <bdi>{businessPlaceholder(business.delivery_method[lang], lang)}</bdi></p>
      <p>{b.deliveryTime}: <bdi>{businessPlaceholder(business.delivery_time[lang], lang)}</bdi></p>
      <p>{b.deliveryArea}: <bdi>{businessPlaceholder(business.delivery_area[lang], lang)}</bdi></p>
    </>}</div></div>;
}

export function StorePhoto({ src, name, lang }: { src?: string; name: string; lang: StoreLang }) {
  if (!src) return <div className="mks-photo mks-photo-empty"><StoreIcon name="image" /><span>{storeCopy[lang].imageMissing}</span></div>;
  // Catalog images are limited to the store's read-only public bucket by the backend.
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="mks-photo" src={src} alt={name} width={640} height={480} loading="lazy" decoding="async" referrerPolicy="no-referrer" />;
}

export function Steps({ lang, current }: { lang: StoreLang; current: 0 | 1 | 2 }) {
  const t = storeDetailsCopy[lang];
  return <ol className="mks-steps">{[t.cartStep, t.checkoutStep, t.paymentStep].map((step, i) =>
    <li key={step} aria-current={i === current ? 'step' : undefined}><span>{i + 1}</span>{step}</li>)}</ol>;
}
