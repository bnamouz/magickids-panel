/**
 * Staff replies from /admin/whatsapp-inbox, sent from the institute number (054-402-0043) only.
 * All I/O is injected (store, sender) so the decision path is unit tested.
 *
 * Invariants:
 *  - Only to an existing 1:1 chat in institute_wa_chats (@c.us, not internal/ignored numbers).
 *  - Idempotent per client_id: the row is inserted before sending with reference_id 'mkpanel-<client_id>'
 *    (unique column), so a double click / refresh / retry never sends twice.
 *  - No send without an audit row. A provider timeout is 'uncertain' and never retried.
 *  - The UltraMsg referenceId is the same 'mkpanel-…' value; the message_create echo is matched to this row
 *    (lib/institute-wa/process.ts) instead of being recorded again as a phone-typed staff message.
 */
import { z } from 'zod';
import { INSTITUTE_NUMBER, INTERNAL_NUMBERS, identity, type BotConfig } from './guards';

export const PANEL_REF_PREFIX = 'mkpanel-';
export const PANEL_MAX_CHARS = 1500;
export const PANEL_CHAT_PER_HOUR = 20;
export const PANEL_STAFF_PER_HOUR = 120;

/** Default off; also needs the institute UltraMsg instance. */
export function panelReplyEnabled(env: Record<string, string | undefined> = process.env) {
  return env.INSTITUTE_WA_PANEL_REPLY_ENABLED === '1' && !!env.MAGIC_KIDS_ULTRAMSG_INSTANCE_ID && !!env.MAGIC_KIDS_ULTRAMSG_TOKEN;
}

/** Body comparison for echoes without a referenceId (whitespace/invisible characters ignored). */
export const samePanelBody = (a: string | null, b: string | null) => {
  const n = (s: string | null) => String(s ?? '').replace(/[\u200b\u2063\s]+/g, ' ').trim();
  return !!n(a) && n(a) === n(b);
};
export const panelReference = (clientId: string) => PANEL_REF_PREFIX + clientId.toLowerCase().replace(/-/g, '');

// Control characters except \n; U+2063 is part of the bot marker and must never appear in a staff message.
const FORBIDDEN = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2063]/;
export const replySchema = z.object({
  chat_phone: z.string().regex(/^[0-9]{6,20}$/),
  action: z.literal('reply'),
  text: z.string().max(6000).transform((s) => s.replace(/\r\n?/g, '\n').trim())
    .refine((s) => s.length >= 1 && s.length <= PANEL_MAX_CHARS && !FORBIDDEN.test(s)),
  client_id: z.string().uuid(),
  mark_handled: z.boolean().optional(),
}).strict();
export type ReplyInput = z.infer<typeof replySchema>;

