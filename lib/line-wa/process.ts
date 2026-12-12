/**
 * Webhook event processing for the clinic and personal WhatsApp bots. Same engine and invariants as the
 * institute bot (lib/institute-wa/process.ts); all I/O is injected so every decision path is unit tested.
 *
 * Invariants:
 *  - The only outbound action is a reply to the same 1:1 chat that wrote. Nothing is ever forwarded;
 *    hand-offs tell the sender the right number and flag the chat for staff.
 *  - Each provider message id is claimed once per line (DB unique constraint).
 *  - Our own replies are recognised (marker, 'mkbot-' referenceId, recorded body) and never answered.
 *  - A human message typed on the phone pauses the bot in that chat (takeover). Automated system sends
 *    (confirmations, reminders, Maccabi notices) carry an 'mksys-' referenceId and do not pause it.
 *  - Per-chat and global caps, the burst guard and the per-chat stop are enforced atomically in SQL.
 *  - Model failure → nothing sent, flagged. Send timeout → 'uncertain', never resent.
 *  - Privacy: requests for patient-specific data (results, diagnoses, anyone's appointments or details)
 *    get a fixed template and a staff flag; model replies carrying non-public numbers/e-mails are blocked.
 *    The model sees only public site knowledge and owner-approved FAQ answers.
 */
import { type BotConfig, type WaEvent, classifyOutgoing, detectLanguage, isTextMessage, isVoiceMessage } from '@/lib/institute-wa/guards';
import type { DayOverrides } from '@/lib/booking/schedule';
import { type Line, lineIgnoreReason } from './guards';
import { type CalendarReason, type CalendarTask, type RequestKind, buildCalendarTask } from './calendar';
import { CLINIC_TEMPLATES, type ChatMessage, type ClinicModelReply, buildClinicMessages, bookingMessage, clinicFlagReason, hoursMessage, mentionsBooking, pickSlots, routeClinic, weeklyHours, withMarker } from './clinic';
import { PRIVACY_TEMPLATES, REQUEST_STATUS_TEMPLATES, ownRequestStatus, privateDataRequest } from './privacy';
import { DISTRESS_TEMPLATES, isDistress } from './distress';
import type { FaqEntry } from './knowledge/faq';
import { ADDRESS } from '@/lib/addresses';
import { PERSONAL_TEMPLATES, type PersonalClass, isInsistence, isProfessional, personalClassifierMessages, personalTopic } from './personal';
import { botLinkUrl } from '@/lib/institute-wa/reply';

import { SYSTEM_REF_PREFIX } from '@/lib/whatsapp-system-ref';
export { SYSTEM_REF_PREFIX };

export type LineChat = { chat_phone: string; paused_until: string | null; needs_staff: boolean; language: string | null; bot_stopped_at: string | null };
export type ReserveResult = { result: string; id?: string; reference_id?: string };
export type HistoryItem = { direction: string; body: string | null; status?: string };

export interface LineStore {
  claim(row: { chat_phone: string; chat_id: string; name: string; direction: 'inbound' | 'staff' | 'bot_echo'; status: 'received' | 'matched'; provider_id: string; body: string; type: string; mode: string; meta: Record<string, unknown> }): Promise<{ status: 'claimed'; id: string; previous: LineChat | null } | { status: 'duplicate' }>;
  recentBot(chat_phone: string, minutes: number): Promise<{ id: string; reference_id: string | null; body: string | null }[]>;
  /** Whether the bot replied (or drafted, in shadow) in this chat within the window. */
  botRepliedSince(chat_phone: string, minutes: number): Promise<boolean>;
  updateMessage(id: string, patch: { body?: string; status?: string; meta?: Record<string, unknown>; send_id?: string | null }): Promise<void>;
  history(chat_phone: string, limit: number, excludeId: string): Promise<HistoryItem[]>;
  pause(chat_phone: string, until: Date, reason: 'staff_takeover' | 'manual'): Promise<void>;
  flag(chat_phone: string, reason: string): Promise<void>;
  /** The bot never answers this chat again (until staff resume it in the inbox). */
  stop(chat_phone: string): Promise<void>;
  reserve(args: { chat_phone: string; body: string; mode: 'shadow' | 'on'; type: string; chatCap: number; globalCap: number; windowMinutes: number; meta: Record<string, unknown> }): Promise<ReserveResult>;
  /** Phone matches a clinic patient / parent record. null when unknown (lookup failed). */
  isPatient(chat_phone: string): Promise<boolean | null>;
  /** Inserts a wa_calendar_tasks row; null when an open task for this chat and reason already exists. */
  calendarTask(task: CalendarTask & { mode: 'shadow' | 'on' }): Promise<{ id: string } | null>;
  markTaskSynced(id: string, googleTaskId: string | null): Promise<void>;
}
export type Sender = (args: { toPhone: string; body: string; referenceId: string }) => Promise<{ ok: boolean; id?: string; error?: string }>;
export type OwnerTask = (args: { title: string; callerName?: string; callerPhone?: string }) => Promise<{ taskId: string | null }>;

