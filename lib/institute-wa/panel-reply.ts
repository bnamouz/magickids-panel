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
/** Best-effort caps: counted from the rows before the insert, not atomic (concurrent requests can exceed them slightly). */
export const PANEL_CHAT_PER_HOUR = 20;
export const PANEL_STAFF_PER_HOUR = 120;
/** A body-only echo (no referenceId) may confirm a panel row created at most this long ago. */
export const PANEL_BODY_MATCH_MS = 3 * 60_000;
/** Errors recorded before the provider call: such a row was never sent and has no legitimate echo. */
export const PRESEND_ERRORS: readonly string[] = ['audit_failed', 'pause_failed'];
/** True when the row was handed to the provider (so a webhook echo of it can exist). */
export function providerAttempted(row: { status: string; meta?: Record<string, unknown> | null }) {
  if (['sending', 'sent', 'uncertain'].includes(row.status)) return true;
  return row.status === 'failed' && !PRESEND_ERRORS.includes(String(row.meta?.error ?? ''));
}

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

export type PanelChat = {
  chat_phone: string; chat_id: string | null; paused_until: string | null; paused_reason: string | null;
  last_inbound_at: string | null; staff_flagged_at: string | null;
};
type Pause = { paused_until: string | null; paused_reason: string | null };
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
  /** Compare-and-set against the live row: sets our takeover pause only where the pause is still exactly `expected`.
   *  false: the row changed since it was read (the caller re-reads). */
  takePause(chat_phone: string, expected: Pause, ours: string): Promise<boolean>;
  /** Puts `prev` back only where paused_until still equals ours. */
  restorePause(chat_phone: string, ours: string, prev: Pause): Promise<void>;
  /** Another panel reply in this chat, created since `since`, in sending/sent/uncertain. */
  otherActive(chat_phone: string, since: string, excludeId: string): Promise<boolean>;
  touchOutbound(chat_phone: string, at: string): Promise<void>;
  /** Marks handled only where last_inbound_at and staff_flagged_at are unchanged since `seen`; false on conflict. */
  markHandled(chat_phone: string, staff_id: string, at: string, seen: { last_inbound_at: string | null; staff_flagged_at: string | null }): Promise<boolean>;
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

  // Silence the bot before the send so it cannot answer in parallel. The pause is taken by compare-and-set on the
  // live row (re-read on conflict), never from a stale snapshot, and a longer pause is never shortened. `ours` carries
  // random microseconds so it identifies this request's pause.
  const until = new Date(now.getTime() + config.takeoverHours * 3600_000);
  const ours = until.toISOString().replace(/Z$/, `${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}Z`);
  let owned: Pause | null = null, cur: Pause | null = chat, settled = false;
  try {
    for (let i = 0; i < 3 && !settled; i++) {
      if (i > 0) cur = await store.chat(chat.chat_phone);
      if (!cur) break;
      if (cur.paused_until && new Date(cur.paused_until).getTime() >= until.getTime()) settled = true; // a longer pause is kept
      else if (await store.takePause(chat.chat_phone, { paused_until: cur.paused_until, paused_reason: cur.paused_reason }, ours)) {
        owned = { paused_until: cur.paused_until, paused_reason: cur.paused_reason }; settled = true;
      }
    }
  } catch { settled = false; }
  if (!settled) {
    await store.finish(ins.id, { status: 'failed', meta: { ...meta, error: 'pause_failed' } }, true).catch(() => null);
    return fail(503, 'unavailable');
  }

  const sent = await deps.send({ toPhone: `+${chat.chat_phone}`, body: input.text, referenceId: ref }).catch(() => ({ ok: false, error: 'send_uncertain' }) as { ok: boolean; id?: string; error?: string });
  let state: PanelStatus = sent.ok ? 'sent' : sent.error === 'send_uncertain' ? 'uncertain' : 'failed';
  if (state === 'sent') await store.finish(ins.id, { status: 'sent', send_id: sent.id?.slice(0, 80) ?? null }, false).catch(() => null);
  else {
    const after = await store.finish(ins.id, { status: state, meta: { ...meta, error: String(sent.error ?? 'unknown').slice(0, 80) } }, true).catch(() => null);
    if (after === 'sent') state = 'sent'; // the webhook echo already proved delivery
  }

  if (state === 'failed') {
    // Only a definitive failure lifts our pause, and only when nobody else relies on it. If unsure, keep it.
    if (owned) {
      const other = await store.otherActive(chat.chat_phone, now.toISOString(), ins.id).catch(() => true);
      if (!other) await store.restorePause(chat.chat_phone, ours, owned).catch(() => null);
    }
  } else await store.touchOutbound(chat.chat_phone, now.toISOString()).catch(() => null);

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
