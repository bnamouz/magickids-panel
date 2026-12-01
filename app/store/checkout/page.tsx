import { notFound } from 'next/navigation';
import { storeEnabled } from '@/lib/store/flags';
import { storeLang } from '@/lib/store/shared';
import { StoreCheckout } from '@/components/store/store-basket';
import { StoreShell } from '@/components/store/store-ui';

export default function CheckoutPage({ searchParams }: { searchParams: { lang?: string } }) {
  if (!storeEnabled()) notFound();
  const lang = storeLang(searchParams.lang);
  return <StoreShell lang={lang} page="/store/checkout"><StoreCheckout lang={lang} /></StoreShell>;
}
