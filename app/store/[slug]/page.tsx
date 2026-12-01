import { notFound } from 'next/navigation';
import { getPublicProduct } from '@/lib/store/catalog';
import { storeEnabled } from '@/lib/store/flags';
import { storeLang } from '@/lib/store/shared';
import { StoreProduct } from '@/components/store/store-catalog';
import { StoreShell } from '@/components/store/store-ui';

export default async function StoreProductPage({ params, searchParams }: { params: { slug: string }; searchParams: { lang?: string } }) {
  if (!storeEnabled()) notFound();
  const lang = storeLang(searchParams.lang);
  const product = await getPublicProduct(params.slug, lang);
  if (!product) notFound();
  return <StoreShell page={`/store/${encodeURIComponent(product.slug)}`} lang={lang} demo={product.demo}>
    <StoreProduct product={product} lang={lang} />
  </StoreShell>;
}
