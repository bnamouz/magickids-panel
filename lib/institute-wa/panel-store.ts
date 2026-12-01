import type { SupabaseClient } from '@supabase/supabase-js';
import type { PanelChat, PanelStore } from './panel-reply';

const MSG = 'institute_wa_messages', CHAT = 'institute_wa_chats';
/** Exact match on a nullable column (PostgREST needs `is` for null). Values are passed back exactly as read. */
const eqOrNull = <Q extends { eq: (c: string, v: string) => Q; is: (c: string, v: null) => Q }>(q: Q, col: string, v: string | null): Q => (v == null ? q.is(col, null) : q.eq(col, v));

/** Supabase (service role) implementation of the panel reply store. No schema changes: uses the existing
 *  unique reference_id for idempotency and meta (jsonb) for via/staff/client_id. Pause and handled writes are
 *  compare-and-set on the live row. */
export function panelStore(db: SupabaseClient): PanelStore {
  return {
    async chat(chat_phone) {
      const r = await db.from(CHAT).select('chat_phone,chat_id,paused_until,paused_reason,last_inbound_at,staff_flagged_at').eq('chat_phone', chat_phone).maybeSingle();
      if (r.error) throw new Error('chat_read_failed');
      return (r.data as PanelChat | null) ?? null;
    },
    async byReference(reference_id) {
      const r = await db.from(MSG).select('id,status').eq('reference_id', reference_id).maybeSingle();
      if (r.error) throw new Error('reference_read_failed');
      return r.data ?? null;
    },
    async countRecent(by, since) {
      let q = db.from(MSG).select('id', { count: 'exact', head: true }).eq('direction', 'staff').eq('meta->>via', 'panel').gte('created_at', since.toISOString());
      q = 'chat_phone' in by ? q.eq('chat_phone', by.chat_phone) : q.eq('meta->>staff_id', by.staff_id);
      const r = await q;
      if (r.error) throw new Error('count_failed');
      return r.count ?? 0;
    },
    async insert(row) {
      const r = await db.from(MSG).insert({ chat_phone: row.chat_phone, direction: 'staff', status: 'sending', reference_id: row.reference_id,
        body: row.body, type: 'chat', mode: row.mode, meta: row.meta }).select('id').single();
      if (r.error) {
        if (r.error.code === '23505') return { status: 'duplicate' };
        throw new Error('insert_failed');
      }
      return { status: 'ok', id: r.data.id };
    },
    async audit(row) {
      const r = await db.from('audit_log').insert({ actor_id: row.actor_id, actor_type: 'user', action: 'institute_wa_staff_reply',
        entity_type: 'institute_wa_message', entity_id: row.message_id, metadata: row.metadata });
      return !r.error;
    },
    async finish(id, patch, onlyIfSending) {
      const update: Record<string, unknown> = { status: patch.status };
      if (patch.send_id !== undefined) update.send_id = patch.send_id;
      if (patch.meta) update.meta = patch.meta;
      let q = db.from(MSG).update(update).eq('id', id);
      if (onlyIfSending) q = q.eq('status', 'sending');
      const r = await q.select('status');
      if (r.error) throw new Error('finish_failed');
      if (r.data?.length) return patch.status;
      const cur = await db.from(MSG).select('status').eq('id', id).maybeSingle();
      return cur.data?.status ?? null;
    },
    async takePause(chat_phone, expected, ours) {
      const q = eqOrNull(eqOrNull(db.from(CHAT).update({ paused_until: ours, paused_reason: 'staff_takeover', updated_at: new Date().toISOString() })
        .eq('chat_phone', chat_phone), 'paused_until', expected.paused_until), 'paused_reason', expected.paused_reason);
      const r = await q.select('chat_phone');
      if (r.error) throw new Error('pause_failed');
      return !!r.data?.length;
    },
    async restorePause(chat_phone, ours, prev) {
      const r = await db.from(CHAT).update({ ...prev, updated_at: new Date().toISOString() }).eq('chat_phone', chat_phone)
        .eq('paused_until', ours).eq('paused_reason', 'staff_takeover');
      if (r.error) throw new Error('restore_failed');
    },
    async otherActive(chat_phone, since, excludeId) {
      const r = await db.from(MSG).select('id', { count: 'exact', head: true }).eq('chat_phone', chat_phone).eq('direction', 'staff')
        .eq('meta->>via', 'panel').in('status', ['sending', 'sent', 'uncertain']).gte('created_at', since).neq('id', excludeId);
      if (r.error) throw new Error('active_failed');
      return (r.count ?? 0) > 0;
    },
    async touchOutbound(chat_phone, at) {
      const r = await db.from(CHAT).update({ last_outbound_at: at, updated_at: new Date().toISOString() }).eq('chat_phone', chat_phone);
      if (r.error) throw new Error('touch_failed');
    },
    async markHandled(chat_phone, staff_id, at, seen) {
      const q = eqOrNull(eqOrNull(db.from(CHAT).update({ needs_staff: false, handled_at: at, handled_by: staff_id, updated_at: new Date().toISOString() })
        .eq('chat_phone', chat_phone), 'last_inbound_at', seen.last_inbound_at), 'staff_flagged_at', seen.staff_flagged_at);
      const r = await q.select('chat_phone');
      if (r.error) throw new Error('handled_failed');
      return !!r.data?.length;
    },
  };
}
