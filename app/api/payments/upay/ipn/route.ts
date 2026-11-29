import { NextRequest } from 'next/server';
import { collectParams, handleCallback } from '@/lib/payments/upay-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const ok = () => new Response('OK', { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/** UPAY server notification. Format, signing and retries are unknown, so: accept GET and POST with any body,
 *  record it, verify with UPAY (throttled per reference), and always answer 200. Never proof of payment by itself. */
async function handle(req: NextRequest) {
  try {
    const contentType = req.headers.get('content-type');
    const len = Number(req.headers.get('content-length') || 0);
    const body = req.method === 'POST' && len <= 64_000 ? await req.text().catch(() => '') : '';
    await handleCallback('ipn', { method: req.method, contentType, params: collectParams(req.nextUrl.searchParams, body, contentType) });
  } catch { /* always 200 */ }
  return ok();
}
export const GET = handle;
export const POST = handle;
