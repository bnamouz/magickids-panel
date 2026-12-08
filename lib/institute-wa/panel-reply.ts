/**
 * Staff replies from /admin/whatsapp-inbox, sent from the institute number (054-402-0043) only.
 * All I/O is injected (store, sender) so the decision path is unit tested.
 *
 * Invariants:
 *  - Only to an existing 1:1 chat in institute_wa_chats (@c.us, not internal/ignored numbers).
 *  - Idempotent per client_id: the row is inserted before sending with reference_id 'mkpanel-<client_id>'
 *    (unique column), so a double click / refresh / retry never sends twice.
 *  - No send without an audit row. A provider timeout is 'uncertain' and never retried.
 *  - The UltraMsg referenceId is the same 'mkpanel-…' value; only an echo carrying it is matched to this row
 *    (lib/institute-wa/process.ts). Every other outgoing event is a normal staff message (own row + takeover).
 *  - The takeover pause is taken before the send and kept even if the send fails (staff can resume from the page).
 *  - A reply may carry photographed pages. They are turned into one PDF here (lib/institute-wa/photo-pdf.ts) and sent
 *    as a single document message with the text as its caption. Neither the photos nor the PDF are stored: the row
 *    keeps the caption and, in meta.attachment, the file name, page count and size.
 */
import { z } from 'zod';
import { INSTITUTE_NUMBER, INTERNAL_NUMBERS, identity, type BotConfig } from './guards';
import { PDF_MAX_PAGES, PDF_MAX_PAGE_BYTES, pdfFilename, photosToPdf } from './photo-pdf';

export const PANEL_REF_PREFIX = 'mkpanel-';
export const PANEL_MAX_CHARS = 1500;
/** The provider's limit for the text under a document. */
export const PANEL_CAPTION_MAX_CHARS = 1024;
/** Best-effort caps: counted from the rows before the insert, not atomic (concurrent requests can exceed them slightly). */
export const PANEL_CHAT_PER_HOUR = 20;
export const PANEL_STAFF_PER_HOUR = 120;
/** Failures recorded before the provider HTTP call: such a row was never sent and has no legitimate echo.
 *  'institute_whatsapp_*' are the sender's own pre-flight errors (not configured / identity check). */
export const PRESEND_ERRORS: readonly string[] = ['audit_failed', 'pause_failed'];
export const isPresendError = (error: unknown) => PRESEND_ERRORS.includes(String(error ?? '')) || /^institute_whatsapp_/.test(String(error ?? ''));
/** True when the row may have reached the provider (so a webhook echo of it can exist). meta.provider_called is set
 *  explicitly when the row is finished; a 'sending' row is in flight. */
export function providerAttempted(row: { status: string; meta?: Record<string, unknown> | null }) {
  if (row.meta?.provider_called === false) return false;
  if (['sending', 'sent', 'uncertain'].includes(row.status)) return true;
  return row.status === 'failed' && !isPresendError(row.meta?.error);
}

/** Default off; also needs the institute UltraMsg instance. */
export function panelReplyEnabled(env: Record<string, string | undefined> = process.env) {
  return env.INSTITUTE_WA_PANEL_REPLY_ENABLED === '1' && !!env.MAGIC_KIDS_ULTRAMSG_INSTANCE_ID && !!env.MAGIC_KIDS_ULTRAMSG_TOKEN;
}

export const panelReference = (clientId: string) => PANEL_REF_PREFIX + clientId.toLowerCase().replace(/-/g, '');

// Control characters except \n; U+2063 is part of the bot marker and must never appear in a staff message.
const FORBIDDEN = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2063]/;
const attachmentSchema = z.object({
  filename: z.string().max(300),
  /** Base64 JPEG pages, in order. */
  pages: z.array(z.string().min(100).max(Math.ceil(PDF_MAX_PAGE_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/)).min(1).max(PDF_MAX_PAGES),
}).strict();
export const replySchema = z.object({
  chat_phone: z.string().regex(/^[0-9]{6,20}$/),
  action: z.literal('reply'),
  text: z.string().max(6000).transform((s) => s.replace(/\r\n?/g, '\n').trim()),
  client_id: z.string().uuid(),
  mark_handled: z.boolean().optional(),
  attachment: attachmentSchema.optional(),
}).strict().superRefine((v, ctx) => {
  // With a document the text is its optional caption; without one a text is required.
  const min = v.attachment ? 0 : 1, max = v.attachment ? PANEL_CAPTION_MAX_CHARS : PANEL_MAX_CHARS;
  if (v.text.length < min || v.text.length > max || FORBIDDEN.test(v.text)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['text'], message: 'invalid_text' });
});
export type ReplyInput = z.infer<typeof replySchema>;

