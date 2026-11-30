import type { ReactNode } from 'react';
import type { PayLanguage } from './public-payment';

export default function PaymentShell({ language, children }: { language: PayLanguage; children: ReactNode }) {
  return <main className="min-h-screen bg-slate-50 px-4 py-10 text-slate-900 sm:py-16" lang={language} dir={language === 'en' ? 'ltr' : 'rtl'}>
    <section className="mx-auto grid w-full max-w-md gap-5 rounded-2xl border border-teal-900/15 bg-white p-5 shadow-sm sm:p-8" aria-labelledby="payment-heading">
      <p className="border-b border-slate-200 pb-4 text-sm font-bold text-teal-800"><bdi dir="ltr">Magic Kids Institute</bdi></p>
      {children}
    </section>
  </main>;
}
