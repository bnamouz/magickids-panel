import { createHmac } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { storeSecret } from './flags';

type Action = 'catalog' | 'checkout' | 'status' | 'cancel';
const LIMITS: Record<Action, { windows: number[]; limits: number[] }> = {
  catalog: { windows: [60, 60], limits: [120, 3000] },
  checkout: { windows: [600, 3600, 600], limits: [8, 5, 80] },
  status: { windows: [60, 60], limits: [30, 1200] },
  cancel: { windows: [3600, 3600, 3600], limits: [5, 3, 100] },
};
/** card_ingress_take with the `store…` prefix. Fail-closed: throws 'rate_unavailable' without a secret or DB. */
export async function budgetStore(req: NextRequest, action: Action, extra?: string) {
  const key = storeSecret();
  if (!key) throw Error('rate_unavailable');
  const bucket = (part: string) => `store${action}:${createHmac('sha256', key).update(`mk-store-v1:${action}:${part}`).digest('hex')}`;
  const cfg = LIMITS[action];
  const parts = [`ip:${req.ip || 'unknown'}`, ...(cfg.windows.length === 3 ? [`x:${extra ?? ''}`] : []), 'all'];
  const r = await getSupabaseAdmin().rpc('card_ingress_take', { p_buckets: parts.map(bucket), p_windows: cfg.windows, p_limits: cfg.limits });
  if (r.error) throw Error('rate_unavailable');
  return r.data === null;
}
