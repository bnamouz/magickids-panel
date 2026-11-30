import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { storeEnabled } from '@/lib/store/flags';
import './store.css';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Magic Kids Store',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function StoreLayout({ children }: { children: ReactNode }) {
  if (!storeEnabled()) notFound();
  return children;
}
