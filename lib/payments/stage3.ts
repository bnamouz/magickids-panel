import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { hasReference, newPaymentReference, upayConfig, verifyByReference } from './upay';
import { hostedForm, verifyPayment, type UpayPaymentRow } from './upay-service';

const db = () => getSupabaseAdmin();
const TABLE = 'payment_links';
const PAY = 'upay_payments';
const PURPOSES = ['payment_link', 'prescription_renewal'];
export const LINK_CATEGORIES = ['home_moxo', 'clinic_moxo', 'clinic_moxo_first', 'therapy', 'abroad', 'class', 'home_visit_phone', 'other'] as const;
export const PARENT_CATEGORIES = LINK_CATEGORIES;
export const HOME_MOXO_AGOROT = 94_400;
/** Payment types whose amount the server fixes: MOXO at home and both stages at the institute ₪944, the first stage alone ₪472. */
export const FIXED_AGOROT: Partial<Record<typeof LINK_CATEGORIES[number], number>> = { home_moxo: HOME_MOXO_AGOROT, clinic_moxo: 94_400, clinic_moxo_first: 47_200 };
export const STAGE3_HEADERS = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' };
const COOKIE = '__Host-mk_payment_status';
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const SIGNED = /^([a-f\d-]{36})\.(\d{1,9})\.(\d{10})\.([A-Za-z0-9_-]{43})$/;
const DAY = 86_400_000;
type Lang = 'he' | 'ar' | 'en';
type Status = 'open' | 'paid' | 'pending' | 'failed' | 'expired' | 'revoked' | 'review' | 'unavailable';
export type Link = {
  id: string; category: typeof LINK_CATEGORIES[number] | 'prescription'; prescription_id: string | null;
  source: 'staff' | 'parent' | 'prescription'; name: string | null; child_name: string | null; phone: string | null;
  note: string | null; language: Lang; amount_agorot: number;
  generation: number; upay_payment_id: string | null; token_hash: string; idempotency_key: string | null; created_at: string; expires_at: string;
  paid_at: string | null; revoked_at: string | null; review_reason: string | null; extra_cashiers: string[];
};
type Checkout = ReturnType<typeof hostedForm>;
const secret = () => { const s = process.env.BOOKING_HASH_SECRET ?? ''; return s.length >= 32 ? s : null; };
export const paymentLinksEnabled = () => process.env.UPAY_PAYMENT_LINKS_ENABLED === '1' && !!upayConfig() && !!secret();
export const prescriptionCardEnabled = () => process.env.UPAY_PRESCRIPTION_CARD_ENABLED === '1' && !!upayConfig() && !!secret();
export const parentPayEnabled = () => process.env.UPAY_PARENT_PAY_ENABLED === '1' && !!upayConfig() && !!secret();
export const isStage3Purpose = (purpose: string) => PURPOSES.includes(purpose);
export const newLinkToken = () => randomBytes(32).toString('base64url');
export const hashLinkToken = (token: string) => createHash('sha256').update('mk-stage3-link-v1:').update(token).digest('hex');
export const publicLinkUrl = (base: string, token: string, language: Lang) => new URL(`/pay/link?lang=${language}#${token}`, base).href;
export function paymentBase(origin: string) {
  const parsed = new URL(process.env.UPAY_PUBLIC_BASE_URL?.trim() || origin);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw Error('invalid_payment_origin');
  return parsed.origin;
}

function hmac(key: string, scope: string, text: string) {
  return createHmac('sha256', key).update(scope).update(':').update(text).digest('base64url');
}
export function setPaymentSession(res: NextResponse, link: Pick<Link, 'id' | 'generation'>) {
  const key = secret();
  if (!key) throw Error('unavailable');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const body = `${link.id}.${link.generation}.${exp}`;
  res.cookies.set(COOKIE, `${body}.${hmac(key, 'mk-stage3-status-v1', body)}`,
    { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 3600 });
}
export function paymentSession(req: NextRequest) {
  const key = secret();
  const raw = req.cookies.get(COOKIE)?.value ?? '';
  const m = SIGNED.exec(raw);
  if (!key || !m || !UUID.test(m[1]) || Number(m[3]) <= Math.floor(Date.now() / 1000)) return null;
  const expected = hmac(key, 'mk-stage3-status-v1', `${m[1]}.${m[2]}.${m[3]}`);
  return timingSafeEqual(Buffer.from(expected), Buffer.from(m[4])) ? { id: m[1], generation: Number(m[2]) } : null;
}

