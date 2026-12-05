import { redirect } from 'next/navigation';
import Link from 'next/link';
import { requireStaff } from '@/lib/admin/auth';
import { loadCaseList, type CaseRow } from '@/lib/intake/case-list';
import { CASE_CATEGORIES, LEGACY_STATUS_CATEGORY, isCaseCategory, type CaseCategory } from '@/lib/intake/case-categories';
import SessionFilters from './SessionFilters';
import CaseWhatsAppButton from '@/components/admin/CaseWhatsAppButton';
import { ArrowLeft, Search, Plus } from 'lucide-react';

export const dynamic = 'force-dynamic';

const CATEGORY_DOT: Record<CaseCategory, string> = {
  parent: 'bg-orange-500', teacher: 'bg-blue-500', self: 'bg-indigo-500', ready: 'bg-emerald-500',
  scheduled: 'bg-teal-600', after_visit: 'bg-violet-500', closed: 'bg-slate-400', cancelled: 'bg-red-500',
};
const STUCK_MS = 3 * 24 * 60 * 60 * 1000;
/** Categories that stay as a card even when empty; the rest (adult track, cancelled) appear once they hold a file. */
const ALWAYS_SHOWN: CaseCategory[] = ['parent', 'teacher', 'ready', 'scheduled', 'after_visit', 'closed'];

export default async function SessionsPage({
  searchParams,
}: {
  searchParams: { q?: string; status?: string; stage?: string; filter?: string };
}) {
  await requireStaff();
  if (searchParams.status === 'profile_ready') redirect('/admin/intake?stage=ready');
  const all = await loadCaseList().catch(() => null);
  const stage = isCaseCategory(searchParams.stage) ? searchParams.stage : LEGACY_STATUS_CATEGORY[searchParams.status ?? ''];
  const stuck = searchParams.filter === 'stuck';
  const q = searchParams.q?.trim().slice(0, 120).toLowerCase();
  // A phone typed with dashes or a leading 0 still finds a number stored as +972.
  const digits = (q ?? '').replace(/\D/g, '').replace(/^0/, '');

  // Search and "stuck" narrow the list first, so the number on every category matches the rows below it.
  const matching = (all ?? []).filter(row =>
    (!stuck || (Date.now() - Date.parse(row.updatedAt) > STUCK_MS && !['closed', 'cancelled'].includes(row.category))) &&
    (!q || [row.childName, row.parentName, row.parentPhone].join(' ').toLowerCase().includes(q) || (digits.length >= 3 && row.parentPhone.replace(/\D/g, '').includes(digits))));
  const count = (id: CaseCategory) => matching.filter(row => row.category === id).length;
  const cards = CASE_CATEGORIES.filter(c => ALWAYS_SHOWN.includes(c.id) || c.id === stage || (all ?? []).some(row => row.category === c.id));
  const sections = cards.filter(c => (stage ? c.id === stage : count(c.id) > 0));
  const href = (id?: CaseCategory) => {
    const params = new URLSearchParams();
    if (searchParams.q) params.set('q', searchParams.q);
    if (stuck) params.set('filter', 'stuck');
    if (id) params.set('stage', id);
    const query = params.toString();
    return '/admin/sessions' + (query ? '?' + query : '');
  };
  const shown = stage ? count(stage) : matching.length;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">תיקי מטופלים</h1>
          <p className="text-slate-500 text-sm mt-1">
            {all === null ? 'התיקים לא נטענו' : `${shown} תיקים${stage ? ` · ${CASE_CATEGORIES.find(c => c.id === stage)!.label}` : ' · מחולקים לפי מצב התיק'}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href="/adults" target="_blank" rel="noopener noreferrer" className="btn-ghost">תיק מבוגר/ת ↗</a>
          <Link
            href="/admin/sessions/new"
            className="btn-primary flex items-center gap-2"
          >
            <Plus size={18} />
            תיק חדש
          </Link>
        </div>
      </div>

      {all === null ? <div className="card text-red-700" role="alert">לא ניתן לטעון כרגע את התיקים. נסו לרענן. אין לראות בכך רשימה ריקה.</div> : <>
        {/* Two even rows on a laptop, a single row on a wide screen, whatever the number of categories in use. */}
        <nav aria-label="חלוקה לפי מצב התיק" style={{ '--half': Math.ceil((cards.length + 1) / 2), '--all': cards.length + 1 } as React.CSSProperties}
          className="grid grid-cols-2 gap-3 mb-4 md:grid-cols-[repeat(var(--half),minmax(0,1fr))] 2xl:grid-cols-[repeat(var(--all),minmax(0,1fr))]">
          <CategoryCard href={href()} label="כל התיקים" value={matching.length} selected={!stage} />
          {cards.map(c => <CategoryCard key={c.id} href={href(c.id)} label={c.label} value={count(c.id)} selected={stage === c.id} dot={CATEGORY_DOT[c.id]} />)}
        </nav>

        <SessionFilters current={{ q: searchParams.q, stage, filter: searchParams.filter }} />

        {sections.every(c => count(c.id) === 0) ? (
          <div className="card p-8 text-center text-slate-500">
            <Search className="mx-auto mb-3 text-slate-300" size={40} />
            {q || stuck ? 'לא נמצאו תיקים התואמים לסינון.' : stage ? 'אין כרגע תיקים במצב הזה.' : 'לא נמצאו תיקים'}
          </div>
        ) : sections.map(c => {
          const rows = matching.filter(row => row.category === c.id);
          // The finished files are kept folded on the full list, so the files that still need work come first.
          return <details key={c.id} open={!!stage || !['closed', 'cancelled'].includes(c.id)} className="card !p-0 mb-4 overflow-hidden group">
            <summary className="flex flex-wrap items-center gap-x-3 gap-y-1 p-4 cursor-pointer select-none bg-slate-50 border-b border-slate-200 group-[:not([open])]:border-b-0">
              <span className={`h-2.5 w-2.5 rounded-full ${CATEGORY_DOT[c.id]}`} aria-hidden="true" />
              <h2 className="text-base font-bold text-slate-800">{c.label}</h2>
              <span className="rounded-full bg-white border border-slate-200 px-2.5 py-0.5 text-sm font-semibold text-slate-700">{rows.length}</span>
              <span className="text-sm text-slate-500">{c.hint}</span>
            </summary>
            {c.id === 'ready' && <p className="px-4 py-2.5 text-sm text-slate-600 border-b border-slate-200">
              קביעת הפגישה נעשית בדף <Link href="/admin/intake?stage=ready" className="font-semibold text-[#01696f] underline">קליטה וזימון לקשב</Link>.
            </p>}
            <CaseTable rows={rows} />
          </details>;
        })}
      </>}
    </div>
  );
}

function CategoryCard({ href, label, value, selected, dot }: { href: string; label: string; value: number; selected: boolean; dot?: string }) {
  return <Link href={href} aria-current={selected ? 'page' : undefined}
    className={'rounded-xl p-3 border transition flex items-center justify-between gap-2 md:block ' + (selected ? 'bg-[#01696f] text-white border-[#01696f]' : 'bg-white text-slate-700 border-slate-200 hover:border-teal-600')}>
    <span className="flex items-start gap-2 text-sm leading-snug md:min-h-[2.5rem]">
      {dot && <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${selected ? 'bg-white' : dot}`} aria-hidden="true" />}
      <span>{label}</span>
    </span>
    <strong className="block text-xl md:text-2xl md:mt-1">{value}</strong>
  </Link>;
}

