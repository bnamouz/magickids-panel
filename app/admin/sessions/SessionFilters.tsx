'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Search, X } from 'lucide-react';

export default function SessionFilters({
  current,
}: {
  current: { q?: string; stage?: string; filter?: string };
}) {
  const router = useRouter();
  const [q, setQ] = useState(current.q ?? '');

  function updateQuery(patch: Record<string, string | undefined>) {
    const params = new URLSearchParams();
    const next = { ...current, ...patch };
    Object.entries(next).forEach(([k, v]) => {
      if (v) params.set(k, v);
    });
    const query = params.toString();
    router.push('/admin/sessions' + (query ? `?${query}` : ''));
  }

  return (
    <div className="card mb-4 flex flex-wrap gap-3 items-center">
      <form className="relative flex-1 min-w-[220px]" role="search" onSubmit={(e) => { e.preventDefault(); updateQuery({ q: q.trim() || undefined }); }}>
        <Search className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" size={18} aria-hidden="true" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          maxLength={120}
          aria-label="חיפוש שם ילד, הורה או טלפון"
          placeholder="חיפוש שם ילד, הורה או טלפון..."
          className="w-full border border-slate-300 rounded-lg pr-10 pl-3 py-2 focus:outline-none focus:border-[#01696f]"
        />
      </form>

      <button
        type="button"
        aria-pressed={current.filter === 'stuck'}
        onClick={() => updateQuery({ filter: current.filter === 'stuck' ? undefined : 'stuck' })}
        className={`px-3 py-2 rounded-lg text-sm font-medium transition ${
          current.filter === 'stuck'
            ? 'bg-orange-500 text-white'
            : 'bg-orange-50 text-orange-700 hover:bg-orange-100'
        }`}
      >
        רק תקועים (3+ ימים)
      </button>

      {(current.q || current.stage || current.filter) && (
        <button
          type="button"
          onClick={() => { setQ(''); router.push('/admin/sessions'); }}
          className="text-slate-500 hover:text-slate-700 flex items-center gap-1 text-sm"
        >
          <X size={16} /> נקה
        </button>
      )}
    </div>
  );
}