export async function budgetStage3(req: NextRequest, action: 'view' | 'checkout' | 'status') {
  const key = secret();
  if (!key) return false;
  const bucket = (part: string) => `stage${action}:${createHmac('sha256', key).update(`stage3-${action}:${part}`).digest('hex')}`;
  const result = await db().rpc('card_ingress_take', {
    p_buckets: [bucket(`ip:${req.ip || 'unknown'}`), bucket('all')], p_windows: [60, 60],
    p_limits: [action === 'checkout' ? 8 : 60, action === 'checkout' ? 120 : 1200],
  });
  return !result.error && result.data === null;
}
export async function budgetAdminPaymentLinks(id: string) {
  const hash = createHash('sha256').update('stage3-admin:').update(id).digest('hex');
  const result = await db().rpc('card_ingress_take', {
    p_buckets: [`stageadmin:${hash}`], p_windows: [60], p_limits: [20],
  });
  if (result.error) throw Error('rate_unavailable');
  return result.data === null;
}
export async function budgetParentPay(req: NextRequest, phone: string) {
  const key = secret();
  if (!key) throw Error('rate_unavailable');
  const bucket = (part: string) => `stageparent:${createHmac('sha256', key).update(`mk-stage3-parent-v1:${part}`).digest('hex')}`;
  const result = await db().rpc('card_ingress_take', {
    p_buckets: [bucket(`ip:${req.ip || 'unknown'}`), bucket(`phone:${phone}`), bucket('all')],
    p_windows: [600, 3600, 600], p_limits: [8, 5, 80],
  });
  if (result.error) throw Error('rate_unavailable');
  return result.data === null;
}
const asciiDigits = (text: string) => text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, c => String(c.charCodeAt(0) & 15));
export function stage3Phone(raw: string) {
  const cleaned = asciiDigits(raw.trim()).replace(/[ ()-]/g, '');
  const normalized = /^0[0-9]{8,9}$/.test(cleaned) ? `+972${cleaned.slice(1)}` : cleaned;
  return /^\+[1-9][0-9]{6,14}$/.test(normalized) ? normalized : null;
}
export async function readStage3Json(req: NextRequest, limit: number): Promise<unknown> {
  if (!req.body || !req.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw Error('invalid_json');
  const reader = req.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
  let raw = '', count = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      count += value.length;
      if (count > limit) throw Error('body_too_large');
      raw += decoder.decode(value, { stream: true });
    }
    return JSON.parse(raw + decoder.decode());
  } finally { reader.cancel().catch(() => {}); }
}
export function parseStage3Amount(amount: string) {
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(asciiDigits(amount.trim()).replace('\u066b', '.'));
  if (!m) return null;
  const agorot = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return agorot >= 1 && agorot <= 10_000_000 ? agorot : null;
}
export function linkStatus(link: Link, payment?: Pick<UpayPaymentRow, 'status'> | null, now = Date.now()): Status {
  if (link.review_reason || payment?.status === 'mismatch') return 'review';
  if (link.paid_at) return 'paid';
  if (link.revoked_at) return 'revoked';
  if (Date.parse(link.expires_at) <= now) return 'expired';
  if (payment?.status === 'failed') return 'failed';
  return link.upay_payment_id ? 'pending' : 'open';
}
export async function paymentLinkByToken(token: string): Promise<Link | null> {
  if (!TOKEN.test(token)) return null;
  const { data, error } = await db().from(TABLE).select('*').eq('token_hash', hashLinkToken(token)).eq('source', 'staff').maybeSingle();
  if (error) throw Error('db_read');
  return data as Link | null;
}
export async function paymentLinkForSession(session: { id: string; generation: number }): Promise<Link | null> {
  const { data, error } = await db().from(TABLE).select('*').eq('id', session.id).eq('generation', session.generation).maybeSingle();
  if (error) throw Error('db_read');
  return data as Link | null;
}
const linkedQuery = (link: Link, columns: string) => db().from(PAY).select(columns).eq('id', link.upay_payment_id!)
  .eq('target_id', link.id).eq('purpose', link.prescription_id ? 'prescription_renewal' : 'payment_link').maybeSingle();
