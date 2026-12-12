import type { SupabaseClient } from '@supabase/supabase-js';
import type { Line } from './guards';
import type { LineChat, LineStore } from './process';
import { type FaqEntry, type KnowledgeRow, MAX_FAQ_IN_PROMPT, approvedFaq } from './knowledge/faq';

const CHAT = 'line_wa_chats', MSG = 'line_wa_messages';

/** Phone forms stored across the clinic tables: 0501234567, +972501234567, 972501234567. */
export function phoneVariants(chatPhone: string) {
  const d = chatPhone.replace(/\D/g, '');
  if (!d.startsWith('972')) return [d, `+${d}`];
  const local = `0${d.slice(3)}`;
  return [local, d, `+${d}`, `${local.slice(0, 3)}-${local.slice(3)}`];
}

/** Supabase (service role) implementation of the line bot store, scoped to one line. */
export function lineStore(db: SupabaseClient, line: Line): LineStore {
  return {
    async claim(row) {
      const prev = await db.from(CHAT).select('chat_phone,paused_until,needs_staff,language,bot_stopped_at').eq('line', line).eq('chat_phone', row.chat_phone).maybeSingle();
      if (prev.error) throw new Error('chat_read_failed');
      const at = new Date().toISOString();
      const chat: Record<string, unknown> = { line, chat_phone: row.chat_phone, chat_id: row.chat_id.slice(0, 80), updated_at: at };
      if (row.name) chat.name = row.name;
      if (row.direction === 'inbound') {
        chat.last_inbound_at = at;
        chat.last_preview = row.body.slice(0, 200) || `[${row.type}]`;
        if (typeof row.meta.language === 'string') chat.language = row.meta.language;
      }
      const up = await db.from(CHAT).upsert(chat, { onConflict: 'line,chat_phone' });
      if (up.error) throw new Error('chat_upsert_failed');
      const ins = await db.from(MSG).insert({ line, chat_phone: row.chat_phone, direction: row.direction, status: row.status, provider_id: row.provider_id, body: row.body, type: row.type, mode: row.mode, meta: row.meta }).select('id').single();
      if (ins.error) {
        if (ins.error.code === '23505') return { status: 'duplicate' };
        throw new Error('claim_failed');
      }
      return { status: 'claimed', id: ins.data.id, previous: (prev.data as LineChat | null) ?? null };
    },
    async recentBot(chat_phone, minutes) {
      const since = new Date(Date.now() - minutes * 60_000).toISOString();
      const r = await db.from(MSG).select('id,reference_id,body').eq('line', line).eq('chat_phone', chat_phone).eq('direction', 'bot').gte('created_at', since).limit(50);
      if (r.error) throw new Error('recent_failed');
      return r.data ?? [];
    },
    async botRepliedSince(chat_phone, minutes) {
      const since = new Date(Date.now() - minutes * 60_000).toISOString();
      const r = await db.from(MSG).select('id', { count: 'exact', head: true }).eq('line', line).eq('chat_phone', chat_phone).eq('direction', 'bot')
        .in('status', ['shadow', 'sending', 'sent', 'uncertain']).gte('created_at', since);
      if (r.error) throw new Error('recent_failed');
      return (r.count ?? 0) > 0;
    },
    async updateMessage(id, patch) {
      const update: Record<string, unknown> = {};
      if (typeof patch.body === 'string') update.body = patch.body.slice(0, 8000);
      if (patch.status) update.status = patch.status;
      if (patch.send_id !== undefined) update.send_id = patch.send_id;
      if (patch.meta && Object.keys(patch.meta).length) {
        const cur = await db.from(MSG).select('meta').eq('id', id).maybeSingle();
        update.meta = { ...((cur.data?.meta as object) ?? {}), ...patch.meta };
      }
      if (!Object.keys(update).length) return;
      const r = await db.from(MSG).update(update).eq('id', id);
      if (r.error) throw new Error('update_failed');
    },
    async history(chat_phone, limit, excludeId) {
      const r = await db.from(MSG).select('direction,body,status').eq('line', line).eq('chat_phone', chat_phone)
        .in('direction', ['inbound', 'bot', 'staff']).neq('id', excludeId).order('created_at', { ascending: false }).limit(limit);
      if (r.error) throw new Error('history_failed');
      return (r.data ?? []).filter((m) => m.direction === 'inbound' || ['sent', 'shadow', 'sending', 'uncertain'].includes(m.status) || (m.direction === 'staff' && m.status === 'received')).reverse();
    },
    async pause(chat_phone, until, reason) {
      const at = new Date().toISOString(), iso = until.toISOString();
      // Never shortens a pause (a 7-day manual pause is kept).
      const r = await db.from(CHAT).update({ paused_until: iso, paused_reason: reason, updated_at: at }).eq('line', line).eq('chat_phone', chat_phone).or(`paused_until.is.null,paused_until.lt.${iso}`);
      if (r.error) throw new Error('pause_failed');
      const o = await db.from(CHAT).update({ last_outbound_at: at, updated_at: at }).eq('line', line).eq('chat_phone', chat_phone);
      if (o.error) throw new Error('pause_failed');
      // A staff reply answers the open flag: mark it handled so reports and the inbox show it as done.
      if (reason === 'staff_takeover') {
        const h = await db.from(CHAT).update({ needs_staff: false, handled_at: at, updated_at: at }).eq('line', line).eq('chat_phone', chat_phone).eq('needs_staff', true);
        if (h.error) throw new Error('pause_failed');
      }
    },
    async flag(chat_phone, reason) {
      const at = new Date().toISOString();
      const r = await db.from(CHAT).update({ needs_staff: true, staff_reason: reason.slice(0, 200), staff_flagged_at: at, handled_at: null, updated_at: at }).eq('line', line).eq('chat_phone', chat_phone);
      if (r.error) throw new Error('flag_failed');
    },
    async stop(chat_phone) {
      const at = new Date().toISOString();
      const r = await db.from(CHAT).update({ bot_stopped_at: at, updated_at: at }).eq('line', line).eq('chat_phone', chat_phone).is('bot_stopped_at', null);
      if (r.error) throw new Error('stop_failed');
    },
    async reserve(a) {
      const r = await db.rpc('line_wa_reserve_reply', { p_line: line, p_chat: a.chat_phone, p_body: a.body, p_mode: a.mode, p_type: a.type, p_chat_cap: a.chatCap, p_global_cap: a.globalCap, p_window_minutes: a.windowMinutes, p_meta: a.meta });
      if (r.error || !r.data) return { result: 'reserve_failed' };
      return r.data as { result: string; id?: string; reference_id?: string };
    },
    async isPatient(chat_phone) {
      const v = phoneVariants(chat_phone);
      const [cp1, cp2, parents] = await Promise.all([
        db.from('clinic_patients').select('id', { count: 'exact', head: true }).is('archived_at', null).in('phone1', v),
        db.from('clinic_patients').select('id', { count: 'exact', head: true }).is('archived_at', null).in('phone2', v),
        db.from('parents').select('patient_id', { count: 'exact', head: true }).in('phone', v),
      ]);
      const counts = [cp1, cp2, parents];
      if (counts.some((c) => (c.count ?? 0) > 0)) return true;
      return counts.every((c) => !c.error) ? false : null;
    },
    async calendarTask(task) {
      const r = await db.from('wa_calendar_tasks').insert(task).select('id').single();
      if (r.error) { if (r.error.code === '23505') return null; throw new Error('calendar_task_failed'); }
      return { id: r.data.id };
    },
    async markTaskSynced(id, googleTaskId) {
      const r = await db.from('wa_calendar_tasks').update({ synced_at: new Date().toISOString(), google_task_id: googleTaskId?.slice(0, 200) ?? null }).eq('id', id);
      if (r.error) throw new Error('calendar_task_failed');
    },
  };
}

/** Owner-approved FAQ answers for this line (approved=true only), cached briefly per instance. */
const faqCache = new Map<Line, { at: number; rows: FaqEntry[] }>();
export async function loadApprovedFaq(db: SupabaseClient, line: Line, ttlMs = 5 * 60_000): Promise<FaqEntry[]> {
  const hit = faqCache.get(line);
  if (hit && Date.now() - hit.at < ttlMs) return hit.rows;
  const r = await db.from('line_wa_knowledge').select('slug,topic,question_he,answer_he,answer_ar,line,kind,approved')
    .eq('approved', true).eq('kind', 'faq').in('line', [line, 'both']).order('evidence_count', { ascending: false }).limit(MAX_FAQ_IN_PROMPT);
  if (r.error) return hit?.rows ?? [];
  const rows = approvedFaq((r.data ?? []) as KnowledgeRow[], line);
  faqCache.set(line, { at: Date.now(), rows });
  return rows;
}
