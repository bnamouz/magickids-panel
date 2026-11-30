import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentStaff } from '@/lib/admin/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { adminLink, adminRecheckLink, budgetAdminPaymentLinks, hashLinkToken, LINK_CATEGORIES, newLinkToken, parseStage3Amount,
  paymentBase, paymentLinksEnabled, publicLinkUrl, readStage3Json, stage3Phone, STAGE3_HEADERS, type Link } from '@/lib/payments/stage3';
import type { UpayPaymentRow } from '@/lib/payments/upay-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const reply = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: STAGE3_HEADERS });
const line = (max: number) => z.string().trim().max(max).refine(v => !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v));
const body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), idempotencyKey: z.string().uuid(), category: z.enum(LINK_CATEGORIES), name: line(100),
    note: line(140).optional(), phone: z.string().max(22), language: z.enum(['he', 'ar', 'en']), amount: z.string().max(12) }).strict(),
  z.object({ action: z.enum(['revoke', 'recheck', 'rotate']), id: z.string().uuid() }).strict(),
]);
export async function GET() {
  if ((await getCurrentStaff())?.role !== 'admin') return reply({ error: 'forbidden' }, 403);
  const enabled = paymentLinksEnabled();
  const db = getSupabaseAdmin();
  const rows = await db.from('payment_links').select('*').is('prescription_id', null).order('created_at', { ascending: false }).limit(200);
  if (rows.error) return !enabled && rows.error.code === '42P01' ? reply({ enabled, links: [] }) : reply({ error: 'unavailable' }, 503);
  const links = (rows.data ?? []) as Link[];
  const ids = links.flatMap(l => l.upay_payment_id ? [l.upay_payment_id] : []);
  const payments = ids.length ? await db.from('upay_payments').select('id,target_id,status,reference,upay_cashierid')
    .eq('purpose', 'payment_link').in('id', ids) : null;
  if (payments?.error) return reply({ error: 'unavailable' }, 503);
  const byId = new Map((payments?.data ?? []).map(p => [p.id, p]));
  return reply({ enabled, links: links.map(l => {
    const p = l.upay_payment_id ? byId.get(l.upay_payment_id) : null;
    return adminLink(l, p?.target_id === l.id ? p as UpayPaymentRow : null);
  }) });
}

export async function POST(req: NextRequest) {
  if (req.headers.get('origin') !== req.nextUrl.origin) return reply({ error: 'forbidden' }, 403);
  const staff = await getCurrentStaff();
  if (staff?.role !== 'admin') return reply({ error: 'forbidden' }, 403);
  let parsed: ReturnType<typeof body.safeParse>;
  try { parsed = body.safeParse(await readStage3Json(req, 2000)); } catch { return reply({ error: 'invalid' }, 400); }
  if (!parsed.success) return reply({ error: 'invalid' }, 400);
  const b = parsed.data, db = getSupabaseAdmin();
  try {
    if (!await budgetAdminPaymentLinks(staff.id)) return reply({ error: 'rate_limited' }, 429);
    if (b.action === 'create') {
      if (!paymentLinksEnabled()) return reply({ error: 'unavailable' }, 503);
      const amount_agorot = parseStage3Amount(b.amount), phone = stage3Phone(b.phone);
      if (!amount_agorot || !phone || b.name.length < 2) return reply({ error: 'invalid' }, 400);
      const token = newLinkToken(), url = publicLinkUrl(paymentBase(req.nextUrl.origin), token, b.language);
      const saved = await db.from('payment_links').insert({ category: b.category, note: b.note || null, name: b.name,
        phone, language: b.language, amount_agorot, created_by: staff.id, idempotency_key: b.idempotencyKey,
        token_hash: hashLinkToken(token) }).select('*').single();
      if (saved.error?.code === '23505') return reply({ error: 'already_created' }, 409);
      if (saved.error || !saved.data) return reply({ error: 'unavailable' }, 503);
      return reply({ link: adminLink(saved.data as Link), url }, 201);
    }
    if (b.action === 'recheck') {
      const link = await adminRecheckLink(b.id);
      return link ? reply({ link }) : reply({ error: 'not_found' }, 404);
    }
    if (b.action === 'rotate' && !paymentLinksEnabled()) return reply({ error: 'unavailable' }, 503);
    const token = b.action === 'rotate' ? newLinkToken() : null;
    const base = token ? paymentBase(req.nextUrl.origin) : null;
    const changed = await db.rpc('stage3_change_link', { p_id: b.id, p_actor: staff.id, p_action: b.action,
      p_hash: token ? hashLinkToken(token) : null });
    if (changed.error) return reply({ error: 'unavailable' }, 503);
    if (!changed.data) return reply({ error: 'invalid_state' }, 409);
    if (!token || !base) return reply({ ok: true });
    const current = await db.from('payment_links').select('*').eq('id', b.id).eq('token_hash', hashLinkToken(token)).maybeSingle();
    if (current.error || !current.data) return reply({ error: 'invalid_state' }, 409);
    return reply({ link: adminLink(current.data as Link), url: publicLinkUrl(base, token, current.data.language) });
  } catch { return reply({ error: 'unavailable' }, 503); }
}