export async function linkedStatus(link: Link): Promise<Pick<UpayPaymentRow, 'status'> | null> {
  if (!link.upay_payment_id) return null;
  const { data, error } = await linkedQuery(link, 'status');
  if (error || !data) throw Error('db_read');
  return data as unknown as Pick<UpayPaymentRow, 'status'>;
}
async function linkedPayment(link: Link): Promise<UpayPaymentRow | null> {
  if (!link.upay_payment_id) return null;
  const { data, error } = await db().from(PAY).select('*').eq('id', link.upay_payment_id).eq('target_id', link.id)
    .eq('purpose', link.prescription_id ? 'prescription_renewal' : 'payment_link').maybeSingle();
  if (error || !data) throw Error('db_read');
  return data as UpayPaymentRow | null;
}
export async function linkCheckout(link: Link, baseUrl: string): Promise<Checkout | null> {
  const reference = newPaymentReference();
  // Build before claiming: a local config error must not strand an otherwise valid attempt.
  const form = stage3HostedForm(reference, link.amount_agorot, link.language, baseUrl);
  const { data, error } = await db().rpc('stage3_checkout', { p_id: link.id, p_hash: link.token_hash, p_reference: reference });
  if (error) throw Error('checkout_failed');
  return data === 'started' ? form : null;
}
function stage3HostedForm(reference: string, amount: number, language: Lang, baseUrl: string) {
  return hostedForm({ reference, amount: amount / 100, description: 'Magic Kids Institute',
    baseUrl, lang: language === 'en' ? 'EN' : 'HE' });
}
export async function parentCheckout(input: { idempotencyKey: string; category: typeof PARENT_CATEGORIES[number];
  name: string; childName: string; phone: string; language: Lang; amountAgorot: number }, baseUrl: string) {
  const reference = newPaymentReference();
  const checkout = stage3HostedForm(reference, input.amountAgorot, input.language, baseUrl);
  const { data, error } = await db().rpc('stage3_parent_checkout', {
    p_key: input.idempotencyKey, p_category: input.category, p_name: input.name, p_child_name: input.childName,
    p_phone: input.phone, p_language: input.language, p_amount: input.amountAgorot,
    p_hash: hashLinkToken(newLinkToken()), p_reference: reference,
  });
  if (error?.code === '23505') return null;
  if (error || typeof data !== 'string' || !UUID.test(data)) throw Error('checkout_failed');
  return { link: { id: data, generation: 1 }, checkout };
}
export async function createPrescriptionCheckout(id: string, amount: number, language: Lang, baseUrl: string) {
  const { data, error } = await db().from(TABLE).insert({
    prescription_id: id, amount_agorot: amount * 100, language, category: 'prescription',
    token_hash: hashLinkToken(newLinkToken()),
  }).select('*').single();
  if (error || !data) throw Error('link_create_failed');
  const link = data as Link;
  const checkout = await linkCheckout(link, baseUrl);
  if (!checkout) throw Error('checkout_failed');
  return { link, checkout };
}
export async function settleStage3(payment: UpayPaymentRow | null) {
  if (!payment || !isStage3Purpose(payment.purpose) || !['paid', 'mismatch'].includes(payment.status)) return;
  const { data, error } = await db().rpc('stage3_settle', { p_pay: payment.id });
  if (error || data !== true) throw Error('settlement_failed');
  // Treatment payment step: a settled card payment of a held appointment confirms it (fail-soft; the
  // parent's page and the diary reconcile again). Links of other flows are ignored there.
  if (payment.purpose === 'payment_link' && payment.target_id) {
    await import('@/lib/therapists/payment-step').then(m => m.onPaymentLinkSettled(payment.target_id)).catch(() => null);
    // WhatsApp answer to the payer (off unless UPAY_PAYER_WHATSAPP_ENABLED=1; one send per payment and outcome).
    await import('./payer-receipt').then(m => m.notifyPayer(payment)).catch(() => null);
  }
}
export async function auditPaidStage3(payment: UpayPaymentRow, fetchImpl?: typeof fetch) {
  if (!isStage3Purpose(payment.purpose) || payment.status !== 'paid' || !payment.upay_cashierid) return;
  const lookup = await verifyByReference(payment.reference, { fetchImpl });
  if (!lookup.ok) throw Error('audit_lookup_failed');
  const extra = lookup.transactions.filter(t => t.transferstatus === 'S' && t.cashierid !== payment.upay_cashierid
    && hasReference(t.productdescription, payment.reference)).map(t => t.cashierid);
  if (extra.length) {
    const { error } = await db().rpc('stage3_flag_duplicate', { p_pay: payment.id, p_cashiers: [...new Set(extra)].slice(0, 20) });
    if (error) throw Error('duplicate_record_failed');
  }
}
export async function adminRecheckLink(id: string) {
  const { data, error } = await db().from(TABLE).select('*').eq('id', id).is('prescription_id', null).maybeSingle();
  if (error) throw Error('db_read');
  if (!data) return null;
  const link = data as Link;
  let payment = await linkedPayment(link);
  if (payment) {
    if (payment.status === 'paid') await auditPaidStage3(payment);
    else if (payment.status !== 'mismatch') {
      const checked = await verifyPayment(payment, { force: true });
      if (checked.outcome === 'lookup_error' || checked.outcome === 'not_configured') throw Error('lookup_failed');
      payment = checked.row;
    }
    await settleStage3(payment);
  }
  const updated = await paymentLinkForSession({ id, generation: link.generation });
  return updated ? adminLink(updated, payment) : null;
}
export function adminLink(link: Link, payment?: UpayPaymentRow | null) {
  const { id, category, source, note, name, child_name, phone, language, amount_agorot, expires_at, created_at, review_reason, extra_cashiers } = link;
  return { id, category, source, note, name, child_name, phone, language, amount_agorot, expires_at, created_at, review_reason, extra_cashiers,
    status: linkStatus(link, payment), reference: payment?.reference ?? null, cashier_id: payment?.upay_cashierid ?? null };
}

