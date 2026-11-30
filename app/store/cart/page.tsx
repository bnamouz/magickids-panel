import { storeLang } from '@/lib/store/shared';
import { StoreCart } from '@/components/store/store-basket';
import { StoreShell } from '@/components/store/store-ui';

export default function CartPage({ searchParams }: { searchParams: { lang?: string } }) {
  const lang = storeLang(searchParams.lang);
  return <StoreShell lang={lang} page="/store/cart"><StoreCart lang={lang} /></StoreShell>;
}
