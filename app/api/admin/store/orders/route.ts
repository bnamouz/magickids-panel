import { NextRequest } from 'next/server';
import { z } from 'zod';
import { adminOrderDetail, adminRecheck, adminSetStatus, listAdminOrders } from '@/lib/store/admin';
import { adminReply, storeAdmin } from '@/lib/store/admin-http';
import { readStoreJson } from '@/lib/store/input';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('recheck'), id: z.string().uuid() }).strict(),
  z.object({ action: z.literal('set_status'), id: z.string().uuid(), status: z.enum(['shipped', 'delivered', 'cancelled']) }).strict(),
]);

export async function GET(req: NextRequest) {
  const a = await storeAdmin(req);
  if ('res' in a) return a.res;
  const sp = req.nextUrl.searchParams;
  try { return adminReply({ orders: await listAdminOrders({ status: sp.get('status') ?? undefined, q: (sp.get('q') ?? '').slice(0, 40) }) }); }
  catch { return adminReply({ error: 'unavailable' }, 503); }
}
/** Both actions write audit_log (recheck here, set_status inside the store_set_status RPC). */
export async function POST(req: NextRequest) {
  const a = await storeAdmin(req, true);
  if ('res' in a) return a.res;
  let parsed: ReturnType<typeof body.safeParse>;
  try { parsed = body.safeParse(await readStoreJson(req, 1000)); } catch { return adminReply({ error: 'invalid' }, 400); }
  if (!parsed.success) return adminReply({ error: 'invalid' }, 400);
  try {
    if (parsed.data.action === 'recheck') {
      const d = await adminRecheck(parsed.data.id, a.actor);
      return d ? adminReply(d) : adminReply({ error: 'not_found' }, 404);
    }
    const r = await adminSetStatus(parsed.data.id, a.actor, parsed.data.status);
    return r === 'ok' ? adminReply(await adminOrderDetail(parsed.data.id)) : adminReply({ error: r }, r === 'not_found' ? 404 : 409);
  } catch (e) {
    return (e as Error).message === 'lookup_failed' ? adminReply({ error: 'lookup_failed' }, 502) : adminReply({ error: 'unavailable' }, 503);
  }
}
