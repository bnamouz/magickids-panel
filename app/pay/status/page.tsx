import PaymentLinkStatus from '@/components/payments/PaymentLinkStatus';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Magic Kids Institute',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function PayStatusPage({ searchParams }: { searchParams: { lang?: string; from?: string } }) {
  return <PaymentLinkStatus initialLanguage={searchParams.lang === 'en' || searchParams.lang === 'ar' ? searchParams.lang : 'he'}
    expectParent={searchParams.from === 'parent'} />;
}
