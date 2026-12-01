import { notFound } from 'next/navigation';
import { storeEnabled, storeServiceOpen } from '@/lib/store/flags';
import { storeLang } from '@/lib/store/shared';
import { StoreCancel } from '@/components/store/store-post-purchase';
import { StoreShell } from '@/components/store/store-ui';

export default function CancelPage({ searchParams }: { searchParams: { lang?: string } }) {
  if (!storeServiceOpen()) notFound();
  const lang = storeLang(searchParams.lang);
  return <StoreShell lang={lang} page="/store/cancel" narrow salesOpen={storeEnabled()}><StoreCancel lang={lang} /></StoreShell>;
}
