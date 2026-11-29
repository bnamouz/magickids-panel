import { NextRequest, NextResponse } from 'next/server';
import { publicStatus } from '@/lib/payments/adhd-card';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;
const headers = { 'Cache-Control': 'no-store, max-age=0', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });

/** Coarse status by reference for the parent's "payment received" page: no personal data, no link, no UPAY fields. */
export async function GET(req: NextRequest) {
  const ref = req.nextUrl.searchParams.get('ref') ?? '';
  try {
    const s = await publicStatus(ref);
    if (!s) return reply({ error: 'not_found' }, 404);
    return reply({ status: s.status, visitType: s.visitType, notified: s.notified });
  } catch { return reply({ error: 'unavailable' }, 503); }
}
