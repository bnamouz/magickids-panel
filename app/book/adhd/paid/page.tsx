import type { Metadata } from 'next';
import CardPaymentStatus from '@/components/booking/CardPaymentStatus';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: 'no-referrer' };

export default function Page({ searchParams }: { searchParams: { ref?: string | string[]; lang?: string | string[] } }) {
  const language = searchParams.lang === 'he' || searchParams.lang === 'en' ? searchParams.lang : 'ar';
  const reference = typeof searchParams.ref === 'string' && /^MK-[A-Z2-7]{10}$/.test(searchParams.ref) ? searchParams.ref : null;
  return <CardPaymentStatus key={`${reference}:${language}`} language={language} reference={reference} />;
}
