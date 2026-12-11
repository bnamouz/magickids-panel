import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentStaff } from '@/lib/admin/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { readConfig } from '@/lib/institute-wa/guards';
import { readLineConfig } from '@/lib/line-wa/guards';
import { panelReplyEnabled } from '@/lib/institute-wa/panel-reply';
import WhatsAppInboxActions from '@/components/admin/WhatsAppInboxActions';
import WhatsAppInboxReply from '@/components/admin/WhatsAppInboxReply';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'וואטסאפ — תיבת פניות | Magic Kids', robots: { index: false, follow: false } };

type InboxLine = 'institute' | 'clinic' | 'personal';
const LINE_TABS: { line: InboxLine; label: string }[] = [
  { line: 'institute', label: 'המכון 054-402-0043' },
  { line: 'clinic', label: 'המרפאה 054-349-6656' },
  { line: 'personal', label: 'המספר האישי 050-995-5137' },
];
const LINE_TEXT: Record<InboxLine, { title: string; intro: string }> = {
  institute: { title: 'וואטסאפ המכון — תיבת פניות', intro: 'מענה אוטומטי במספר המכון 054-402-0043. הבוט עונה רק בשיחה שבה נשאלה השאלה ואינו מעביר הודעות למספרים אחרים. פניות שדורשות צוות מופיעות ראשונות.' },
  clinic: { title: 'וואטסאפ המרפאה — תיבת פניות', intro: 'מענה אוטומטי במספר מרפאת הילדים 054-349-6656. הבוט עונה רק בשיחה שבה נשאלה השאלה, אינו קובע תורים ואינו נותן ייעוץ רפואי. פניות שדורשות צוות מופיעות ראשונות.' },
  personal: { title: 'המספר האישי — פניות מטופלים', intro: 'המספר האישי 050-995-5137. הבוט שותק מול חברים ומשפחה ומפנה מטופלים בלבד לוואטסאפ המרפאה או המכון. מוצגות רק שיחות שבהן הבוט ענה או שסומנו לטיפול.' },
};

const MODE_LABEL = { off: 'כבוי — הודעות נרשמות בלבד', shadow: 'מצב צל — טיוטות נשמרות ואינן נשלחות', on: 'פעיל — תשובות נשלחות למשפחות' } as const;
const REASON_LABEL: Record<string, string> = {
  auto_reply_cap: 'הגיע למכסת תשובות אוטומטיות בשיחה', global_cap: 'הגיע למכסת התשובות הכללית לשעה', ai_failed: 'הבוט לא הצליח לנסח תשובה',
  urgent: 'פנייה דחופה', complaint: 'תלונה', document_request: 'בקשת מסמך', send_failed: 'שליחה נכשלה', send_uncertain: 'תוצאת שליחה לא ודאית', reply_while_paused: 'ההורה ענה אחרי הודעה ידנית מהצוות',
  distress: 'עדיפות גבוהה: הודעת מצוקה / פגיעה עצמית (נשלחו ער״ן 1201 ומד״א 101)', doctor_request_status: 'שאלה על סטטוס בקשה לרופא',
};
const isDistressChat = (c: { needs_staff?: boolean | null; staff_reason?: string | null }) => !!c.needs_staff && String(c.staff_reason ?? '').startsWith('distress');
function reasonLabel(r: string | null) {
  if (!r) return '';
  const key = r.split(':')[0].trim();
  if (key === 'non_text') return 'הודעה שאינה טקסט (קול/תמונה/מסמך)';
  return REASON_LABEL[key] ? `${REASON_LABEL[key]}${r.includes(':') ? ` — ${r.slice(r.indexOf(':') + 1).trim()}` : ''}` : r;
}
const fmt = (v: string | null) => v ? new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' }).format(new Date(v)) : '';
const local = (p: string) => p.startsWith('972') ? `0${p.slice(3)}` : p;
const clean = (s: string | null) => String(s ?? '').replace(/[\u200b\u2063]/g, '');
/** The PDF a staff reply carried (meta.attachment). Only its name, page count and size are kept, never the file. */
function sentPdf(raw: unknown) {
  const a = raw as { kind?: unknown; filename?: unknown; pages?: unknown; bytes?: unknown } | null;
  if (!a || a.kind !== 'pdf' || typeof a.filename !== 'string' || typeof a.pages !== 'number' || typeof a.bytes !== 'number') return null;
  const size = a.bytes >= 1_000_000 ? `${(a.bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(a.bytes / 1000))} KB`;
  return { filename: clean(a.filename), pages: a.pages, size };
}
const PANEL_STATUS: Record<string, string> = {
  sending: 'בשליחה', failed: 'שליחה נכשלה: ההודעה לא נשלחה', uncertain: 'שליחה לא ודאית',
};

