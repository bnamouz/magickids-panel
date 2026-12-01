import type { SupabaseClient } from '@supabase/supabase-js';
import type { Store, ChatRow } from './process';
import { PANEL_BODY_MATCH_MS, PANEL_REF_PREFIX, providerAttempted, samePanelBody } from './panel-reply';

/** Supabase (service role) implementation of the bot store. */
export function supabaseStore(db: SupabaseClient): Store {
  return {
    async claim(row) {
      const prev = await db.from('institute_wa_chats').select('chat_phone,paused_until,needs_staff,language').eq('chat_phone', row.chat_phone).maybeSingle();
      if (prev.error) throw new Error('chat_read_failed');
      const at = new Date().toISOString();
      const chat: Record<string, unknown> = { chat_phone: row.chat_phone, chat_id: row.chat_id.slice(0, 80), updated_at: at };
      if (row.name) chat.name = row.name;
      if (row.direction === 'inbound') {
        chat.last_inbound_at = at;
        chat.last_preview = row.body.slice(0, 200) || `[${row.type}]`;
        if (typeof row.meta.language === 'string') chat.language = row.meta.language;
      }
      const up = await db.from('institute_wa_chats').upsert(chat, { onConflict: 'chat_phone' });
      if (up.error) throw new Error('chat_upsert_failed');
      const ins = await db.from('institute_wa_messages').insert({
        chat_phone: row.chat_phone, direction: row.direction, status: row.status, provider_id: row.provider_id,
        reference_id: row.reference_id, body: row.body, type: row.type, mode: row.mode, meta: row.meta,
      }).select('id').single();
      if (ins.error) {
        if (ins.error.code === '23505') return { status: 'duplicate' };
        throw new Error('claim_failed');
      }
      return { status: 'claimed', id: ins.data.id, previous: (prev.data as ChatRow | null) ?? null };
    },
    async recentBot(chat_phone, minutes) {
      const since = new Date(Date.now() - minutes * 60_000).toISOString();
      const r = await db.from('institute_wa_messages').select('id,reference_id,body').eq('chat_phone', chat_phone).eq('direction', 'bot').gte('created_at', since).limit(50);
      if (r.error) throw new Error('recent_failed');
      return r.data ?? [];
    },
    async updateMessage(id, patch) {
      const update: Record<string, unknown> = {};
      if (patch.direction) update.direction = patch.direction;
      if (typeof patch.body === 'string') update.body = patch.body.slice(0, 8000);
      if (patch.status) update.status = patch.status;
      if (patch.send_id !== undefined) update.send_id = patch.send_id;
      if (patch.meta && Object.keys(patch.meta).length) {
        const cur = await db.from('institute_wa_messages').select('meta').eq('id', id).maybeSingle();
        update.meta = { ...((cur.data?.meta as object) ?? {}), ...patch.meta };
      }
      if (!Object.keys(update).length) return;
      const r = await db.from('institute_wa_messages').update(update).eq('id', id);
      if (r.error) throw new Error('update_failed');
    },
    async history(chat_phone, limit, excludeId) {
      const r = await db.from('institute_wa_messages').select('direction,body,status').eq('chat_phone', chat_phone)
        .in('direction', ['inbound', 'bot', 'staff']).neq('id', excludeId).order('created_at', { ascending: false }).limit(limit);
      if (r.error) throw new Error('history_failed');
      return (r.data ?? []).filter((m) => m.direction === 'inbound' || ['sent', 'shadow', 'sending', 'uncertain'].includes(m.status) || (m.direction === 'staff' && m.status === 'received')).reverse();
    },
    async pause(chat_phone, until, reason) {
      const r = await db.from('institute_wa_chats').update({ paused_until: until.toISOString(), paused_reason: reason, last_outbound_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('chat_phone', chat_phone);
      if (r.error) throw new Error('pause_failed');
    },
    async flag(chat_phone, reason) {
      const r = await db.from('institute_wa_chats').update({ needs_staff: true, staff_reason: reason.slice(0, 200), staff_flagged_at: new Date().toISOString(), handled_at: null, updated_at: new Date().toISOString() }).eq('chat_phone', chat_phone);
      if (r.error) throw new Error('flag_failed');
    },
    async reserve(a) {
      const r = await db.rpc('institute_wa_reserve_reply', { p_chat: a.chat_phone, p_body: a.body, p_mode: a.mode, p_type: a.type, p_chat_cap: a.chatCap, p_global_cap: a.globalCap, p_window_minutes: a.windowMinutes, p_meta: a.meta });
      if (r.error || !r.data) return { result: 'reserve_failed' };
      return r.data as { result: string; id?: string; reference_id?: string };
    },
    async matchPanel(e) {
      type Row = { id: string; provider_id: string | null; status: string; body: string | null; meta: Record<string, unknown> | null };
      const cols = 'id,provider_id,status,body,meta';
      let row: Row | undefined, by: 'reference' | 'body';
      if (e.reference_id) {
        // Our own reference (unique per panel send). Any other reference is not a panel reply.
        if (!e.reference_id.startsWith(PANEL_REF_PREFIX)) return null;
        const r = await db.from('institute_wa_messages').select(cols).eq('reference_id', e.reference_id)
          .eq('chat_phone', e.chat_phone).eq('direction', 'staff').maybeSingle();
        if (r.error) throw new Error('panel_match_failed');
        row = (r.data as Row | null) ?? undefined;
        if (row?.provider_id) return { result: 'duplicate' };
        by = 'reference';
      } else {
        // No referenceId at all: identical text to a panel row handed to the provider in the last 3 minutes.
        if (!e.body) return null;
        const since = new Date(Date.now() - PANEL_BODY_MATCH_MS).toISOString();
        const r = await db.from('institute_wa_messages').select(cols).eq('chat_phone', e.chat_phone).eq('direction', 'staff')
          .eq('meta->>via', 'panel').is('provider_id', null).gte('created_at', since).order('created_at', { ascending: true }).limit(20);
        if (r.error) throw new Error('panel_match_failed');
        const same = ((r.data ?? []) as Row[]).filter((m) => providerAttempted(m) && samePanelBody(m.body, e.body));
        row = same.find((m) => m.status !== 'failed') ?? same[0];
        by = 'body';
      }
      // A row that never reached the provider has no legitimate echo: the event takes the normal staff path.
      if (!row || !providerAttempted(row)) return null;
      const up = await db.from('institute_wa_messages').update({ provider_id: e.provider_id, status: 'sent', meta: { ...(row.meta ?? {}), echo_confirmed: by } })
        .eq('id', row.id).is('provider_id', null).select('id');
      if (up.error) { if (up.error.code === '23505') return { result: 'duplicate' }; throw new Error('panel_match_failed'); }
      return up.data?.length ? { result: 'matched', was: row.status, by } : { result: 'duplicate' };
    },
    async ensurePause(chat_phone, until) {
      // Never shortens a longer pause.
      const at = until.toISOString();
      const r = await db.from('institute_wa_chats').update({ paused_until: at, paused_reason: 'staff_takeover', last_outbound_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('chat_phone', chat_phone).or(`paused_until.is.null,paused_until.lt.${at}`);
      if (r.error) throw new Error('pause_failed');
    },
  };
}
