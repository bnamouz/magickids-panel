import { NextRequest } from 'next/server';
import { collectParams, handleCallback } from '@/lib/payments/upay-service';
import { afterCallback } from '@/lib/payments/adhd-card';
import { settleStage3 } from '@/lib/payments/stage3';
import { settleStore } from '@/lib/store/settle';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const MAX_BODY = 16_000;

/** Reads at most MAX_BODY bytes from the stream (Content-Length is not trusted); anything longer is ignored (no
 *  partial body is used) and the rest is not read; works without Content-Length / with chunked bodies. */
async function readBody(req: NextRequest) {
  if (req.method !== 'POST' || !req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      size += value.length;
      if (size > MAX_BODY) return '';
      chunks.push(value);
    }
  } finally { reader.cancel().catch(() => {}); }
  const all = new Uint8Array(size); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
  return new TextDecoder().decode(all);
}

const ok = () => new Response('OK', { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/** UPAY server notification. Format, signing and retries are unknown, so: accept GET and POST with any body,
 *  record it, verify with UPAY (throttled per reference), and always answer 200. Never proof of payment by itself. */
async function handle(req: NextRequest) {
  try {
    const contentType = req.headers.get('content-type');
    const body = await readBody(req).catch(() => '');
    const r = await handleCallback('ipn', { method: req.method, contentType, params: collectParams(req.nextUrl.searchParams, body, contentType) });
    await Promise.allSettled([afterCallback(r.row), settleStage3(r.row), settleStore(r.row)]);
  } catch { /* always 200 */ }
  return ok();
}
export const GET = handle;
export const POST = handle;
