import { NextRequest, NextResponse } from 'next/server';
import { getCurrentStaff, isAdmin } from '@/lib/admin/auth';
import { STORE_HEADERS } from './flags';
import { sameOrigin } from './input';

export const adminReply = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: STORE_HEADERS });
/** Admin role only (SPEC). Mutations also need a same-origin request. Returns the staff id or a ready error response. */
export async function storeAdmin(req: NextRequest, write = false): Promise<{ actor: string } | { res: NextResponse }> {
  if (write && !sameOrigin(req)) return { res: adminReply({ error: 'forbidden' }, 403) };
  const staff = await getCurrentStaff().catch(() => null);
  if (!staff) return { res: adminReply({ error: 'unauthorized' }, 401) };
  if (!isAdmin(staff)) return { res: adminReply({ error: 'forbidden' }, 403) };
  return { actor: staff.id };
}