export type LineDeps = {
  line: Line;
  store: LineStore;
  send: Sender;
  config: BotConfig;
  now?: () => Date;
  transcribe?: (mediaUrl: string) => Promise<string | null>;
  /** Clinic: general questions only. Returns null on any failure. */
  clinicModel?: (messages: ChatMessage[]) => Promise<ClinicModelReply | null>;
  /** Personal: topic of a known patient's message that is not clearly clinical. null on failure. */
  personalClassifier?: (messages: ReturnType<typeof personalClassifierMessages>) => Promise<PersonalClass | null>;
  /** Clinic: free pediatrics slots (ISO) from the booking engine. */
  slots?: () => Promise<string[]>;
  /** Clinic: clinic_day_overrides for the coming days. */
  overrides?: () => Promise<DayOverrides>;
  /** Google Task for the owner (createNourTask). Called only in mode 'on'. */
  ownerTask?: OwnerTask;
  /** Clinic: owner-approved FAQ answers (line_wa_knowledge, approved=true only). */
  faq?: () => Promise<FaqEntry[]>;
};

export type Outcome = { action: string; reason?: string; reply?: string };
type Decision = { reply?: string; flag?: string | null; calendar?: { reason: CalendarReason; kind?: RequestKind }; stop?: boolean; skip?: string; distress?: boolean };

const OWNER_TASK_REASONS: CalendarReason[] = ['doctor_request', 'owner_requested', 'distress'];
const REDIRECT_MEMORY_MINUTES = 30 * 24 * 60;

