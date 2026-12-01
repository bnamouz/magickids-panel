import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { recordCancelRequest } from '@/lib/store/cancel-request';
import { STORE_HEADERS, storeServiceOpen } from '@/lib/store/flags';
import { ilMobile, readStoreJson, sameOrigin } from '@/lib/store/input';
import { israeliId } from '@/lib/store/pii';
import { budgetStore } from '@/lib/store/rate';
import { ORDER_NUMBER_RE } from '@/lib/store/shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const body = z.object({
  orderNumber: z.string().trim().toUpperCase().regex(ORDER_NUMBER_RE), phone: z.string().max(22),
  name: z.string().trim().min(2).max(100).refine(v => !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v)), idNumber: z.string().max(12),
  reason: z.string().trim().max(500).refine(v => !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v)).optional(),
  lang: z.enum(['he', 'ar', 'en']).optional(),
}).strict();
const reply = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: STORE_HEADERS });

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return reply({ error: 'forbidden' }, 403);
  if (!storeServiceOpen()) return reply({ error: 'store_disabled' }, 404);
  let parsed: ReturnType<typeof body.safeParse>;
  try { parsed = body.safeParse(await readStoreJson(req, 2000)); } catch { return reply({ error: 'invalid' }, 400); }
  if (!parsed.success) return reply({ error: 'invalid' }, 400);
  const phone = ilMobile(parsed.data.phone), idNumber = israeliId(parsed.data.idNumber);
  if (!phone || !idNumber) return reply({ error: 'invalid' }, 400);
  try {
    if (!await budgetStore(req, 'cancel', phone)) return reply({ error: 'rate_limited' }, 429);
    await recordCancelRequest({ orderNumber: parsed.data.orderNumber, name: parsed.data.name, idNumber, phone, reason: parsed.data.reason || null, lang: parsed.data.lang ?? 'he' });
    return reply({ received: true }, 202);
  } catch { return reply({ error: 'unavailable' }, 503); }
}
