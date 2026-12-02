'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';

/** Admin button: the open amount of a finished session was received in cash. */
export default function AdminCashReceived({ id, amount }: { id: string; amount: number }) {
  const router = useRouter();
  const [state, setState] = useState<'idle' | 'busy' | 'error'>('idle');
  async function save() {
    if (!window.confirm(`לסמן שהתקבלו ${amount} ₪ במזומן במכון?`)) return;
    setState('busy');
    try {
      const r = await fetch('/api/admin/treatment-payments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cash_received', id }) });
      if (!r.ok) throw new Error();
      setState('idle'); router.refresh();
    } catch { setState('error'); }
  }
  return <span className="inline-flex flex-wrap items-center gap-2">
    <button type="button" className="btn-ghost min-h-11" disabled={state === 'busy'} onClick={() => void save()}>{state === 'busy' ? 'שומר…' : 'התקבל במזומן'}</button>
    {state === 'error' && <span role="alert" className="text-sm text-red-700">השמירה לא הושלמה. רעננו ונסו שוב.</span>}
  </span>;
}
