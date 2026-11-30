import { notFound } from 'next/navigation';
import PublicPaymentLink from '@/components/payments/PublicPaymentLink';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Magic Kids Institute',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function PayLinkPage({ params, searchParams }: { params: { token: string }; searchParams: { lang?: string } }) {
  // The route segment is literal and is never a credential. A valid link carries its token only in the fragment.
  if (params.token !== 'link') notFound();
  return <PublicPaymentLink initialLanguage={searchParams.lang === 'en' || searchParams.lang === 'ar' ? searchParams.lang : 'he'} />;
}
