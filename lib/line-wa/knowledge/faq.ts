/**
 * Owner-approved FAQ answers (Supabase table line_wa_knowledge, kind 'faq').
 * Candidates were extracted from past staff answers in the clinic/personal chats, anonymised, and
 * inserted with approved=false. Only rows the owner approved (approved=true) ever reach a prompt,
 * and they are scrubbed again for numbers/e-mails before that.
 */
import { scrubPersonal } from '@/lib/line-wa/privacy';

export type FaqEntry = { slug: string; topic: string | null; question_he: string; answer_he: string; answer_ar: string | null };
export type KnowledgeRow = FaqEntry & { line: string; kind: string; approved: boolean };

export const MAX_FAQ_IN_PROMPT = 40;

/** Keeps only approved FAQ rows for this line (defence in depth: the query already filters). */
export function approvedFaq(rows: KnowledgeRow[], line: 'clinic' | 'personal'): FaqEntry[] {
  return rows
    .filter((r) => r.approved === true && r.kind === 'faq' && (r.line === line || r.line === 'both') && r.question_he?.trim() && r.answer_he?.trim())
    .slice(0, MAX_FAQ_IN_PROMPT)
    .map(({ slug, topic, question_he, answer_he, answer_ar }) => ({ slug, topic, question_he: scrubPersonal(question_he).slice(0, 300), answer_he: scrubPersonal(answer_he).slice(0, 600), answer_ar: answer_ar ? scrubPersonal(answer_ar).slice(0, 600) : null }));
}

export function faqText(faq: FaqEntry[], lang: 'he' | 'ar') {
  return faq.map((f) => `• ש: ${f.question_he}\n  ת: ${lang === 'ar' && f.answer_ar ? f.answer_ar : f.answer_he}`).join('\n');
}