export async function processLineEvent(e: WaEvent, deps: LineDeps): Promise<Outcome> {
  const { store, config, line } = deps;
  const now = deps.now ?? (() => new Date());
  const ignored = lineIgnoreReason(e, line, config);
  if (ignored) return { action: 'ignored', reason: ignored };

  if (e.fromMe) {
    const recent = await store.recentBot(e.chatPhone, 30);
    const base = classifyOutgoing(e, recent);
    const system = base === 'staff' && !!e.referenceId?.startsWith(SYSTEM_REF_PREFIX);
    const claimed = await store.claim({ chat_phone: e.chatPhone, chat_id: e.chatId, name: '', direction: base, status: base === 'bot_echo' ? 'matched' : 'received', provider_id: e.providerId!, body: e.body, type: e.type, mode: config.mode, meta: { event: e.event, reference_id: e.referenceId, ...(system ? { system: true } : {}) } });
    if (claimed.status === 'duplicate') return { action: 'duplicate' };
    if (base === 'bot_echo') return { action: 'bot_echo' };
    // Automated confirmations/reminders: patients reply to them, so the bot keeps answering that chat.
    if (system) return { action: 'system_send' };
    const until = new Date(now().getTime() + config.takeoverHours * 3600_000);
    await store.pause(e.chatPhone, until, 'staff_takeover');
    return { action: 'staff_takeover', reason: until.toISOString() };
  }

  const claimedLang = detectLanguage(e.body);
  const claimed = await store.claim({ chat_phone: e.chatPhone, chat_id: e.chatId, name: e.name, direction: 'inbound', status: 'received', provider_id: e.providerId!, body: e.body, type: e.type, mode: config.mode, meta: { event: e.event, language: claimedLang } });
  if (claimed.status === 'duplicate') return { action: 'duplicate' };
  if (config.mode === 'off') return { action: 'logged', reason: 'mode_off' };
  const skip = async (reason: string, meta: Record<string, unknown> = {}): Promise<Outcome> => {
    await store.updateMessage(claimed.id, { status: 'skipped', meta: { skip: reason, ...meta } });
    return { action: 'skipped', reason };
  };

  const prev = claimed.previous;
  // Distress while the bot is stopped or a human is chatting: no bot reply (a person is on it), but the
  // owner always gets the high-priority flag and task, overriding any earlier flag.
  const humanOwned = !!prev?.bot_stopped_at || (!!prev?.paused_until && new Date(prev.paused_until) > now());
  if (humanOwned && isTextMessage(e) && isDistress(e.body)) {
    await store.flag(e.chatPhone, 'distress');
    await recordTask(e, { reason: 'distress' }, deps);
    return skip(prev?.bot_stopped_at ? 'stopped' : 'paused', { staff_reason: 'distress', priority: 'high' });
  }
  if (prev?.bot_stopped_at) {
    if (!prev.needs_staff) await store.flag(e.chatPhone, line === 'personal' ? 'owner_requested' : 'reply_while_stopped');
    return skip('stopped');
  }
  if (prev?.paused_until && new Date(prev.paused_until) > now()) {
    // Clinic: a patient reply during a staff pause must not be missed. Personal: the owner is chatting; never flag.
    if (line === 'clinic' && !prev.needs_staff) await store.flag(e.chatPhone, isTextMessage(e) ? 'reply_while_paused' : `reply_while_paused:${e.type}`);
    return skip('paused');
  }
  const flagged = !!prev?.needs_staff;

  let decision: Decision, lang: 'he' | 'ar' = claimedLang;
  if (line === 'clinic') {
    const text = await textOf(e, deps, claimed.id, true);
    lang = text ? detectLanguage(text) : claimedLang;
    decision = await decideClinic(e, text, lang, flagged, claimed.id, deps, now());
  } else {
    const patient = await store.isPatient(e.chatPhone).catch(() => null);
    // Voice notes are transcribed only for known patients (never for friends/family).
    const text = await textOf(e, deps, claimed.id, patient === true);
    lang = text ? detectLanguage(text) : claimedLang;
    decision = await decidePersonal(e, text, lang, flagged, patient === true, deps);
  }

  // owner_requested (stop) and distress always reach the owner, even in a chat already flagged for something else.
  const fresh = !flagged || !!decision.stop || !!decision.distress;
  if (decision.flag && fresh) await store.flag(e.chatPhone, decision.flag);
  if (decision.stop) await store.stop(e.chatPhone);
  if (decision.calendar && fresh) await recordTask(e, decision.calendar, deps);
  if (!decision.reply) return skip(decision.skip ?? 'no_reply', decision.flag ? { staff_reason: decision.flag } : {});
  if (decision.distress) await store.updateMessage(claimed.id, { meta: { distress: true, priority: 'high' } });

  const body = withMarker(decision.reply);
  const mode = config.mode as 'shadow' | 'on';
  const reserved = await store.reserve({ chat_phone: e.chatPhone, body, mode, type: 'chat', chatCap: config.chatCap, globalCap: config.globalCap, windowMinutes: config.windowMinutes, meta: { in_reply_to: claimed.id, staff_reason: decision.flag ?? null, language: lang, line } });
  if (reserved.result !== 'ok' || !reserved.id || !reserved.reference_id) return skip(reserved.result);
  if (mode === 'shadow') return { action: 'shadow', reply: body };

  const sent = await deps.send({ toPhone: `+${e.chatPhone}`, body, referenceId: reserved.reference_id });
  const status = sent.ok ? 'sent' : sent.error === 'send_uncertain' ? 'uncertain' : 'failed';
  await store.updateMessage(reserved.id, { status, send_id: sent.id ?? null, meta: sent.ok ? {} : { error: sent.error } });
  if (!sent.ok) await store.flag(e.chatPhone, `send_${status}`);
  return { action: status, reply: body };
}

async function textOf(e: WaEvent, deps: LineDeps, id: string, mayTranscribe: boolean) {
  if (isTextMessage(e)) return e.body;
  if (mayTranscribe && isVoiceMessage(e) && e.mediaUrl && deps.transcribe) {
    const t = await deps.transcribe(e.mediaUrl).catch(() => null);
    if (t) { await deps.store.updateMessage(id, { body: t, meta: { transcribed: true } }); return t; }
  }
  return '';
}

