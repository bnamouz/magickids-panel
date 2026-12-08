/**
 * Calendar tasks for the owner: rows in wa_calendar_tasks that an external process adds to the
 * owner's Google Calendar. Only the request type goes into the summary, never message text or medical detail.
 */
import { firstName, last4 } from './guards';

export const CALENDAR_REASONS = ['doctor_request', 'owner_requested', 'callback'] as const;
export type CalendarReason = typeof CALENDAR_REASONS[number];

const LINE_HE = { institute: 'מכון', clinic: 'מרפאה', personal: 'אישי' } as const;
const REASON_HE: Record<CalendarReason, string> = {
  doctor_request: 'בקשה לרופא (מרשם/מכתב/הפניה/טופס)',
  owner_requested: 'מבקש/ת לדבר עם ד״ר נמוז',
  callback: 'בקשה לחזרה טלפונית',
};

export type CalendarTask = { line: 'institute' | 'clinic' | 'personal'; chat_phone: string; first_name: string | null; phone_last4: string; reason: CalendarReason; summary: string };

/** The flag reason (e.g. "doctor_request: prescription") → calendar reason, or null if it is not a calendar reason. */
export function calendarReason(flagReason: string | null | undefined): CalendarReason | null {
  const key = String(flagReason ?? '').split(':')[0].trim();
  return (CALENDAR_REASONS as readonly string[]).includes(key) ? key as CalendarReason : null;
}

/** Builds the task row. kind is a short request type from a fixed list (prescription, letter…), never free text. */
export function buildCalendarTask(args: { line: CalendarTask['line']; chatPhone: string; name: string; reason: CalendarReason; kind?: RequestKind | null }): CalendarTask {
  const kind = args.kind ? ` · ${KIND_HE[args.kind]}` : '';
  const who = firstName(args.name);
  const summary = `וואטסאפ ${LINE_HE[args.line]}: ${REASON_HE[args.reason]}${kind}${who ? ` · ${who}` : ''} · ${last4(args.chatPhone)}`.slice(0, 120);
  return { line: args.line, chat_phone: args.chatPhone, first_name: who, phone_last4: last4(args.chatPhone), reason: args.reason, summary };
}

export type RequestKind = 'prescription' | 'letter' | 'referral' | 'form' | 'other';
const KIND_HE: Record<RequestKind, string> = { prescription: 'מרשם', letter: 'מכתב/אישור', referral: 'הפניה', form: 'טופס', other: 'אחר' };
