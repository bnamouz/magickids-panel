import { notFound } from 'next/navigation';
import { listPublicProducts } from '@/lib/store/catalog';
import { storeEnabled } from '@/lib/store/flags';
import { storeLang } from '@/lib/store/shared';
import { StoreCatalog } from '@/components/store/store-catalog';
import { storeCopy } from '@/components/store/store-copy';
import { StoreShell, storeHref } from '@/components/store/store-ui';

export default async function StorePage({ searchParams }: { searchParams: { lang?: string } }) {
  if (!storeEnabled()) notFound();
  const lang = storeLang(searchParams.lang);
  const products = await listPublicProducts(lang).catch(() => null);
  const t = storeCopy[lang];
  return <StoreShell lang={lang} page="/store" demo={products?.some(p => p.demo)}>
    {products ? <StoreCatalog products={products} lang={lang} /> : <section className="mks-card mks-panel">
      <h1>{t.catalogTitle}</h1><p className="mks-notice mks-error" role="alert">{t.loadError}</p>
      <a className="mks-button mks-button-light" href={storeHref('/store', lang)}>{t.retry}</a>
    </section>}
  </StoreShell>;
}