async function recordTask(e: WaEvent, cal: NonNullable<Decision['calendar']>, deps: LineDeps) {
  const mode = deps.config.mode === 'on' ? 'on' : 'shadow';
  const task = buildCalendarTask({ line: deps.line, chatPhone: e.chatPhone, name: e.name, reason: cal.reason, kind: cal.kind });
  const row = await deps.store.calendarTask({ ...task, mode }).catch(() => null);
  // Shadow: the row records what would be created; no Google Task.
  if (!row || mode !== 'on' || !deps.ownerTask || !OWNER_TASK_REASONS.includes(cal.reason)) return;
  try {
    const r = await deps.ownerTask({ title: task.summary, callerName: task.first_name ?? undefined, callerPhone: `+${e.chatPhone}` });
    await deps.store.markTaskSynced(row.id, r.taskId);
  } catch { /* left unsynced for the external calendar process */ }
}

async function decideClinic(e: WaEvent, text: string, lang: 'he' | 'ar', flagged: boolean, claimedId: string, deps: LineDeps, now: Date): Promise<Decision> {
  if (!text) {
    // Already waiting for staff: don't repeat the "please write" note.
    if (flagged) return { skip: 'needs_staff' };
    return { reply: CLINIC_TEMPLATES.nonText[lang], flag: `non_text:${e.type}` };
  }
  // Distress / self-harm: before every other route, even in a flagged chat. Template only, no model call.
  if (isDistress(text)) return distressDecision('clinic', lang);
  const route = routeClinic(text);
  const flag = clinicFlagReason(route);
  // A flagged chat gets only urgent help and plain information; everything else waits for staff.
  if (flagged && !['urgent', 'booking', 'hours', 'general'].includes(route.kind) && !(route.kind === 'blood' && !route.detail)) return { skip: 'needs_staff' };
  const link = `${lang === 'ar' ? 'حجز دور في عيادة الأطفال' : 'קביעת תור במרפאת הילדים'}:\n${botLinkUrl('pediatrics_booking', lang)}`;
  switch (route.kind) {
    case 'urgent': return { reply: CLINIC_TEMPLATES.urgent[lang], flag };
    case 'private': return { reply: PRIVACY_TEMPLATES.clinic[lang], flag: `${flag}: ${route.privateKind}` };
    case 'request_status': return { reply: REQUEST_STATUS_TEMPLATES.clinic[lang], flag };
    case 'institute': return { reply: CLINIC_TEMPLATES.institute[lang], flag };
    case 'blood': return { reply: route.detail ? CLINIC_TEMPLATES.bloodQuestion[lang] : CLINIC_TEMPLATES.bloodHours[lang], flag };
    case 'doctor': return { reply: `${(CLINIC_TEMPLATES.doctorRequest[route.requestKind] ?? CLINIC_TEMPLATES.doctor)[lang]}\n${botLinkUrl('pediatrics_booking', lang)}`, flag, calendar: { reason: 'doctor_request', kind: route.requestKind } };
    case 'appointment_change': return { reply: CLINIC_TEMPLATES.appointmentChange[lang], flag };
    case 'callback': return { reply: CLINIC_TEMPLATES.callback[lang], flag, calendar: { reason: 'callback' } };
    case 'medical': return { reply: mentionsBooking(text) ? `${CLINIC_TEMPLATES.medical[lang]}\n\n${link}` : CLINIC_TEMPLATES.medical[lang], flag };
    case 'booking': {
      const slots = deps.slots ? await withTimeout(deps.slots(), 8000).catch(() => []) : [];
      return { reply: bookingMessage(lang, pickSlots(slots ?? [], now)) };
    }
    case 'hours': {
      const overrides = deps.overrides ? await withTimeout(deps.overrides(), 5000).catch(() => ({})) : {};
      return { reply: hoursMessage(lang, overrides ?? {}, now) };
    }
    default: {
      if (!deps.clinicModel) return { flag: 'ai_failed', skip: 'ai_failed' };
      const history = await deps.store.history(e.chatPhone, 8, claimedId);
      const faq = deps.faq ? (await withTimeout(deps.faq(), 4000).catch(() => null)) ?? [] : [];
      const m = await deps.clinicModel(buildClinicMessages(lang, history, text, flagged, faq)).catch(() => null);
      if (!m) return { flag: 'ai_failed', skip: 'ai_failed' };
      if (flagged && (m.needs_staff || !m.reply)) return { skip: 'needs_staff' };
      if (m.needs_staff) return { reply: m.reply || CLINIC_TEMPLATES.staff[lang], flag: (m.reason ? `model_needs_staff: ${m.reason}` : 'model_needs_staff').slice(0, 200) };
      return { reply: m.reply };
    }
  }
}

