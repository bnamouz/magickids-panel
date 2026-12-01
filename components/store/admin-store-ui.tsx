import type { ReactNode } from 'react';

export const adminInput = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-400 bg-white px-3 py-2 text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800';
export const adminButton = 'btn-primary min-h-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800';
export const adminSecondary = 'min-h-11 rounded-lg border border-teal-800 px-3 py-2 font-semibold text-teal-900 hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800 disabled:cursor-not-allowed disabled:border-slate-300 disabled:text-slate-600';
export const adminLink = 'inline-flex min-h-11 items-center font-semibold text-teal-900 underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800';

export function AdminStoreHeading({ section }: { section: 'products' | 'orders' }) {
  return <header className="flex flex-wrap items-end justify-between gap-3">
    <div><p className="text-sm font-bold text-teal-800"><bdi dir="ltr">MKS</bdi> / ניהול החנות</p>
      <h1 className="mt-1 text-2xl font-bold text-slate-950">{section === 'products' ? 'מוצרי החנות' : 'הזמנות החנות'}</h1></div>
    <nav aria-label="ניווט ניהול החנות" className="flex gap-4">
      <a className={adminLink} aria-current={section === 'products' ? 'page' : undefined} href="/admin/store">מוצרים</a>
      <a className={adminLink} aria-current={section === 'orders' ? 'page' : undefined} href="/admin/store/orders">הזמנות</a>
    </nav>
  </header>;
}

export function AdminField({ children, label }: { children: ReactNode; label: string }) {
  return <label className="grid min-w-0 gap-1 text-sm font-semibold">{label}{children}</label>;
}

export function AdminNotice({ children, kind = 'info' }: { children: ReactNode; kind?: 'info' | 'error' | 'success' }) {
  return <p className={`rounded-lg p-3 text-sm ${kind === 'error' ? 'bg-red-50 text-red-950' : kind === 'success' ? 'bg-emerald-50 text-emerald-950' : 'bg-slate-100 text-slate-800'}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</p>;
}

export class AdminStoreError extends Error {
  constructor(code: string, public readonly details: unknown) { super(code); }
}

export async function adminStoreApi<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api/admin/store${path}`, { cache: 'no-store', credentials: 'same-origin', ...init });
  const data = await r.json().catch(() => null);
  if (!r.ok || !data) throw new AdminStoreError(data?.error || 'request_failed', data);
  return data;
}

export function jsonWrite(value: unknown): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) };
}
