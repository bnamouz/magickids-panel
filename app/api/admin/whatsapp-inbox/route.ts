import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentStaff } from '@/lib/admin/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { sendInstituteWhatsAppDocument, sendInstituteWhatsAppText } from '@/lib/whatsapp-ultramsg';
import { readConfig } from '@/lib/institute-wa/guards';
import { panelReplyEnabled, replySchema, sendPanelReply } from '@/lib/institute-wa/panel-reply';
import { panelStore } from '@/lib/institute-wa/panel-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Staff actions on the institute WhatsApp inbox. pause/resume/handled never send; 'reply' sends one staff message
 *  to that existing chat from the institute number only (lib/institute-wa/panel-reply.ts, default off). A reply may
 *  carry photographed pages, which are sent as one PDF document. */
const schema = z.object({
  chat_phone: z.string().regex(/^[0-9]{6,20}$/),
  action: z.enum(['pause', 'resume', 'handled']),
  hours: z.number().int().min(1).max(24 * 30).optional(),
  // Omitted = institute (unchanged contract). clinic/personal act on line_wa_chats.
  line: z.enum(['clinic', 'personal']).optional(),
}).strict();
const headers = { 'Cache-Control': 'no-store' };

export async function POST(req: NextRequest) {
  if (req.headers.get('origin') !== req.nextUrl.origin) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const staff = await getCurrentStaff();
  if (!staff) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const raw = await req.json().catch(() => null);
  if (raw && typeof raw === 'object' && (raw as { action?: unknown }).action === 'reply') return reply(raw, staff);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: 'invalid_request' }, { status: 400 });
  const { chat_phone, action, hours, line } = parsed.data;
  // The personal line holds the owner's own chats: admins only.
  if (line === 'personal' && staff.role !== 'admin') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const now = new Date();
  const update: Record<string, unknown> = action === 'pause'
    ? { paused_until: new Date(now.getTime() + (hours ?? 24 * 7) * 3600_000).toISOString(), paused_reason: 'manual' }
    : action === 'resume'
      ? { paused_until: null, paused_reason: null, ...(line ? { bot_stopped_at: null } : {}) }
      : { needs_staff: false, handled_at: now.toISOString(), handled_by: staff.id };
  const db = getSupabaseAdmin();
  const r = line
    ? await db.from('line_wa_chats').update({ ...update, updated_at: now.toISOString() }).eq('line', line).eq('chat_phone', chat_phone).select('chat_phone').maybeSingle()
    : await db.from('institute_wa_chats').update({ ...update, updated_at: now.toISOString() }).eq('chat_phone', chat_phone).select('chat_phone').maybeSingle();
  if (r.error) return NextResponse.json({ error: 'unavailable' }, { status: 503 });
  if (!r.data) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  return NextResponse.json({ ok: true }, { headers });
}

async function reply(raw: unknown, staff: { id: string; full_name?: string | null }) {
  const parsed = replySchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: 'invalid_request' }, { status: 400, headers });
  if (!panelReplyEnabled()) return NextResponse.json({ error: 'unavailable' }, { status: 503, headers });
  try {
    const r = await sendPanelReply(parsed.data, staff, {
      store: panelStore(getSupabaseAdmin()), config: readConfig(),
      send: ({ toPhone, body, referenceId, document }) => document
        ? sendInstituteWhatsAppDocument({ toPhone, filename: document.filename, base64: document.base64, caption: body, referenceId })
        : sendInstituteWhatsAppText({ toPhone, body, referenceId }),
    });
    return NextResponse.json(r.body, { status: r.http, headers });
  } catch {
    // Any database error before the send: nothing was sent.
    return NextResponse.json({ error: 'unavailable' }, { status: 503, headers });
  }
}
