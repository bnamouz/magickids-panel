// Ingress budget for the public cancellation endpoints (website link, appointment/treatment links, tracking page).
// Own 'cancel:' bucket namespace in card_ingress_take, so it never consumes the card-payment budgets; no global
// bucket, so one noisy caller cannot block other families. Fails closed (503) when the limiter is unavailable.
import { createHmac } from 'node:crypto';
import { getSupabaseAdmin } from '@/lib/supabase';

export const CANCEL_LIMITS = { per10Min: 20, perDay: 100 } as const;
export class CancelRateError extends Error { constructor(public code: 'rate_limited' | 'unavailable', public status: number) { super(code); } }

export function cancelIpBucket(ip: string, secret = process.env.BOOKING_HASH_SECRET) {
  if (!secret || secret.length < 32) throw new CancelRateError('unavailable', 503);
  return 'cancel:' + createHmac('sha256', secret).update(`cancel-ip:v1:${ip}`).digest('hex');
}
export async function takeCancelBudget(ip: string) {
  const b = cancelIpBucket(ip);
  const r = await getSupabaseAdmin().rpc('card_ingress_take', { p_buckets: [b, b], p_windows: [600, 86400], p_limits: [CANCEL_LIMITS.per10Min, CANCEL_LIMITS.perDay] });
  if (r.error) throw new CancelRateError('unavailable', 503);
  if (r.data) throw new CancelRateError('rate_limited', 429);
}
export const clientIp = (req: { ip?: string; headers: Headers }) => req.ip || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
