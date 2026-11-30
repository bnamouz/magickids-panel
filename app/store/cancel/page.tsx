import { storeLang } from '@/lib/store/shared';
import { StoreCancel } from '@/components/store/store-post-purchase';
import { StoreShell } from '@/components/store/store-ui';

export default function CancelPage({ searchParams }: { searchParams: { lang?: string } }) {
  const lang = storeLang(searchParams.lang);
  return <StoreShell lang={lang} page="/store/cancel" narrow><StoreCancel lang={lang} /></StoreShell>;
}
