import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { BookingError, cancelBooking } from '@/lib/booking/server';
import { validCancelToken } from '@/lib/booking/cancel-tokens';
import { CancelRateError, clientIp, takeCancelBudget } from '@/lib/booking/cancel-rate';
import { readBoundedBody } from '@/lib/http/read-body';
import { cancelAppointment } from '@/lib/appointments/cancel';
import { BookingError as TherapyError } from '@/lib/therapists/parent-booking';
import { parentCancelTreatment } from '@/lib/therapists/parent-cancel';
import { getSupabaseAdmin } from '@/lib/supabase';

/** Diagnostic trail for the family's self-service cancel link (no personal data – record id + outcome). */
async function trace(meta: Record<string, unknown>) {
  await getSupabaseAdmin().from('audit_log').insert({ actor_id: null, actor_type: 'parent', action: 'booking_cancel_link', entity_type: meta.kind === 'appointment' ? 'appointment' : meta.kind === 'treatment' ? 'treatment_request' : 'website_booking', entity_id: typeof meta.id === 'string' && /^[0-9a-f-]{36}$/.test(meta.id) ? meta.id : null, metadata: meta }).then(() => null, () => null);
}
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const MAX_BODY = 1024;
// kind defaults to the website booking link (existing messages carry no kind). A confirm must echo the preview's start.
const schema = z.object({
  kind: z.enum(['booking', 'appointment', 'treatment']).default('booking'),
  id: z.string().uuid(), token: z.string().regex(/^[a-f0-9]{64}$/), preview: z.boolean().default(false),
  clinic: z.enum(['pediatrics', 'adhd']).default('pediatrics'), start: z.string().datetime({ offset: true }).max(40).optional(),
}).strict().refine(b => b.preview || !!b.start, { message: 'start_required' });
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
type Result = { cancelled: boolean; already?: true; start?: string };
class Fail extends Error { constructor(public code: string, public status: number) { super(code); } }

async function appointment(id: string, preview: boolean, start?: string): Promise<Result> {
  const db = getSupabaseAdmin();
  const r = await db.from('appointments').select('id,status,scheduled_at,calendar_sync').eq('id', id).maybeSingle();
  if (r.error) throw new Fail('unavailable', 503);
  if (!r.data) throw new Fail('invalid_link', 403);
  if (r.data.status === 'cancelled') return { cancelled: true, already: true };
  if (!['scheduled', 'confirmed'].includes(r.data.status)) throw new Fail('not_cancellable', 409);
  if (Date.parse(r.data.scheduled_at) <= Date.now()) throw new Fail('past_appointment', 409);
  if (preview) return { cancelled: false, start: r.data.scheduled_at };
  const out = await cancelAppointment(id, null, { id: 'parent_link', type: 'parent' }, { expectedStart: start });
  if (out.ok) return out.already ? { cancelled: true, already: true } : { cancelled: true };
  const map: Record<string, [string, number]> = { not_found: ['invalid_link', 403], past: ['past_appointment', 409], changed: ['changed', 409], not_cancellable: ['not_cancellable', 409], foreign_event: ['unavailable', 503] };
  const [code, status] = map[out.error] ?? ['processing', 503];
  throw new Fail(code, status);
}

export async function POST(req: NextRequest) {
  if (req.headers.get('origin') !== req.nextUrl.origin) return reply({ error: 'forbidden' }, 403);
  let meta: Record<string, unknown> = {};
  try {
    await takeCancelBudget(clientIp(req));
    const text = await readBoundedBody(req, MAX_BODY);
    if (text === null) throw new Fail('invalid_link', 400);
    let json: unknown;
    try { json = JSON.parse(text); } catch { throw new Fail('invalid_link', 400); }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new Fail('invalid_link', 400);
    const b = parsed.data;
    meta = { kind: b.kind, id: b.id, preview: b.preview, ...(b.kind === 'booking' ? { clinic: b.clinic } : {}) };
    let result: Result;
    if (b.kind === 'booking') result = await cancelBooking(b.clinic, b.id, b.token, b.preview, b.start);
    else {
      if (!validCancelToken(b.kind, b.id, b.token)) throw new Fail('invalid_link', 403);
      result = b.kind === 'appointment' ? await appointment(b.id, b.preview, b.start) : await parentCancelTreatment(b.id, b.preview, b.start);
    }
    await trace({ ...meta, outcome: result.already ? 'already' : result.cancelled ? 'cancelled' : 'previewed' });
    return reply(result);
  } catch (error) {
    let code = 'unavailable', status = 503;
    if (error instanceof Fail || error instanceof CancelRateError || error instanceof BookingError) { code = error.code; status = error.status; }
    else if (error instanceof TherapyError) { code = error.message; status = error.status; }
    if (code === 'not_found') { code = 'invalid_link'; status = 403; }
    if (code !== 'rate_limited') await trace({ ...meta, outcome: 'error', code });
    return reply({ error: code }, status);
  }
}
