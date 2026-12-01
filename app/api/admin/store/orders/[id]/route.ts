import { NextRequest } from 'next/server';
import { adminOrderDetail } from '@/lib/store/admin';
import { adminReply, storeAdmin } from '@/lib/store/admin-http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const a = await storeAdmin(req);
  if ('res' in a) return a.res;
  if (!/^[0-9a-f-]{36}$/.test(params.id)) return adminReply({ error: 'not_found' }, 404);
  try {
    const d = await adminOrderDetail(params.id);
    return d ? adminReply(d) : adminReply({ error: 'not_found' }, 404);
  } catch { return adminReply({ error: 'unavailable' }, 503); }
}