export type PanelChat = {
  chat_phone: string; chat_id: string | null; paused_until: string | null; paused_reason: string | null;
  last_inbound_at: string | null; staff_flagged_at: string | null;
};
export type PanelStatus = 'sending' | 'sent' | 'failed' | 'uncertain';
export interface PanelStore {
  chat(chat_phone: string): Promise<PanelChat | null>;
  byReference(reference_id: string): Promise<{ id: string; status: string } | null>;
  /** Panel replies in the last hour, for one chat or one staff member. */
  countRecent(by: { chat_phone: string } | { staff_id: string }, since: Date): Promise<number>;
  insert(row: { chat_phone: string; reference_id: string; body: string; mode: string; meta: Record<string, unknown>; type?: 'chat' | 'document' }): Promise<{ status: 'ok'; id: string } | { status: 'duplicate' }>;
  audit(row: { actor_id: string; message_id: string; metadata: Record<string, unknown> }): Promise<boolean>;
  /** Final state. onlyIfSending: no-op unless still 'sending' (an echo may already have confirmed it). Returns the row status after the call. */
  finish(id: string, patch: { status: PanelStatus; send_id?: string | null; meta?: Record<string, unknown> }, onlyIfSending: boolean): Promise<string | null>;
  /** Conditional update on the live row: sets our takeover pause only where paused_until is null or earlier than
   *  `until`. false: nothing updated (a pause at least as long exists, or it changed). */
  takePause(chat_phone: string, until: string): Promise<boolean>;
  touchOutbound(chat_phone: string, at: string): Promise<void>;
  /** Marks handled only where last_inbound_at and staff_flagged_at are unchanged since `seen`; false on conflict. */
  markHandled(chat_phone: string, staff_id: string, at: string, seen: { last_inbound_at: string | null; staff_flagged_at: string | null }): Promise<boolean>;
}
/** `document` is present for a reply with an attachment: the body is then the caption (possibly empty). */
export type PanelSender = (args: { toPhone: string; body: string; referenceId: string; document?: { filename: string; base64: string } }) => Promise<{ ok: boolean; id?: string; error?: string }>;

export type PanelResult =
  | { http: 200; body: { ok: true; state: 'sent' | 'uncertain'; message_id: string; handled: boolean } }
  | { http: 200; body: { ok: true; state: 'duplicate'; message_id?: string; prior_state?: string } }
  | { http: 400 | 404 | 429 | 503; body: { error: 'invalid_request' | 'not_found' | 'rate_limited' | 'unavailable' } }
  | { http: 502; body: { error: 'send_failed'; message_id: string } };

/** Why this chat must not get a panel reply, or null. Mirrors ignoreReason in guards.ts. */
export function panelBlockReason(chat: PanelChat, cfg: Pick<BotConfig, 'ignore'>): string | null {
  if (!/^\d{8,15}$/.test(chat.chat_phone)) return 'invalid_chat';
  const id = String(chat.chat_id ?? '');
  if (!/^\d{8,15}@c\.us$/i.test(id) || identity(id) !== chat.chat_phone) return 'non_direct';
  if (new Set([INSTITUTE_NUMBER, ...INTERNAL_NUMBERS, ...cfg.ignore]).has(chat.chat_phone)) return 'internal_number';
  return null;
}

const fail = <T extends 400 | 404 | 429 | 503>(http: T, error: 'invalid_request' | 'not_found' | 'rate_limited' | 'unavailable') => ({ http, body: { error } }) as PanelResult;

