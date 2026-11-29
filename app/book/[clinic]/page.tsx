import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isClinic } from '@/lib/booking/schedule';
import BookingPage from '@/components/booking/BookingPage';
import { adhdCardClientConfig } from '@/lib/payments/adhd-card';

export const metadata: Metadata = { title: 'קביעת תור | حجز موعد | Magic Kids Institute', robots: { index: false, follow: true }, referrer: 'no-referrer' };
export default function Page({ params, searchParams }: { params: { clinic: string }; searchParams: { lang?: string } }) {
  if (!isClinic(params.clinic)) notFound();
  const language = searchParams.lang === 'he' || searchParams.lang === 'en' ? searchParams.lang : 'ar';
  const card = params.clinic === 'adhd' ? adhdCardClientConfig() : {};
  return <BookingPage key={params.clinic} clinic={params.clinic} initialLanguage={language} {...card} />;
}
