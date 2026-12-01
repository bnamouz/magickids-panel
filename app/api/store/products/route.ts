import { NextRequest, NextResponse } from 'next/server';
import { listPublicProducts, publicProductsByIds } from '@/lib/store/catalog';
import { storeEnabled } from '@/lib/store/flags';
import { budgetStore } from '@/lib/store/rate';
import { storeLang } from '@/lib/store/shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const reply = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'private, no-store' } });
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export async function GET(req: NextRequest) {
  if (!storeEnabled()) return reply({ error: 'store_disabled' }, 404);
  const lang = storeLang(req.nextUrl.searchParams.get('lang'));
  const raw = req.nextUrl.searchParams.get('ids');
  const ids = raw === null ? null : raw.split(',').filter(Boolean);
  if (ids && (ids.length > 20 || ids.some(id => !UUID.test(id)))) return reply({ error: 'invalid' }, 400);
  try {
    if (!await budgetStore(req, 'catalog')) return reply({ error: 'rate_limited' }, 429);
    return reply({ products: ids ? await publicProductsByIds(ids, lang) : await listPublicProducts(lang) });
  } catch { return reply({ error: 'unavailable' }, 503); }
}
