import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { STORE_HEADERS, storeEnabled } from '@/lib/store/flags';
import { readStoreJson, sameOrigin } from '@/lib/store/input';
import { orderById, orderByToken, publicOrderView } from '@/lib/store/orders';
import { budgetStore } from '@/lib/store/rate';
import { orderSession, setOrderSession } from '@/lib/store/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const body = z.object({ token: z.string().max(64).optional(), lang: z.enum(['he', 'ar', 'en']).optional() }).strict();
const reply = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: STORE_HEADERS });

/** Works with the store flag off too, so already issued orders stay trackable (the flag only stops new checkouts). */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return reply({ error: 'forbidden' }, 403);
  let parsed: ReturnType<typeof body.safeParse>;
  try { parsed = body.safeParse(await readStoreJson(req, 1000)); } catch { return reply({ error: 'invalid' }, 400); }
  if (!parsed.success) return reply({ error: 'invalid' }, 400);
  try {
    if (!await budgetStore(req, 'status')) return reply({ error: 'rate_limited' }, 429);
    const token = parsed.data.token;
    const sessionId = token ? null : orderSession(req);
    const order = token ? await orderByToken(token) : sessionId ? await orderById(sessionId) : null;
    if (!order) return reply({ error: 'not_found' }, 404);
    const res = reply(await publicOrderView(order));
    if (token && storeEnabled()) setOrderSession(res, order.id);
    return res;
  } catch { return reply({ error: 'unavailable' }, 503); }
}
