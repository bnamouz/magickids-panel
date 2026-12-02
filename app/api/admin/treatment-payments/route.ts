import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentStaff } from '@/lib/admin/auth';
import { adminCashReceived } from '@/lib/therapists/payment-step';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const reply = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'private, no-store' } });
const body = z.object({ action: z.literal('cash_received'), id: z.string().uuid() }).strict();

/** Admin only: record that the open amount of a finished session was received at the institute. */
export async function POST(req: NextRequest) {
  if (req.headers.get('origin') !== req.nextUrl.origin) return reply({ error: 'forbidden' }, 403);
  const staff = await getCurrentStaff();
  if (staff?.role !== 'admin') return reply({ error: 'forbidden' }, 403);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return reply({ error: 'invalid_request' }, 400);
  try {
    const state = await adminCashReceived(parsed.data.id, staff.id);
    return state === 'saved' ? reply({ status: state }) : reply({ error: state }, 409);
  } catch { return reply({ error: 'unavailable' }, 503); }
}