export async function sendPanelReply(input: ReplyInput, staff: { id: string; full_name?: string | null },
  deps: { store: PanelStore; send: PanelSender; config: BotConfig; now?: () => Date }): Promise<PanelResult> {
  const { store, config } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const ref = panelReference(input.client_id);

  const chat = await store.chat(input.chat_phone);
  if (!chat || panelBlockReason(chat, config)) return fail(404, 'not_found');

  // Same client_id again: report, never send again (checked before the rate limit so a retry is not a 429).
  const prior = await store.byReference(ref);
  if (prior) return { http: 200, body: { ok: true, state: 'duplicate', message_id: prior.id, prior_state: prior.status } };

  const hourAgo = new Date(now.getTime() - 3600_000);
  const [perChat, perStaff] = await Promise.all([store.countRecent({ chat_phone: chat.chat_phone }, hourAgo), store.countRecent({ staff_id: staff.id }, hourAgo)]);
  if (perChat >= PANEL_CHAT_PER_HOUR || perStaff >= PANEL_STAFF_PER_HOUR) return fail(429, 'rate_limited');

  // The PDF is built before anything is written: an unreadable photo is a 400 and leaves no trace.
  let document: { filename: string; base64: string } | undefined, attachment: { kind: 'pdf'; filename: string; pages: number; bytes: number } | undefined;
  if (input.attachment) {
    const built = photosToPdf(input.attachment.pages.map((page) => new Uint8Array(Buffer.from(page, 'base64'))));
    if (!built.ok) return fail(400, 'invalid_request');
    const filename = pdfFilename(input.attachment.filename);
    document = { filename, base64: Buffer.from(built.pdf).toString('base64') };
    attachment = { kind: 'pdf', filename, pages: built.pages, bytes: built.pdf.length };
  }

  const meta = { via: 'panel', staff_id: staff.id, staff_name: String(staff.full_name ?? '').slice(0, 120), client_id: input.client_id, mark_handled: !!input.mark_handled, ...(attachment ? { attachment } : {}) };
  const ins = await store.insert({ chat_phone: chat.chat_phone, reference_id: ref, body: input.text, mode: config.mode, meta, ...(attachment ? { type: 'document' as const } : {}) });
  if (ins.status === 'duplicate') {
    const row = await store.byReference(ref);
    return { http: 200, body: { ok: true, state: 'duplicate', ...(row ? { message_id: row.id, prior_state: row.status } : {}) } };
  }
  const auditMeta = { length: input.text.length, to_suffix: chat.chat_phone.slice(-4), client_id: input.client_id, mark_handled: !!input.mark_handled,
    ...(attachment ? { attachment: { kind: attachment.kind, pages: attachment.pages, bytes: attachment.bytes } } : {}) };
  if (!await store.audit({ actor_id: staff.id, message_id: ins.id, metadata: { ...auditMeta, state: 'sending' } })) {
    await store.finish(ins.id, { status: 'failed', meta: { ...meta, error: 'audit_failed', provider_called: false } }, true);
    return fail(503, 'unavailable');
  }

  // Silence the bot before the send so it cannot answer in parallel: conditional update on the live row, never a
  // decision from the snapshot. If nothing was updated, re-read and go on only if a pause at least as long is live.
  const until = new Date(now.getTime() + config.takeoverHours * 3600_000).toISOString();
  let paused = false;
  try {
    for (let i = 0; i < 3 && !paused; i++) {
      if (await store.takePause(chat.chat_phone, until)) paused = true;
      else {
        const live = await store.chat(chat.chat_phone);
        if (live?.paused_until && new Date(live.paused_until).getTime() >= new Date(until).getTime()) paused = true;
      }
    }
  } catch { paused = false; }
  if (!paused) {
    await store.finish(ins.id, { status: 'failed', meta: { ...meta, error: 'pause_failed', provider_called: false } }, true).catch(() => null);
    return fail(503, 'unavailable');
  }

  const sent = await deps.send({ toPhone: `+${chat.chat_phone}`, body: input.text, referenceId: ref, ...(document ? { document } : {}) }).catch(() => ({ ok: false, error: 'send_uncertain' }) as { ok: boolean; id?: string; error?: string });
  let state: PanelStatus = sent.ok ? 'sent' : sent.error === 'send_uncertain' ? 'uncertain' : 'failed';
  if (state === 'sent') await store.finish(ins.id, { status: 'sent', send_id: sent.id?.slice(0, 80) ?? null }, false).catch(() => null);
  else {
    const error = String(sent.error ?? 'unknown').slice(0, 80);
    const after = await store.finish(ins.id, { status: state, meta: { ...meta, error, provider_called: !isPresendError(error) } }, true).catch(() => null);
    if (after === 'sent') state = 'sent'; // the webhook echo already proved delivery
  }
  // A failed send keeps the takeover pause (no automatic restore); staff can resume the bot from the page.
  if (state !== 'failed') await store.touchOutbound(chat.chat_phone, now.toISOString()).catch(() => null);

  // Only a confirmed send closes the case (an uncertain one stays open), and only if no family message or new flag
  // arrived since the chat was read.
  let handled = false;
  if (state === 'sent' && input.mark_handled) {
    handled = await store.markHandled(chat.chat_phone, staff.id, now.toISOString(), { last_inbound_at: chat.last_inbound_at, staff_flagged_at: chat.staff_flagged_at }).catch(() => false);
  }
  await store.audit({ actor_id: staff.id, message_id: ins.id, metadata: { ...auditMeta, state, handled } }).catch(() => false);

  if (state === 'failed') return { http: 502, body: { error: 'send_failed', message_id: ins.id } };
  return { http: 200, body: { ok: true, state, message_id: ins.id, handled } };
}
