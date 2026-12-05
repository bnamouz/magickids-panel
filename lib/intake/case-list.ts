import { getSupabaseAdmin } from '@/lib/supabase';
import { adultSessionIds } from './adult';
import { caseCategory, type CaseCategory } from './case-categories';
import { firstRelated, type IntakeAppointment, type QuestionnaireProgress } from './progress';

export type CaseRow = { id: string; status: string; updatedAt: string; childName: string; birthDate: string | null; parentName: string; parentPhone: string; adult: boolean; category: CaseCategory; detail: string };
type Session = { id: string; status: string; updated_at: string; teacher_link_sent_at: string | null;
  patients: unknown; parents: unknown; questionnaires: QuestionnaireProgress[] | null; appointments: IntakeAppointment[] | null };

/** Every patient file with its category, most recently updated first. Throws when the list cannot be read. */
export async function loadCaseList(): Promise<CaseRow[]> {
  const db = getSupabaseAdmin(), sessions: Session[] = [];
  for (let offset = 0; ; offset += 200) {
    const { data, error } = await db.from('intake_sessions')
      .select('id,status,updated_at,teacher_link_sent_at,patients!inner(first_name,last_name,birth_date),parents(full_name,phone),questionnaires(type,is_complete,submitted_at,responses),appointments(id,status,scheduled_at)')
      .order('updated_at', { ascending: false }).order('id', { ascending: true }).range(offset, offset + 199);
    if (error || !data) throw new Error('case_list_unavailable');
    sessions.push(...data as unknown as Session[]);
    if (data.length < 200) break;
  }
  const adults = await adultSessionIds(db), seen = new Set<string>();
  return sessions.filter(s => !seen.has(s.id) && !!seen.add(s.id)).map(s => {
    const child = firstRelated(s.patients as { first_name?: string; last_name?: string; birth_date?: string } | null);
    const parent = firstRelated(s.parents as { full_name?: string; phone?: string } | null);
    return { id: s.id, status: s.status, updatedAt: s.updated_at,
      childName: [child?.first_name, child?.last_name].filter(Boolean).join(' ') || '—', birthDate: child?.birth_date ?? null,
      parentName: parent?.full_name ?? '', parentPhone: parent?.phone ?? '',
      ...caseCategory({ status: s.status, track: adults.has(s.id) ? 'adult' : 'child', teacherLinkSentAt: s.teacher_link_sent_at, questionnaires: s.questionnaires ?? [], appointments: s.appointments ?? [] }) };
  });
}
