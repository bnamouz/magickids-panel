import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { CardError, createCardCheckout, normalizePhone } from '@/lib/payments/adhd-card';
import { MOXO_STAGES } from '@/lib/booking/payments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store, max-age=0', 'Referrer-Policy': 'no-referrer' };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });
// Same field rules as the bank/Bit proof route (app/api/booking/adhd/payment), JSON instead of multipart.
const name = z.string().trim().min(2).max(100).refine(v => !/[\r\n\x00-\x1f]/.test(v));
const schema = z.object({
  visitType: z.enum(['assessment', 'followup']),
  fund: z.enum(['clalit', 'meuhedet', 'leumit', 'private']),
  moxo: z.boolean(),
  // Absent from pages loaded before the choice existed: those add both stages, as before.
  moxoStages: z.enum(MOXO_STAGES).default('both'),
  childName: name, childId: z.string().trim().regex(/^[0-9]{9}$/).refine(v => v !== '000000000'),
  parentName: name, phone: z.string().trim().regex(/^[+\d() .-]{7,25}$/),
  language: z.enum(['he', 'ar', 'en']).default('ar'),
  consent: z.literal(true), website: z.literal(''),
}).strict();
const MAX_BODY = 4_000;

/** Reads at most MAX_BODY bytes from the stream (never trusts Content-Length); null when larger or unreadable. */
async function readBody(req: NextRequest): Promise<string | null> {
  if (!req.body) return null;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      size += value.length;
      if (size > MAX_BODY) return null;
      chunks.push(value);
    }
  } catch { return null; } finally { reader.cancel().catch(() => {}); }
  const all = new Uint8Array(size); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(all); } catch { return null; }
}

/** Starts a card payment for an ADHD visit: returns the UPAY hosted-form fields. Amount always from amountFor(). */
export async function POST(req: NextRequest) {
  if (req.headers.get('origin') !== req.nextUrl.origin) return reply({ error: 'invalid_body' }, 403);
  if (!(req.headers.get('content-type') ?? '').includes('application/json')) return reply({ error: 'invalid_body' }, 400);
  if (Number(req.headers.get('content-length') || 0) > MAX_BODY) return reply({ error: 'invalid_body' }, 413);
  const secret = process.env.BOOKING_HASH_SECRET;
  if (!secret || secret.length < 32) return reply({ error: 'unavailable' }, 503);
  const text = await readBody(req);
  if (text === null) return reply({ error: 'invalid_body' }, 413);
  let json: unknown; try { json = JSON.parse(text); } catch { return reply({ error: 'invalid_body' }, 400); }
  const parsed = schema.safeParse(json);
  if (!parsed.success) return reply({ error: 'invalid_body' }, 400);
  const b = parsed.data;
  const phone = normalizePhone(b.phone);
  if (!phone) return reply({ error: 'invalid_body' }, 400);
  const baseUrl = (process.env.UPAY_PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '') || req.nextUrl.origin;
  try {
    // Client IP: req.ip only, as in the bank/Bit proof route. On Vercel it is set by the platform edge from the
    // connecting address (client-supplied forwarding headers are not trusted); elsewhere it is undefined and all
    // callers share the 'unknown' IP bucket, which is stricter. Phone, child and global budgets apply regardless.
    const r = await createCardCheckout({ ...b, phone }, { ip: req.ip || 'unknown', baseUrl, secret });
    return reply({ action: r.action, fields: r.fields, reference: r.reference });
  } catch (e) {
    if (e instanceof CardError) return reply({ error: e.code }, e.status);
    return reply({ error: 'unavailable' }, 503);
  }
}
