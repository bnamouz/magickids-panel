import ParentCheckout from '@/components/payments/ParentCheckout';
import { parentPayEnabled } from '@/lib/payments/stage3';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Magic Kids Institute',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function ParentPayPage({ searchParams }: { searchParams: { lang?: string; service?: string } }) {
  const language = searchParams.lang === 'en' || searchParams.lang === 'ar' ? searchParams.lang : 'he';
  return <ParentCheckout enabled={parentPayEnabled()} language={language} initialService={searchParams.service === 'therapy' ? 'therapy' : searchParams.service === 'clinic_moxo' || searchParams.service === 'clinic_moxo_first' ? searchParams.service : undefined} />;
}