async function decidePersonal(e: WaEvent, text: string, lang: 'he' | 'ar', flagged: boolean, patient: boolean, deps: LineDeps): Promise<Decision> {
  // Non-text from anyone (or an untranscribed voice note): store only.
  if (!text) return { skip: 'personal_non_text' };
  // Distress / self-harm: first, for anyone (friends, family and unknown senders too), overriding the silence.
  if (isDistress(text)) return distressDecision('personal', lang);
  // Doctors and professional colleagues: silence like friends (never redirected to the clinic). Logged only.
  if (isProfessional(text)) return { skip: 'professional' };
  let topic: 'clinic' | 'institute' | 'urgent' | null = personalTopic(text);
  const insist = isInsistence(text);
  const redirected = (patient || topic || insist) ? await deps.store.botRepliedSince(e.chatPhone, REDIRECT_MEMORY_MINUTES) : false;
  const ownerRequested: Decision = { flag: 'owner_requested', stop: true, calendar: { reason: 'owner_requested' }, skip: 'owner_requested' };

  // Explicit insistence on the doctor, from a patient or about a clinical matter: the bot steps aside for good.
  if (insist && (patient || redirected || topic)) return ownerRequested;
  if (!topic && patient && deps.personalClassifier) {
    const c = await deps.personalClassifier(personalClassifierMessages(text)).catch(() => null);
    if (c === 'clinic' || c === 'institute') topic = c;
  }
  // Friends, family, unknown non-clinical senders, and any doubt: completely silent, no flag.
  if (!topic) return { skip: 'personal_silent' };
  if (topic === 'urgent') return flagged ? { reply: PERSONAL_TEMPLATES.urgent[lang] } : { reply: PERSONAL_TEMPLATES.urgent[lang], flag: 'urgent' };
  // Asked again after we already redirected them: hand the chat to the owner, no further bot replies.
  if (redirected) return ownerRequested;
  if (flagged) return { skip: 'needs_staff' };
  // Their own request (visit confirmation, letter, referral…): the staff checks it, no privacy note.
  const own = ownRequestStatus(text);
  if (own) return { reply: REQUEST_STATUS_TEMPLATES.personal[lang], flag: `doctor_request_status: ${own}` };
  // A patient asking for results/diagnoses/appointments: nothing disclosed, polite privacy note, owner sees the flag.
  const privateKind = privateDataRequest(text);
  if (privateKind) return { reply: PRIVACY_TEMPLATES.personal[lang], flag: `private_data_request: ${privateKind}` };
  return { reply: personalRedirect(topic, text, lang) };
}

/** Calm resources template (ERAN 1201, MDA 101) + high-priority staff flag + owner task. No model call. */
function distressDecision(line: Line, lang: 'he' | 'ar'): Decision {
  return { reply: DISTRESS_TEMPLATES[line][lang], flag: 'distress', calendar: { reason: 'distress' }, distress: true };
}

/** The redirect, plus public clinic info (hours/address or the booking link) when that is what was asked. */
function personalRedirect(topic: 'clinic' | 'institute', text: string, lang: 'he' | 'ar') {
  const base = PERSONAL_TEMPLATES[topic][lang];
  if (topic !== 'clinic') return base;
  const route = routeClinic(text).kind;
  if (route === 'booking') return `${base}\n\n${lang === 'ar' ? 'حجز دور في عيادة الأطفال' : 'קביעת תור במרפאת הילדים'}:\n${botLinkUrl('pediatrics_booking', lang)}`;
  if (route === 'hours') return `${base}\n\n${lang === 'ar' ? `عيادة الأطفال، ${ADDRESS.pediatrics.ar}` : `מרפאת הילדים, ${ADDRESS.pediatrics.he}`}:\n${weeklyHours(lang).join('\n')}`;
  return base;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<null>((r) => { timer = setTimeout(() => r(null), ms); })]).finally(() => clearTimeout(timer));
}
