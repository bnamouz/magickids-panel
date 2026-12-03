'use client';

import { useState } from 'react';
import type { PublicProduct, StoreLang } from '@/lib/store/shared';
import { storeBrandCopy, storeCategoryDescriptions, storeCategoryLabels, storeCopy } from './store-copy';
import { Delivery, Price, StoreIcon, StorePhoto, StoreProductWarnings, storeHref } from './store-ui';
import { readCart, writeCart } from './store-cart-data';
import { LIMITS, STORE_COLLECTIONS } from '@/lib/store/shared';
import hero from './mks-hero.webp';

const ageThresholds = [0, 12, 36, 72, 108, Number.POSITIVE_INFINITY];
function categoryLabel(key: string, lang: StoreLang) {
  return lang === 'he' ? key : storeCategoryLabels[key]?.[lang] ?? key;
}

function addProduct(product: PublicProduct) {
  if (!product.in_stock) return null;
  const cart = readCart();
  if (!cart) return 'storageBlocked';
  const index = cart.findIndex(line => line.productId === product.id);
  if ((index < 0 && cart.length >= LIMITS.maxLines) || (index >= 0 && cart[index].qty >= LIMITS.maxQty)) return 'limit';
  if (index < 0) cart.push({ productId: product.id, qty: 1 });
  else cart[index].qty++;
  return writeCart(cart) ? 'added' : 'storageBlocked';
}

export function StoreCatalog({ products, lang }: { products: PublicProduct[]; lang: StoreLang }) {
  const t = storeCopy[lang], b = storeBrandCopy[lang];
  const [category, setCategory] = useState('');
  const [collection, setCollection] = useState('');
  const [age, setAge] = useState('');
  const [query, setQuery] = useState('');
  const [feedback, setFeedback] = useState<{ key: 'added' | 'limit' | 'storageBlocked'; name: string; n: number }>();
  const categories = Array.from(new Set(products.filter(p => !collection || p.collection === collection).flatMap(p => p.category ? [p.category] : [])))
    .sort((a, c) => categoryLabel(a, lang).localeCompare(categoryLabel(c, lang), lang));
  const categoryDescription = category ? storeCategoryDescriptions[category]?.[lang] : undefined;
  const normalized = query.trim().toLocaleLowerCase(lang);
  const shown = products.filter(p =>
    (!category || p.category === category) &&
    (!collection || p.collection === collection) &&
    (!age || (typeof p.age_months === 'number' && p.age_months >= ageThresholds[Number(age) - 1] && p.age_months < ageThresholds[Number(age)])) &&
    (!normalized || `${p.name} ${p.brand ?? ''}`.toLocaleLowerCase(lang).includes(normalized)));
  return <>
    <section className="mks-hero" aria-labelledby="mks-title">
      <div className="mks-hero-copy"><p className="mks-kicker">{b.signature}</p><h1 id="mks-title">{b.hero}</h1><p>{b.intro}</p>
        <a className="mks-button mt-1" href="#mks-products">{b.discover}<StoreIcon name="arrow" className="mks-forward-arrow" /></a>
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="mks-hero-image" src={hero.src} alt={b.imageAlt} width={1313} height={876} fetchPriority="high" />
    </section>
    <div className="mt-3"><Delivery lang={lang} detail /></div>
    <section aria-labelledby="mks-catalog-heading" id="mks-products">
      <div className="mks-section-head">
        <h2 id="mks-catalog-heading">{t.catalogTitle}</h2>
        <a className="mks-link inline-flex min-h-11 items-center text-sm font-semibold" href={storeHref('/store/cancel', lang)}>{t.cancel}</a>
      </div>
      <p className="mks-intro mb-3 text-sm">{b.activityNote}</p>
      <div className="mks-filters" role="group" aria-label={t.categories}>
        <label className="mks-field mks-search">{b.search}<input type="search" value={query} onChange={e => setQuery(e.target.value)} dir="auto" /></label>
        <label className="mks-field">{b.collection}<select value={collection} onChange={e => { setCollection(e.target.value); setCategory(''); }}>
          <option value="">{b.allCollections}</option>{STORE_COLLECTIONS.map(c => <option key={c} value={c}>{b.collections[c]}</option>)}
        </select></label>
        <label className="mks-field">{b.ageFilter}<select value={age} onChange={e => setAge(e.target.value)}>
          <option value="">{b.allAges}</option>{b.ages.map((label, i) => <option key={label} value={i + 1}>{label}</option>)}
        </select></label>
        <label className="mks-field">{b.category}<select value={category} onChange={e => setCategory(e.target.value)}>
          <option value="">{b.allCategories}</option>{categories.map(c => <option key={c} value={c}>{categoryLabel(c, lang)}</option>)}
        </select></label>
        {!!(query || collection || age || category) && <button type="button" className="mks-filter w-fit self-end" onClick={() => { setQuery(''); setCollection(''); setAge(''); setCategory(''); }}>{b.reset}</button>}
      </div>
      {categoryDescription && <div className="mks-category-note"><h3>{categoryLabel(category, lang)}</h3><p>{categoryDescription}</p></div>}
      <p className={shown.length ? 'mb-2 text-sm font-semibold' : 'mks-notice'} role="status">{shown.length ? `${t.products}: ${shown.length}` : t.emptyProducts}</p>
      <div role="status" className={feedback ? 'mks-notice mb-2' : 'sr-only'}>{feedback && <span key={feedback.n}>{t[feedback.key]} {feedback.key === 'added' && <bdi>{feedback.name}</bdi>}</span>}</div>
      {!!shown.length && <ul className="mks-grid">{shown.map(p => <li className="mks-tile" key={p.id}>
        <a href={storeHref(`/store/${encodeURIComponent(p.slug)}`, lang)} className="flex min-w-0 flex-1 flex-col" aria-labelledby={`mks-tile-${p.id}`} aria-describedby={!p.in_stock ? `mks-stock-${p.id}` : undefined}>
          <div className="mks-image-wrap">
            <StorePhoto src={p.images[0]} name={p.name} lang={lang} />
            {p.age_label && <bdi className="mks-tag mks-age-tag">{p.age_label}</bdi>}
            {!p.in_stock && <span className="mks-tag mks-tag-out" id={`mks-stock-${p.id}`}>{t.outOfStock}</span>}
          </div>
          <div className="mks-tile-content">
            <span className="mks-tile-meta">{p.brand && <bdi>{p.brand}</bdi>}{p.brand && p.category && ' · '}{p.category && <bdi>{categoryLabel(p.category, lang)}</bdi>}</span>
            <h3 className="mks-tile-name" id={`mks-tile-${p.id}`}>{p.name}</h3>
          </div>
        </a>
        <div className="mks-tile-bottom"><Price value={p.price_agorot} lang={lang} />
          <button type="button" className="mks-tile-add" aria-label={`${t.add}: ${p.name}`} disabled={!p.in_stock} onClick={() => {
            const key = addProduct(p);
            if (key) setFeedback(prev => ({ key, name: p.name, n: (prev?.n ?? 0) + 1 }));
          }}><span aria-hidden="true">+</span></button>
        </div>
      </li>)}</ul>}
    </section>
  </>;
}

