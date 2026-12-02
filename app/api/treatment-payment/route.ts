import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { budgetStage3, paymentBase, readStage3Json, setPaymentSession, STAGE3_HEADERS } from '@/lib/payments/stage3';
import { parentAct, parentView, type ParentAction } from '@/lib/therapists/payment-step';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// The parent's personal payment page of one treatment appointment. The link (request id + signed
// token) is the only credential; it works whatever the feature flags say, so that appointments
// already waiting for a choice can always be completed.
const input = z.object({
  id: z.string().uuid(), token: z.string().regex(/^[a-f0-9]{64}$/),
  action: z.enum(['view', 'cash', 'card', 'decline']), share: z.enum(['full', 'deposit', 'balance']).optional(),
}).strict();
const reply = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: STAGE3_HEADERS });

export async function POST(req: NextRequest) {
  if (req.headers.get('origin') !== req.nextUrl.origin) return reply({ error: 'unavailable' }, 403);
  let parsed: ReturnType<typeof input.safeParse>;
  try { parsed = input.safeParse(await readStage3Json(req, 512)); } catch (e) {
    return reply({ error: 'unavailable' }, e instanceof Error && e.message === 'body_too_large' ? 413 : 400);
  }
  if (!parsed.success || (parsed.data.action === 'card') !== (parsed.data.share !== undefined)) return reply({ error: 'invalid' }, 400);
  const { id, token, action, share } = parsed.data;
  try {
    if (!await budgetStage3(req, action === 'view' ? 'view' : 'checkout')) return reply({ error: 'busy' }, 429);
    if (action === 'view') {
      const view = await parentView(id, token);
      return view ? reply({ view }) : reply({ error: 'invalid' }, 404);
    }
    const a: ParentAction = action === 'card' ? { action, share: share! } : { action };
    const done = await parentAct(id, token, a, paymentBase(req.nextUrl.origin));
    if (!done) return reply({ error: 'invalid' }, 404);
    const res = reply({ view: done.view, checkout: done.checkout ?? undefined, error: done.error ?? undefined }, done.error ? 409 : 200);
    // Lets the return route recognise this browser when UPAY sends it back.
    if (done.link) setPaymentSession(res, done.link);
    return res;
  } catch { return reply({ error: 'unavailable' }, 503); }
}
