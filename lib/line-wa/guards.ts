/**
 * Per-line configuration and safety guards for the clinic and personal WhatsApp bots (pure, unit tested).
 * Reuses the institute bot's guards (lib/institute-wa/guards.ts) unchanged and adds line-specific checks.
 * Lessons from the 22.10 and 29.10 loops: never forward, never answer any of our own three numbers,
 * groups, @lid aliases or our own envelopes, and claim every provider message id exactly once.
 */
import { type BotConfig, type WaEvent, INSTITUTE_NUMBER, identity, ignoreReason as instituteIgnoreReason, parseMode } from '@/lib/institute-wa/guards';

export type Line = 'clinic' | 'personal';
export const LINES: Line[] = ['clinic', 'personal'];

export const CLINIC_NUMBER = '972543496656';
export const PERSONAL_NUMBER = '972509955137';
/** All three own numbers. No bot ever answers (or writes to) any of them. */
export const OWN_NUMBERS = [INSTITUTE_NUMBER, PERSONAL_NUMBER, CLINIC_NUMBER] as const;
/** Local display forms used in replies (hand-offs tell the sender the number; we never forward). */
export const LOCAL_NUMBERS = { institute: '054-402-0043', clinic: '054-349-6656', personal: '050-995-5137' } as const;

export const LINE_INFO: Record<Line, { number: string; local: string; env: string; instanceEnv: string; label: string }> = {
  clinic: { number: CLINIC_NUMBER, local: LOCAL_NUMBERS.clinic, env: 'CLINIC_WA', instanceEnv: 'CLINIC_ULTRAMSG_INSTANCE_ID', label: 'וואטסאפ המרפאה' },
  personal: { number: PERSONAL_NUMBER, local: LOCAL_NUMBERS.personal, env: 'PERSONAL_WA', instanceEnv: 'ULTRAMSG_INSTANCE_ID', label: 'המספר האישי' },
};

const LINE_INTERNAL_NAMES = ['מרפאת ד"ר נמוז', 'מרפאת ד״ר נמוז', 'מרפאת ד"ר נמוז בסים', 'מרפאת ד״ר נמוז בסים', 'מרפאת הילדים', 'basem namouz', 'dr namouz', 'عيادة د. نموز'];

function int(value: string | undefined, fallback: number, min: number, max: number) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

/** Mode and caps for one line from CLINIC_WA_* / PERSONAL_WA_* env vars. Mode defaults to shadow. */
export function readLineConfig(line: Line, env: Record<string, string | undefined> = process.env): BotConfig {
  const p = LINE_INFO[line].env;
  return {
    mode: parseMode(env[`${p}_AUTOREPLY`]),
    chatCap: int(env[`${p}_CHAT_CAP`], line === 'personal' ? 2 : 5, 1, 20),
    windowMinutes: int(env[`${p}_CHAT_WINDOW_MINUTES`], 60, 5, 1440),
    globalCap: int(env[`${p}_GLOBAL_CAP`], line === 'personal' ? 20 : 60, 1, 1000),
    takeoverHours: int(env[`${p}_TAKEOVER_HOURS`], 12, 1, 168),
    ignore: String(env[`${p}_IGNORE`] ?? '').split(/[,\s]+/).map(identity).filter(Boolean),
  };
}

/**
 * Why an event on this line must be ignored entirely, or null for a direct 1:1 chat.
 * Everything the institute guard blocks (groups, @lid, status, newsletters, the three own numbers,
 * the looped alias, envelopes, internal names) plus: events whose own side is not this line's number,
 * and the clinic/doctor display names.
 */
export function lineIgnoreReason(e: WaEvent, line: Line, cfg: Pick<BotConfig, 'ignore'>): string | null {
  const base = instituteIgnoreReason(e, cfg);
  if (base) return base;
  if (OWN_NUMBERS.includes(e.chatPhone as typeof OWN_NUMBERS[number])) return 'internal_number';
  // Our side of the chat: inbound → `to`, outgoing → `from`. When present it must be this line.
  const ours = identity(e.fromMe ? e.from : e.to);
  if (ours && ours !== LINE_INFO[line].number) return 'wrong_line';
  if (!e.fromMe && LINE_INTERNAL_NAMES.includes(String(e.name ?? '').trim().toLowerCase())) return 'internal_name';
  return null;
}

/** Last four digits only (calendar tasks never hold the full phone). */
export function last4(phone: string) {
  return String(phone ?? '').replace(/\D/g, '').slice(-4).padStart(4, '0');
}

/** First word of the WhatsApp display name, stripped of anything but letters, max 30 chars. */
export function firstName(name: string) {
  const w = String(name ?? '').trim().split(/\s+/)[0] ?? '';
  const clean = w.replace(/[^\p{L}'"״׳-]/gu, '').slice(0, 30);
  return clean || null;
}