export function StoreProduct({ product, lang }: { product: PublicProduct; lang: StoreLang }) {
  const t = storeCopy[lang], b = storeBrandCopy[lang];
  const [image, setImage] = useState(0);
  const [feedback, setFeedback] = useState<'added' | 'limit' | 'storageBlocked' | null>(null);
  const specs = [[t.age, product.age_label], [b.players, product.players], [b.pieces, product.pieces], [b.model, product.model], [b.manufacturer, product.manufacturer?.trim() || b.unknown], [b.country, product.country_of_origin?.trim() || b.unknown], [b.warranty, product.warranty?.trim() || b.unknown]].filter(([, value]) => typeof value === 'number' || value?.trim());
  return <>
    <a className="mks-link mb-3 inline-flex min-h-11 items-center font-semibold" href={storeHref('/store', lang)}>{t.backCatalog}</a>
    <article className="mks-two">
      <div className="mks-gallery">
        <StorePhoto src={product.images[image]} name={product.name} lang={lang} />
        {product.images.length > 1 && <div className="mks-thumbnails">
          {product.images.map((src, i) => <button key={`${src}-${i}`} type="button" aria-label={`${product.name} (${i + 1}/${product.images.length})`} aria-pressed={image === i} onClick={() => setImage(i)}><StorePhoto src={src} name="" lang={lang} /></button>)}
        </div>}
      </div>
      <section className="mks-card mks-panel" aria-labelledby="mks-product-title">
        <div><p className="mks-kicker">{product.brand && <bdi>{product.brand}</bdi>}{product.brand && product.category && ' · '}{product.category && <bdi>{categoryLabel(product.category, lang)}</bdi>}</p><h1 id="mks-product-title">{product.name}</h1></div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Price value={product.price_agorot} lang={lang} />
          <span className={`mks-tag${product.in_stock ? '' : ' mks-tag-out'}`}>{product.in_stock ? t.inStock : t.outOfStock}</span>
        </div>
        {product.description && <p className="mks-intro whitespace-pre-line">{product.description}</p>}
        {!!specs.length && <dl className="grid grid-cols-2 gap-2 text-sm">
          {specs.map(([label, value]) => <div className="rounded border p-2" key={label}><dt className="font-bold">{label}</dt><dd><bdi>{value}</bdi></dd></div>)}
        </dl>}
        <StoreProductWarnings ageMonths={product.age_months} smallParts={product.small_parts_warning} lang={lang} />
        {product.collection === 'adhd' && <p className="mks-notice">{b.activityNote}</p>}
        <button className="mks-button" type="button" disabled={!product.in_stock} onClick={() => setFeedback(addProduct(product))}>{product.in_stock ? t.add : t.notAvailable}</button>
        <div role="status" className={feedback ? `mks-notice ${feedback === 'added' ? 'mks-success' : 'mks-caution'}` : 'sr-only'}>{feedback && t[feedback]}</div>
        {feedback === 'added' && <a className="mks-button mks-button-light" href={storeHref('/store/cart', lang)}>{t.openCart}</a>}
        <Delivery lang={lang} detail />
      </section>
    </article>
  </>;
}
