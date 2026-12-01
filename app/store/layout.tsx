import type { ReactNode } from 'react';
import './store.css';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Magic Kids Store',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function StoreLayout({ children }: { children: ReactNode }) {
  return children;
}
