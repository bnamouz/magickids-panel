import { storeLang } from '@/lib/store/shared';
import { StoreOrder } from '@/components/store/store-post-purchase';
import { StoreShell } from '@/components/store/store-ui';

export default function OrderPage({ searchParams }: { searchParams: { lang?: string } }) {
  const lang = storeLang(searchParams.lang);
  return <StoreShell lang={lang} page="/store/order" narrow><StoreOrder lang={lang} /></StoreShell>;
}
