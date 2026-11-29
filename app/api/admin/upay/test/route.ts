import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentStaff } from '@/lib/admin/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { upayConfig, isPaymentReference } from '@/lib/payments/upay';
import { adminSummary, createPayment, verifyPayment, type UpayPaymentRow } from '@/lib/payments/upay-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const TEST_AMOUNT = 1;
const TEST_DESCRIPTION = 'עסקת ניסיון – מכון מג׳יק קידס';

async function admin() { const s = await getCurrentStaff(); return s?.role === 'admin' ? s : null; }
async function byReference(reference: string) {
  const { data } = await getSupabaseAdmin().from('upay_payments').select('*').eq('reference', reference).eq('purpose', 'test').maybeSingle();
  return (data as UpayPaymentRow | null) ?? null;
}

/** GET – configuration state and the last test payments, or one by ?ref=. Admin only. */
export async function GET(req: NextRequest) {
  if (!(await admin())) return reply({ error: 'forbidden' }, 403);
  const configured = Boolean(upayConfig());
  const ref = req.nextUrl.searchParams.get('ref');
  try {
    if (ref) {
      if (!isPaymentReference(ref)) return reply({ error: 'invalid_reference' }, 400);
      const row = await byReference(ref);
      return row ? reply({ configured, payment: adminSummary(row) }) : reply({ error: 'not_found' }, 404);
    }
    const { data, error } = await getSupabaseAdmin().from('upay_payments').select('*').eq('purpose', 'test').order('created_at', { ascending: false }).limit(10);
    if (error) return reply({ configured, error: 'db' }, 503);
    return reply({ configured, payments: (data as UpayPaymentRow[]).map(adminSummary) });
  } catch { return reply({ configured, error: 'db' }, 503); }
}

const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), confirm: z.literal(true) }),
  z.object({ action: z.literal('verify'), reference: z.string() }),
]);

/** POST – create a 1 NIS test payment (returns the hosted-form fields) or re-check one with UPAY. Admin only, same origin. */
export async function POST(req: NextRequest) {
  const staff = await admin();
  if (!staff || req.headers.get('origin') !== req.nextUrl.origin) return reply({ error: 'forbidden' }, 403);
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return reply({ error: 'invalid_body' }, 400);
  if (!upayConfig()) return reply({ error: 'not_configured' }, 503);
  try {
    if (body.data.action === 'create') {
      const baseUrl = (process.env.UPAY_PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '') || req.nextUrl.origin;
      const r = await createPayment({ purpose: 'test', amount: TEST_AMOUNT, description: TEST_DESCRIPTION, createdBy: staff.id, baseUrl });
      return reply({ ok: true, reference: r.row.reference, action: r.action, fields: r.fields });
    }
    if (!isPaymentReference(body.data.reference)) return reply({ error: 'invalid_reference' }, 400);
    const row = await byReference(body.data.reference);
    if (!row) return reply({ error: 'not_found' }, 404);
    const v = await verifyPayment(row, { force: true }); // admin re-check: past the cap, still 10 s apart
    return reply({ ok: true, outcome: v.outcome, payment: adminSummary(v.row) });
  } catch (e) {
    const m = e instanceof Error ? e.message : '';
    return reply({ error: m === 'invalid_base_url' ? 'invalid_base_url' : m === 'not_configured' ? 'not_configured' : 'unavailable' }, 503);
  }
}