export default async function Page({ searchParams }: { searchParams: { chat?: string; line?: string } }) {
  const staff = await getCurrentStaff();
  if (!staff) redirect('/admin/login?redirect=/admin/whatsapp-inbox');
  const db = getSupabaseAdmin();
  // The personal line holds the owner's own chats: admins only.
  const tabs = LINE_TABS.filter((t) => t.line !== 'personal' || staff.role === 'admin');
  const line: InboxLine = tabs.some((t) => t.line === searchParams.line) ? searchParams.line as InboxLine : 'institute';
  const institute = line === 'institute';
  const { mode, takeoverHours } = institute ? readConfig() : readLineConfig(line);
  const qs = (chatPhone?: string) => `/admin/whatsapp-inbox?${new URLSearchParams({ ...(institute ? {} : { line }), ...(chatPhone ? { chat: chatPhone } : {}) }).toString()}`;
  let chatQuery = institute ? db.from('institute_wa_chats').select('*') : db.from('line_wa_chats').select('*').eq('line', line);
  // Personal line: never list plain personal chats (friends, family), only where the bot acted or staff are needed.
  if (line === 'personal') chatQuery = chatQuery.or('needs_staff.eq.true,auto_reply_count.gt.0,staff_reason.not.is.null');
  const chats = await chatQuery.order('needs_staff', { ascending: false }).order('last_inbound_at', { ascending: false, nullsFirst: false }).limit(200);
  // Distress chats first (high priority), then the database order (needs staff, latest).
  if (chats.data) chats.data.sort((a, b) => Number(isDistressChat(b)) - Number(isDistressChat(a)));
  const selected = /^[0-9]{6,20}$/.test(searchParams.chat ?? '') ? searchParams.chat! : null;
  const chat = selected ? chats.data?.find((c) => c.chat_phone === selected) ?? null : null;
  const messages = !chat ? null : institute
    ? await db.from('institute_wa_messages').select('id,direction,body,type,mode,status,created_at,meta').eq('chat_phone', chat.chat_phone).neq('direction', 'bot_echo').order('created_at', { ascending: false }).order('id', { ascending: false }).limit(200)
    : await db.from('line_wa_messages').select('id,direction,body,type,mode,status,created_at,meta').eq('line', line).eq('chat_phone', chat.chat_phone).neq('direction', 'bot_echo').order('created_at', { ascending: false }).order('id', { ascending: false }).limit(200);
  const now = Date.now();
  const isPaused = (c: { paused_until: string | null; bot_stopped_at?: string | null }) => !!c.bot_stopped_at || (!!c.paused_until && new Date(c.paused_until).getTime() > now);

  return <div className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold text-teal-800">{LINE_TEXT[line].title}</h1>
        <p className="text-sm text-slate-600">{LINE_TEXT[line].intro}</p>
      </div>
      <p className={`rounded-full px-4 py-2 text-sm font-semibold ${mode === 'on' ? 'bg-teal-700 text-white' : mode === 'shadow' ? 'bg-amber-100 text-amber-900' : 'bg-slate-200 text-slate-800'}`}>מצב הבוט: {MODE_LABEL[mode]}</p>
    </div>
    <nav aria-label="קו וואטסאפ" className="flex flex-wrap gap-2">
      {tabs.map((t) => <Link key={t.line} href={t.line === 'institute' ? '/admin/whatsapp-inbox' : `/admin/whatsapp-inbox?line=${t.line}`} aria-current={t.line === line ? 'page' : undefined}
        className={`rounded-full border px-4 py-1.5 text-sm font-semibold ${t.line === line ? 'border-teal-700 bg-teal-700 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}>{t.label}</Link>)}
    </nav>
    {chats.error ? <p role="alert" className="card text-red-700">לא ניתן לטעון את השיחות. יש לוודא שעדכון הטבלאות של בוט הוואטסאפ הוחל במסד הנתונים.</p> :
    <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <nav aria-label="שיחות" className="card max-h-[75vh] space-y-1 overflow-y-auto p-2">
        {!chats.data?.length && <p className="p-3 text-sm">אין שיחות עדיין.</p>}
        {chats.data?.map((c) => <Link key={c.chat_phone} href={qs(c.chat_phone)} aria-current={c.chat_phone === selected ? 'page' : undefined}
          className={`block rounded-xl border p-3 text-sm ${c.chat_phone === selected ? 'border-teal-600 bg-teal-50' : 'border-transparent hover:bg-slate-50'}`}>
          <span className="flex items-center justify-between gap-2"><strong className="truncate">{c.name || local(c.chat_phone)}</strong><small className="shrink-0 text-slate-500">{fmt(c.last_inbound_at)}</small></span>
          <span className="block truncate text-slate-600"><bdi>{clean(c.last_preview)}</bdi></span>
          <span className="mt-1 flex flex-wrap gap-1">
            {isDistressChat(c) && <span className="rounded-full bg-red-700 px-2 py-0.5 text-xs font-semibold text-white">עדיפות גבוהה: מצוקה</span>}
            {c.needs_staff && <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800">דורש צוות</span>}
            {isPaused(c) && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">{c.bot_stopped_at ? 'בוט הופסק' : 'בוט מושהה'}</span>}
          </span>
        </Link>)}
      </nav>
      <section className="card space-y-4" aria-label="שיחה">
        {!chat ? <p className="text-sm text-slate-600">בחרו שיחה מהרשימה.</p> : <>
          <header className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
            <div>
              <h2 className="text-xl font-bold">{chat.name || local(chat.chat_phone)}</h2>
              <p className="text-sm text-slate-600"><span dir="ltr">{local(chat.chat_phone)}</span>{chat.language && ` · ${chat.language === 'ar' ? 'ערבית' : 'עברית'}`}</p>
              {chat.needs_staff && <p className="mt-1 text-sm font-semibold text-red-800">דורש צוות: {reasonLabel(chat.staff_reason)} {chat.staff_flagged_at && `(${fmt(chat.staff_flagged_at)})`}</p>}
              {chat.bot_stopped_at ? <p className="mt-1 text-sm text-amber-900">הבוט הופסק בשיחה זו ב־{fmt(chat.bot_stopped_at)} (ביקשו לדבר עם הרופא). חידוש מענה אוטומטי מפעיל אותו מחדש.</p>
                : isPaused(chat) && <p className="mt-1 text-sm text-amber-900">הבוט מושהה בשיחה זו עד {fmt(chat.paused_until)} ({chat.paused_reason === 'staff_takeover' ? 'צוות כתב בשיחה' : 'השהיה ידנית'})</p>}
              {chat.handled_at && !chat.needs_staff && <p className="mt-1 text-sm text-slate-600">טופל ב־{fmt(chat.handled_at)}</p>}
            </div>
            <WhatsAppInboxActions chatPhone={chat.chat_phone} line={line} paused={isPaused(chat)} needsStaff={!!chat.needs_staff} />
          </header>
          {messages?.error ? <p role="alert" className="text-red-700">לא ניתן לטעון את ההודעות.</p> :
          <ol className="space-y-3">
            {messages?.data?.slice().reverse().map((m) => {
              const shadow = m.direction === 'bot' && m.status === 'shadow';
              const mine = m.direction !== 'inbound';
              const meta = m.meta as { via?: unknown; staff_name?: unknown; skip?: unknown; attachment?: unknown } | null;
              const panel = m.direction === 'staff' && meta?.via === 'panel';
              const staffName = panel && typeof meta?.staff_name === 'string' ? clean(meta.staff_name).trim() : '';
              const panelStatus = panel && m.status !== 'sent' ? (PANEL_STATUS[m.status] ?? 'מצב השליחה אינו ידוע') : '';
              const system = m.direction === 'staff' && (meta as { system?: unknown } | null)?.system === true;
              const label = m.direction === 'inbound' ? 'המשפחה'
                : system ? 'הודעה אוטומטית מהמערכת (אישור/תזכורת)'
                : panel ? (m.status === 'sent' ? 'צוות · נשלח מהמערכת' : 'צוות · מענה מהמערכת')
                : m.direction === 'staff' ? 'צוות (נכתב בטלפון)'
                : shadow ? 'טיוטת בוט — לא נשלחה (מצב צל)'
                : `בוט · ${({ sent: 'נשלח', sending: 'בשליחה', failed: 'שליחה נכשלה', uncertain: 'שליחה לא ודאית' } as Record<string, string>)[m.status] ?? m.status}`;
              const skip = typeof meta?.skip === 'string' ? meta.skip : '';
              const pdf = panel ? sentPdf(meta?.attachment) : null;
              return <li key={m.id} id={`wa-inbox-message-${m.id}`} tabIndex={panel ? -1 : undefined}
                className={`flex scroll-m-4 rounded-2xl focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-teal-700 ${mine ? 'justify-end' : 'justify-start'}`}>
                <div className={`min-w-0 max-w-[85%] rounded-2xl border p-3 text-sm ${panel && m.status === 'failed' ? 'border-red-300 bg-red-50' : panel && m.status === 'uncertain' ? 'border-amber-300 bg-amber-50' : shadow ? 'border-dashed border-amber-500 bg-amber-50' : m.direction === 'inbound' ? 'border-slate-200 bg-white' : m.direction === 'staff' ? 'border-sky-200 bg-sky-50' : 'border-teal-200 bg-teal-50'}`}>
                  <p className="mb-1 break-words text-xs font-semibold text-slate-600">{label}{staffName && <> · <bdi>{staffName}</bdi></>} · {fmt(m.created_at)}{m.type !== 'chat' && !pdf && ` · ${m.type}`}</p>
                  {panelStatus && <p className={`mb-1 text-xs font-bold ${m.status === 'failed' ? 'text-red-800' : m.status === 'uncertain' ? 'text-amber-900' : 'text-slate-700'}`}>{panelStatus}</p>}
                  {pdf && <p className="mb-1 break-words rounded-lg border border-sky-200 bg-white px-2 py-1.5 text-sm text-slate-800">
                    <span className="font-semibold">מסמך PDF מצורף:</span> <bdi>{pdf.filename}</bdi>
                    <span className="text-slate-600"> · {pdf.pages === 1 ? 'עמוד אחד' : `${pdf.pages} עמודים`} · <bdi dir="ltr">{pdf.size}</bdi></span>
                  </p>}
                  {(!pdf || clean(m.body)) && <p className="whitespace-pre-wrap break-words"><bdi>{clean(m.body) || `[${m.type}]`}</bdi></p>}
                  {m.direction === 'inbound' && skip && <p className="mt-1 text-xs text-slate-500">ללא מענה אוטומטי: {({ paused: 'הבוט מושהה', needs_staff: 'ממתין לצוות', ai_failed: 'הבוט לא הצליח לנסח', chat_cap: 'מכסת שיחה', global_cap: 'מכסה כללית' } as Record<string, string>)[skip] ?? skip}</p>}
                </div>
              </li>;
            })}
          </ol>}
          {institute && panelReplyEnabled() && <WhatsAppInboxReply key={chat.chat_phone} chatPhone={chat.chat_phone} needsStaff={!!chat.needs_staff} pauseHours={takeoverHours} />}
        </>}
      </section>
    </div>}
  </div>;
}