export type PanelChat = { chat_phone: string; chat_id: string | null; paused_until: string | null; paused_reason: string | null };
export type PanelStatus = 'sending' | 'sent' | 'failed' | 'uncertain';
export interface PanelStore {
  chat(chat_phone: string): Promise<PanelChat | null>;
  byReference(reference_id: string): Promise<{ id: string; status: string } | null>;
  /** Panel replies in the last hour, for one chat or one staff member. */
  countRecent(by: { chat_phone: string } | { staff_id: string }, since: Date): Promise<number>;
  insert(row: { chat_phone: string; reference_id: string; body: string; mode: string; meta: Record<string, unknown> }): Promise<{ status: 'ok'; id: string } | { status: 'duplicate' }>;
  audit(row: { actor_id: string; message_id: string; metadata: Record<string, unknown> }): Promise<boolean>;
  /** Final state. onlyIfSending: no-op unless still 'sending' (an echo may already have confirmed it). Returns the row status after the call. */
  finish(id: string, patch: { status: PanelStatus; send_id?: string | null; meta?: Record<string, unknown> }, onlyIfSending: boolean): Promise<string | null>;
  setPause(chat_phone: string, patch: { paused_until?: string | null; paused_reason?: string | null; last_outbound_at?: string }): Promise<void>;
  /** Restores the previous pause unless someone changed it since (paused_until still equals ours). */
  restorePause(chat_phone: string, ours: string, prev: { paused_until: string | null; paused_reason: string | null }): Promise<void>;
  markHandled(chat_phone: string, staff_id: string, at: string): Promise<void>;
}
export type PanelSender = (args: { toPhone: string; body: string; referenceId: string }) => Promise<{ ok: boolean; id?: string; error?: string }>;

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

  const meta = { via: 'panel', staff_id: staff.id, staff_name: String(staff.full_name ?? '').slice(0, 120), client_id: input.client_id, mark_handled: !!input.mark_handled };
  const ins = await store.insert({ chat_phone: chat.chat_phone, reference_id: ref, body: input.text, mode: config.mode, meta });
  if (ins.status === 'duplicate') {
    const row = await store.byReference(ref);
    return { http: 200, body: { ok: true, state: 'duplicate', ...(row ? { message_id: row.id, prior_state: row.status } : {}) } };
  }
  const auditMeta = { length: input.text.length, to_suffix: chat.chat_phone.slice(-4), client_id: input.client_id, mark_handled: !!input.mark_handled };
  if (!await store.audit({ actor_id: staff.id, message_id: ins.id, metadata: { ...auditMeta, state: 'sending' } })) {
    await store.finish(ins.id, { status: 'failed', meta: { ...meta, error: 'audit_failed' } }, true);
    return fail(503, 'unavailable');
  }

  // Silence the bot before the send so it cannot answer in parallel; never shorten a longer (manual) pause.
  const until = new Date(now.getTime() + config.takeoverHours * 3600_000);
  const prevPause = { paused_until: chat.paused_until, paused_reason: chat.paused_reason };
  const keepPrev = !!chat.paused_until && new Date(chat.paused_until) >= until;
  const ours = keepPrev ? chat.paused_until! : until.toISOString();
  if (!keepPrev) {
    try { await store.setPause(chat.chat_phone, { paused_until: ours, paused_reason: 'staff_takeover' }); }
    catch {
      await store.finish(ins.id, { status: 'failed', meta: { ...meta, error: 'pause_failed' } }, true).catch(() => null);
      return fail(503, 'unavailable');
    }
  }

  const sent = await deps.send({ toPhone: `+${chat.chat_phone}`, body: input.text, referenceId: ref }).catch(() => ({ ok: false, error: 'send_uncertain' }) as { ok: boolean; id?: string; error?: string });
  let state: PanelStatus = sent.ok ? 'sent' : sent.error === 'send_uncertain' ? 'uncertain' : 'failed';
  if (state === 'sent') await store.finish(ins.id, { status: 'sent', send_id: sent.id?.slice(0, 80) ?? null }, false).catch(() => null);
  else {
    const after = await store.finish(ins.id, { status: state, meta: { ...meta, error: String(sent.error ?? 'unknown').slice(0, 80) } }, true).catch(() => null);
    if (after === 'sent') state = 'sent'; // the webhook echo already proved delivery
  }

  if (state === 'failed') {
    if (!keepPrev) await store.restorePause(chat.chat_phone, ours, prevPause).catch(() => null);
  } else await store.setPause(chat.chat_phone, { last_outbound_at: now.toISOString() }).catch(() => null);

  // Only a confirmed send closes the case; an uncertain one stays open for staff to check.
  const handled = state === 'sent' && !!input.mark_handled;
  if (handled) await store.markHandled(chat.chat_phone, staff.id, now.toISOString()).catch(() => null);
  await store.audit({ actor_id: staff.id, message_id: ins.id, metadata: { ...auditMeta, state, handled } }).catch(() => false);

  if (state === 'failed') return { http: 502, body: { error: 'send_failed', message_id: ins.id } };
  return { http: 200, body: { ok: true, state, message_id: ins.id, handled } };
}
