import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentStaff } from '@/lib/admin/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { notifyOnce } from '@/lib/moxo/notification';
import { approveRequest, rejectedText } from '@/lib/booking/adhd-approval';
import { adminCardRecheck, recordCardNotice, resetCardLimits } from '@/lib/payments/adhd-card';

export const dynamic = 'force-dynamic';
const reply = (b: unknown, s = 200) => NextResponse.json(b, { status: s, headers: { 'Cache-Control': 'private, no-store' } });
const limitReset = z.object({ action: z.literal('card_limit_reset'), phone: z.string().trim().regex(/^[+\d() .-]{7,25}$/), childId: z.string().trim().regex(/^[0-9]{9}$/) }).strict();
const body = z.object({ action: z.enum(['proof', 'approve', 'reject', 'card_recheck']), id: z.string().uuid(), note: z.string().trim().max(300).optional() });

export async function POST(req: NextRequest) {
  if (req.headers.get('origin') !== req.nextUrl.origin) return reply({ error: 'forbidden' }, 403);
  const staff = await getCurrentStaff();
  if (!staff || !['admin', 'assistant'].includes(staff.role)) return reply({ error: 'forbidden' }, 403);
  const raw: unknown = await req.json().catch(() => null);
  // Staff recovery for a parent blocked by the card limits: clears that phone/child's buckets (not IP or global).
  if ((raw as { action?: unknown } | null)?.action === 'card_limit_reset') {
    const l = limitReset.safeParse(raw);
    if (!l.success) return reply({ error: 'invalid' }, 400);
    const x = await resetCardLimits(l.data.phone, l.data.childId);
    if (x.ok) await getSupabaseAdmin().from('audit_log').insert({ actor_id: staff.id, actor_type: 'user', action: 'adhd_card_limit_reset', entity_type: 'adhd_payment_request', entity_id: null, metadata: { buckets: x.buckets } }).then(() => null, () => null);
    return x.ok ? reply({ ok: true }) : reply({ error: 'unavailable' }, 503);
  }
  const parsed = body.safeParse(raw);
  if (!parsed.success) return reply({ error: 'invalid' }, 400);
  const { action, id, note } = parsed.data;
  const db = getSupabaseAdmin();
  const row = await db.from('adhd_payment_requests').select('*').eq('id', id).maybeSingle();
  if (row.error) return reply({ error: 'unavailable' }, 503);
  if (!row.data) return reply({ error: 'not_found' }, 404);
  const r = row.data;
  if (action === 'card_recheck') {
    if (r.payment_method !== 'card') return reply({ error: 'not_card' }, 409);
    const c = await adminCardRecheck(id);
    if (!c) return reply({ error: 'unavailable' }, 503);
    return reply({ ok: true, ...c });
  }
  if (action === 'proof') {
    if (!r.proof_path) return reply({ error: 'no_proof' }, 409);
    const url = await db.storage.from('adhd-payments').createSignedUrl(r.proof_path, 300);
    if (url.error) return reply({ error: 'unavailable' }, 503);
    return reply({ url: url.data.signedUrl });
  }
  if (r.status === 'booked') return reply({ error: 'already_booked' }, 409);
  const now = new Date().toISOString();
  if (action === 'approve') {
    // 'card_review': UPAY reported a payment that did not match; staff checked the UPAY console. 'approved': send a new link.
    const from = ['pending', 'approved', 'card_review'];
    if (!from.includes(r.status)) return reply({ error: 'invalid_state' }, 409);
    const card = r.payment_method === 'card';
    const a = await approveRequest(r, { from, actor: { id: staff.id, type: 'user' }, note: note ?? null, action: 'adhd_payment_approved', durable: card });
    if (!a.ok) return a.reason === 'state' ? reply({ error: 'invalid_state' }, 409) : reply({ error: 'unavailable' }, 503);
    if (card) await recordCardNotice(id, a.tokenHash, a.whatsapp);
    return reply({ ok: true, link: a.link, whatsapp: a.whatsapp });
  }
  if (!['pending', 'card_review'].includes(r.status)) return reply({ error: 'invalid_state' }, 409);
  const u = await db.from('adhd_payment_requests').update({ status: 'rejected', booking_token_hash: null, reviewed_at: now, reviewed_by: staff.id, review_note: note ?? null, updated_at: now }).eq('id', id).in('status', ['pending', 'card_review']);
  if (u.error) return reply({ error: 'unavailable' }, 503);
  const whatsapp = await notifyOnce(`adhd-pay:${id}:rejected`, r.phone, rejectedText(r.language, note), { sender: 'institute' });
  await db.from('audit_log').insert({ actor_id: staff.id, actor_type: 'user', action: 'adhd_payment_rejected', entity_type: 'adhd_payment_request', entity_id: id, metadata: { whatsapp } });
  return reply({ ok: true, whatsapp });
}
