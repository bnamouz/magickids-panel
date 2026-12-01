import { NextRequest } from 'next/server';
import { z } from 'zod';
import { listCancelRequests, resolveCancelRequest } from '@/lib/store/admin';
import { adminReply, storeAdmin } from '@/lib/store/admin-http';
import { readStoreJson } from '@/lib/store/input';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const body = z.object({ action: z.literal('resolve'), id: z.string().uuid(), note: z.string().trim().max(300).optional() }).strict();

export async function GET(req: NextRequest) {
  const a = await storeAdmin(req);
  if ('res' in a) return a.res;
  try { return adminReply({ requests: await listCancelRequests(req.nextUrl.searchParams.get('open') === '1') }); }
  catch { return adminReply({ error: 'unavailable' }, 503); }
}
/** Resolving erases the encrypted ID number and writes audit_log (store_resolve_cancel RPC). */
export async function POST(req: NextRequest) {
  const a = await storeAdmin(req, true);
  if ('res' in a) return a.res;
  let parsed: ReturnType<typeof body.safeParse>;
  try { parsed = body.safeParse(await readStoreJson(req, 2000)); } catch { return adminReply({ error: 'invalid' }, 400); }
  if (!parsed.success) return adminReply({ error: 'invalid' }, 400);
  try {
    const r = await resolveCancelRequest(parsed.data.id, a.actor, parsed.data.note ?? null);
    return r ? adminReply({ request: r }) : adminReply({ error: 'not_found' }, 404);
  } catch { return adminReply({ error: 'unavailable' }, 503); }
}
