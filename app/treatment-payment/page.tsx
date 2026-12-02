import TreatmentPayment from '@/components/therapists/TreatmentPayment';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Magic Kids Institute',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function TreatmentPaymentPage({ searchParams }: { searchParams: { lang?: string; back?: string } }) {
  return <TreatmentPayment initialLanguage={searchParams.lang === 'en' || searchParams.lang === 'ar' ? searchParams.lang : 'he'}
    returned={searchParams.back === '1'} />;
}