/** One markup for both layouts: a column grid from md up, a stacked card per file on a phone (no sideways scrolling). */
const ROW_GRID = 'md:grid md:grid-cols-[minmax(11rem,1.5fr)_minmax(7rem,1fr)_8.5rem_minmax(10rem,1.5fr)_7rem_1.5rem] md:items-center md:gap-x-4';
function CaseTable({ rows }: { rows: CaseRow[] }) {
  return <div>
    <div aria-hidden="true" className={`hidden ${ROW_GRID} px-4 py-2.5 border-b border-slate-200 text-sm font-semibold text-slate-600`}>
      <span>ילד/ה</span><span>הורה</span><span>טלפון</span><span>פירוט</span><span>עודכן</span><span />
    </div>
    <ul className="text-sm">
      {rows.map(row => (
        <li key={row.id} className={`${ROW_GRID} relative px-4 py-3 border-b border-slate-100 last:border-b-0 hover:bg-slate-50 transition`}>
          <div className="font-semibold text-slate-800 pl-8 md:pl-0">
            <Link href={`/admin/sessions/${row.id}`} className="hover:text-[#01696f]">
              {row.childName}
            </Link>
            {row.adult && <span className="mr-2 rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-semibold text-indigo-800 whitespace-nowrap">מבוגר/ת</span>}
            <span className="mr-2 align-middle"><CaseWhatsAppButton sessionId={row.id} parentName={row.parentName} childName={row.childName} phone={row.parentPhone} /></span>
            {row.birthDate && (
              <div className="text-xs text-slate-500 font-normal">
                {calcAge(row.birthDate)} · {new Date(row.birthDate).toLocaleDateString('he-IL')}
              </div>
            )}
          </div>
          <div className="text-slate-700 mt-1.5 md:mt-0 inline md:block">
            <span className="sr-only">הורה: </span>{row.adult ? <span className="text-slate-500">הנבדק/ת</span> : row.parentName || '—'}
          </div>
          <div className="text-slate-600 font-mono text-xs whitespace-nowrap inline md:block mr-2 md:mr-0">
            <span className="sr-only">טלפון: </span><span dir="ltr">{row.parentPhone || '—'}</span>
          </div>
          <div className="text-slate-700 mt-1 md:mt-0"><span className="sr-only">פירוט: </span>{row.detail}</div>
          <div className="text-xs text-slate-500 whitespace-nowrap mt-1 md:mt-0"><span className="md:sr-only">עודכן </span>{relativeTime(row.updatedAt)}</div>
          <Link href={`/admin/sessions/${row.id}`} className="absolute left-4 top-3.5 md:static text-[#01696f] hover:text-[#025055]" aria-label={`פתיחת התיק של ${row.childName}`}>
            <ArrowLeft size={16} />
          </Link>
        </li>
      ))}
    </ul>
  </div>;
}

function calcAge(birth_date: string): string {
  const years = Math.floor((Date.now() - new Date(birth_date).getTime()) / (365.25 * 24 * 60 * 60 * 1000));
  return `בן/בת ${years}`;
}

function relativeTime(ts: string): string {
  const diff = Date.now() - new Date(ts).getTime();
  const hours = Math.floor(diff / (60 * 60 * 1000));
  if (hours < 1) return 'לפני פחות משעה';
  if (hours < 24) return `לפני ${hours} שעות`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `לפני ${days} ימים`;
  return new Date(ts).toLocaleDateString('he-IL');
}