/** Separate fair lane from ADHD. `stage3_checked_at` is an optimistic claim, including after paid.
 * Already issued links keep reconciling even when a rollout flag is switched off. */
export async function reconcileStage3(now = new Date(), fetchImpl?: typeof fetch) {
  const outcome = { checked: 0, errors: 0, locked: false };
  const holder = randomUUID(), lease = 'upay-stage-three';
  const acquired = await db().from('upay_cron_leases').update({
    holder, expires_at: new Date(now.getTime() + 90_000).toISOString(),
  }).eq('name', lease).lt('expires_at', now.toISOString()).select('name');
  if (acquired.error) return { ...outcome, errors: 1 };
  if (!acquired.data?.length) {
    // Code can be deployed with all Stage 3 flags off before the migration creates the lease.
    const known = await db().from('upay_cron_leases').select('name').eq('name', lease).maybeSingle();
    const enabled = ['UPAY_PAYMENT_LINKS_ENABLED', 'UPAY_PRESCRIPTION_CARD_ENABLED', 'UPAY_PARENT_PAY_ENABLED'].some(flag => process.env[flag] === '1');
    return { ...outcome, locked: !!known.data, errors: known.error || (!known.data && enabled) ? 1 : 0 };
  }
  try { await reconcileStage3Batch(outcome, now, fetchImpl); }
  finally {
    const released = await db().from('upay_cron_leases').update({ expires_at: new Date(0).toISOString() }).eq('name', lease).eq('holder', holder);
    if (released.error) outcome.errors++;
  }
  return outcome;
}

