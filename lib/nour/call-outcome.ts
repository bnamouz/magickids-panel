/**
 * Outcome classification for Nour's post-call webhook (public.nour_calls.outcome).
 *
 * The analysis model often labels any short call "dropped", even when the caller
 * explained what they need and Nour answered. A call is "dropped" only when the
 * caller said nothing meaningful. Calls cut by an ElevenLabs guardrail are
 * "escalated" so the doctor sees them, unless a booking/task already went through.
 *
 * Values stay inside the existing set so no schema change is needed.
 */
export const NOUR_OUTCOMES = ['info_only', 'meeting_booked', 'callback_requested', 'task_created', 'escalated', 'dropped'] as const;
export type NourOutcome = (typeof NOUR_OUTCOMES)[number];

type Turn = { role?: string; message?: string | null; triggered_guardrails?: unknown[] | null };
type ToolCall = { tool_name?: string; params?: unknown; result?: unknown };

export type OutcomeInput = {
  dcOutcome?: unknown;
  durationSec?: number | null;
  transcript?: unknown;
  terminationReason?: string | null;
  toolCalls?: ToolCall[];
};

const FILLER = new Set([
  'hello', 'hi', 'alo', 'allo', 'halo', 'yes', 'ok',
  'הלו', 'אלו', 'כן', 'אה', 'אהה', 'אמ', 'אממ', 'מה',
  'الو', 'ألو', 'آلو', 'هلو', 'اه', 'آه', 'أه', 'آآ', 'آآآ', 'اا', 'نعم', 'أيوا', 'ايوا',
]);

/** True when a caller utterance carries real content (not silence, "..." or a bare "hello?"). */
export function isMeaningfulUtterance(message: unknown): boolean {
  if (typeof message !== 'string') return false;
  const words = message
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '') // Arabic diacritics / tatweel
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (!words.length) return false;
  return words.some((w) => !FILLER.has(w));
}

export function callerSaidSomething(transcript: unknown): boolean {
  if (!Array.isArray(transcript)) return false;
  return (transcript as Turn[]).some((t) => t?.role === 'user' && isMeaningfulUtterance(t.message));
}

/** Guardrail type that ended the call, or null. */
export function guardrailEnded(transcript: unknown, terminationReason?: string | null): string | null {
  const reason = String(terminationReason || '');
  const m = /'([^']+)' guardrail/i.exec(reason);
  if (m) return m[1];
  if (/guardrail/i.test(reason)) return 'guardrail';
  if (!Array.isArray(transcript)) return null;
  for (const t of transcript as Turn[]) {
    const hit = Array.isArray(t?.triggered_guardrails) ? (t.triggered_guardrails[0] as any) : null;
    if (hit) return String(hit.guardrail_type || hit.guardrail_name || 'guardrail');
  }
  return null;
}

function toolSucceeded(result: unknown): boolean {
  if (result == null) return false;
  let r: any = result;
  if (typeof r === 'string') {
    try { r = JSON.parse(r); } catch { return !/error|fail/i.test(r); }
  }
  if (r && typeof r === 'object') {
    if (r.is_error === true || r.error) return false;
    if ('success' in r) return r.success === true;
    if (typeof r.result_value === 'string') return toolSucceeded(r.result_value);
  }
  return true;
}

function outcomeFromTools(toolCalls: ToolCall[] = []): NourOutcome | null {
  const ok = (names: string[]) => toolCalls.some((t) => names.includes(String(t.tool_name)) && toolSucceeded(t.result));
  if (ok(['book_clinic_appointment', 'book_meeting'])) return 'meeting_booked';
  if (ok(['escalate'])) return 'escalated';
  if (ok(['create_task'])) return 'task_created';
  return null;
}

const ACTION: NourOutcome[] = ['meeting_booked', 'task_created', 'callback_requested'];

export function classifyOutcome(input: OutcomeInput): { outcome: NourOutcome; guardrail: string | null } {
  const dc = typeof input.dcOutcome === 'string' && (NOUR_OUTCOMES as readonly string[]).includes(input.dcOutcome)
    ? (input.dcOutcome as NourOutcome)
    : null;
  const fromTools = outcomeFromTools(input.toolCalls);
  const guardrailTool = (input.toolCalls || []).find((t) => t.tool_name === 'guardrail_triggered');
  let guardrail = guardrailEnded(input.transcript, input.terminationReason);
  if (!guardrail && guardrailTool) {
    let p: any = guardrailTool.params;
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch { p = null; } }
    guardrail = String(p?.guardrail_type || p?.trigger_reason || 'guardrail');
  }
  const spoke = callerSaidSomething(input.transcript);

  if (guardrail) {
    // Cut by a guardrail: keep real work that was completed, otherwise flag for the doctor.
    const done = fromTools && ACTION.includes(fromTools) ? fromTools : dc && ACTION.includes(dc) ? dc : null;
    return { outcome: done ?? 'escalated', guardrail };
  }
  if (!spoke) return { outcome: 'dropped', guardrail: null };
  if (dc && dc !== 'dropped') return { outcome: dc, guardrail: null };
  return { outcome: fromTools ?? 'info_only', guardrail: null };
}

const URGENCIES = ['low', 'normal', 'high', 'urgent'] as const;
export type NourUrgency = (typeof URGENCIES)[number];

function parseParams(p: unknown): any {
  if (typeof p === 'string') { try { return JSON.parse(p); } catch { return null; } }
  return p && typeof p === 'object' ? p : null;
}

/**
 * Call urgency: the analysis value, raised to 'urgent' when Nour escalated or
 * created an urgent task (e.g. emergencies, self-harm / distress calls).
 */
export function classifyUrgency(dcUrgency: unknown, toolCalls: ToolCall[] = []): NourUrgency {
  const base: NourUrgency = typeof dcUrgency === 'string' && (URGENCIES as readonly string[]).includes(dcUrgency)
    ? (dcUrgency as NourUrgency)
    : 'normal';
  const urgentTool = toolCalls.some((t) =>
    (t.tool_name === 'escalate' && toolSucceeded(t.result)) ||
    (t.tool_name === 'create_task' && parseParams(t.params)?.urgent === true && toolSucceeded(t.result)));
  return urgentTool ? 'urgent' : base;
}
