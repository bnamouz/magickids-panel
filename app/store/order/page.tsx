import { notFound } from 'next/navigation';
import { storeEnabled, storeServiceOpen } from '@/lib/store/flags';
import { storeLang } from '@/lib/store/shared';
import { StoreOrder } from '@/components/store/store-post-purchase';
import { StoreShell } from '@/components/store/store-ui';

export default function OrderPage({ searchParams }: { searchParams: { lang?: string; session?: string | string[] } }) {
  if (!storeServiceOpen()) notFound();
  const lang = storeLang(searchParams.lang);
  const otherSession = [searchParams.session].flat().includes('other');
  const salesOpen = storeEnabled();
  return <StoreShell lang={lang} page="/store/order" narrow salesOpen={salesOpen} otherSession={otherSession}>
    <StoreOrder key={otherSession ? 'other' : 'order'} lang={lang} otherSession={otherSession} salesOpen={salesOpen} />
  </StoreShell>;
}