async function reconcileStage3Batch(outcome: { checked: number; errors: number }, now: Date, fetchImpl?: typeof fetch) {
  const at = now.toISOString(), back = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const started = Date.now();
  const safeToRedact: string[] = [];
  const receipts = (await import('./payer-receipt')).payerReceiptEnabled();
  const [closed, open, paid] = await Promise.all([
    db().from(PAY).select('*').in('purpose', PURPOSES).in('status', ['paid', 'mismatch'])
      .is('target_settled_at', null).order('settle_checked_at', { nullsFirst: true }).limit(10),
    db().from(PAY).select('*').in('purpose', PURPOSES).in('status', ['created', 'failed'])
    .gt('created_at', back(45 * DAY)).or(`stage3_checked_at.is.null,stage3_checked_at.lt.${back(5 * 60_000)}`)
    .order('stage3_checked_at', { nullsFirst: true }).order('created_at').limit(5),
    db().from(PAY).select('*').in('purpose', PURPOSES).eq('status', 'paid')
    .gt('paid_at', back(30 * DAY)).or(`stage3_checked_at.is.null,stage3_checked_at.lt.${back(20 * 60 * 60_000)}`)
    .order('stage3_checked_at', { nullsFirst: true }).order('created_at').limit(3),
  ]);
  if (open.error || paid.error || closed.error) outcome.errors++;
  // Run both lanes concurrently, bounded per run to avoid extending the existing cron deadline.
  await Promise.all([
    ...(closed.data ?? []).map(async (p: UpayPaymentRow) => {
      try {
        await db().from(PAY).update({ settle_checked_at: at }).eq('id', p.id).throwOnError();
        await settleStage3(p);
      } catch { outcome.errors++; }
    }),
    ...(upayConfig() ? [...open.data ?? [], ...paid.data ?? []] : []).map(async (p: UpayPaymentRow & { stage3_checked_at: string | null }) => {
    if (Date.now() - started > 5000) return;
    try {
      let claim = db().from(PAY).update({ stage3_checked_at: at }).eq('id', p.id);
      claim = p.stage3_checked_at ? claim.eq('stage3_checked_at', p.stage3_checked_at) : claim.is('stage3_checked_at', null);
      const { data, error } = await claim.select('id');
      if (error) throw Error('claim_failed');
      if (!data?.length) return;
      outcome.checked++;
      if (p.status === 'paid') {
        try { await auditPaidStage3(p, fetchImpl); }
        catch {
          // Failed lookup re-enters the fair lane in about an hour, not a full day.
          await db().from(PAY).update({ stage3_checked_at: back(19 * 60 * 60_000) }).eq('id', p.id).eq('stage3_checked_at', at);
          throw Error('audit_lookup_failed');
        }
      }
      else {
        const checked = await verifyPayment(p, { force: true, now, fetchImpl });
        if (checked.outcome === 'lookup_error') throw Error('lookup_failed');
        await settleStage3(checked.row);
        // A charge UPAY still reports as failed: the payer is told once, after 30 quiet minutes (see payer-receipt).
        if (receipts && checked.row.status === 'failed') await import('./payer-receipt').then(m => m.notifyPayer(checked.row, { now })).catch(() => null);
        const lookup = checked.row.raw_lookup as { decision?: { reason?: string } } | null;
        if (checked.outcome === 'failed' || (checked.outcome === 'pending' && lookup?.decision?.reason === 'no_transaction')) safeToRedact.push(p.id);
      }
    } catch { outcome.errors++; }
  })]);
  // Payer messages whose send was refused or never started (callback lost, provider down) are tried again here;
  // the outbox key makes every other call a no-op.
  if (receipts) {
    const recent = await db().from(PAY).select('id,purpose,target_id').eq('purpose', 'payment_link').in('status', ['paid', 'mismatch'])
      .gt('created_at', back(DAY)).order('created_at', { ascending: false }).limit(10);
    if (recent.error) outcome.errors++;
    const { notifyPayer } = await import('./payer-receipt');
    for (const p of recent.data ?? []) { if (Date.now() - started > 8000) break; await notifyPayer(p, { now }); }
  }
  const redacted = await db().rpc('stage3_redact_links', { p_checked: safeToRedact, p_verified_after: at });
  if (redacted.error) outcome.errors++;
}
