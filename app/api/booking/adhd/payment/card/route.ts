import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { CardError, createCardCheckout } from '@/lib/payments/adhd-card';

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
  childName: name, childId: z.string().trim().regex(/^[0-9]{9}$/).refine(v => v !== '000000000'),
  parentName: name, phone: z.string().trim().regex(/^[+\d() .-]{7,25}$/),
  language: z.enum(['he', 'ar', 'en']).default('ar'),
  consent: z.literal(true), website: z.literal(''),
}).strict();
const MAX_BODY = 4_000;

/** Starts a card payment for an ADHD visit: returns the UPAY hosted-form fields. Amount always from amountFor(). */
export async function POST(req: NextRequest) {
  if (req.headers.get('origin') !== req.nextUrl.origin) return reply({ error: 'invalid_body' }, 403);
  if (!(req.headers.get('content-type') ?? '').includes('application/json')) return reply({ error: 'invalid_body' }, 400);
  if (Number(req.headers.get('content-length') || 0) > MAX_BODY) return reply({ error: 'invalid_body' }, 413);
  const secret = process.env.BOOKING_HASH_SECRET;
  if (!secret || secret.length < 32) return reply({ error: 'unavailable' }, 503);
  const text = await req.text().catch(() => '');
  if (text.length > MAX_BODY) return reply({ error: 'invalid_body' }, 413);
  let json: unknown; try { json = JSON.parse(text); } catch { return reply({ error: 'invalid_body' }, 400); }
  const parsed = schema.safeParse(json);
  if (!parsed.success) return reply({ error: 'invalid_body' }, 400);
  const b = parsed.data;
  const digits = b.phone.replace(/\D/g, '');
  const phone = b.phone.startsWith('+') ? `+${digits}` : digits.startsWith('0') ? `+972${digits.slice(1)}` : `+${digits}`;
  if (!/^\+[1-9]\d{6,14}$/.test(phone)) return reply({ error: 'invalid_body' }, 400);
  const baseUrl = (process.env.UPAY_PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, '') || req.nextUrl.origin;
  try {
    const r = await createCardCheckout({ ...b, phone }, { ip: req.ip || req.headers.get('x-real-ip') || 'unknown', baseUrl, secret });
    return reply({ action: r.action, fields: r.fields, reference: r.reference });
  } catch (e) {
    if (e instanceof CardError) return reply({ error: e.code }, e.status);
    return reply({ error: 'unavailable' }, 503);
  }
}
