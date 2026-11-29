/**
 * UPAY stage 2: card prepayment for ADHD visits (parents). Server only.
 *
 * Flow: the parent's form creates an 'awaiting_card' request plus one upay_payments row (purpose 'adhd_payment',
 * target_id = request id, amount from amountFor()). The browser posts the hosted form to UPAY. Return, IPN, the status
 * poll, the reconciler and the staff re-check all end in fulfillCardPayment(), which approves the request exactly once
 * when the UPAY row is verified paid (booking token + WhatsApp through the shared approval code), or moves it to
 * 'card_review' when UPAY reported a payment that does not match. Nothing here trusts callback fields.
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { getSupabaseAdmin } from '@/lib/supabase';
import { amountFor } from '@/lib/booking/payments';
import { approveRequest } from '@/lib/booking/adhd-approval';
import { isPaymentReference, toAgorot, upayConfig } from '@/lib/payments/upay';
import { createPayment, hostedForm, verifyPayment, type UpayPaymentRow, type VerifyOutcome } from '@/lib/payments/upay-service';

type Env = Record<string, string | undefined>;
const db = () => getSupabaseAdmin();
const REQ = 'adhd_payment_requests';
const PAY = 'upay_payments';

/** Parents see the card option only with UPAY_PARENT_CARD_ENABLED=1 and UPAY fully configured. */
export function parentCardEnabled(env: Env = process.env) {
  return env.UPAY_PARENT_CARD_ENABLED === '1' && upayConfig(env) !== null;
}
export function adhdCardClientConfig(env: Env = process.env) {
  if (!parentCardEnabled(env)) return { cardEnabled: false, cardPrices: null } as const;
  return {
    cardEnabled: true,
    cardPrices: { assessment: amountFor('assessment', false) as number, assessmentMoxo: amountFor('assessment', true) as number, followup: amountFor('followup', false) },
  } as const;
}

/** Statuses the admin queue never shows: unfinished uploads and card attempts without a verified payment. */
export const ADMIN_HIDDEN_STATUSES = ['uploading', 'awaiting_card', 'card_expired'] as const;
/** An unpaid card attempt expires after a day (it then stays hidden; a late payment is still approved). */
export const CARD_ATTEMPT_TTL_MS = 24 * 3600_000;
/** A repeated submit of the same parent+child+visit within this window gets the same checkout back. */
export const CARD_REUSE_WINDOW_MS = 30 * 60_000;
/** Server-side budgets for creating card attempts (counted after the insert, so concurrent requests cannot overshoot). */
export const CARD_LIMITS = {
  ipPer10Min: 5, ipPerDay: 20, pairPerHour: 3, pairPerDay: 5, globalPerHour: 100,
} as const;

export const CARD_DESCRIPTION: Record<'assessment' | 'assessmentMoxo' | 'followup', string> = {
  assessment: 'אבחון קשב וריכוז – מכון ילדי הקסם',
  assessmentMoxo: 'אבחון קשב וריכוז ו-MOXO – מכון ילדי הקסם',
  followup: 'ביקור מעקב קשב וריכוז – מכון ילדי הקסם',
};

export class CardError extends Error {
  constructor(public code: 'invalid_body' | 'rate_limited' | 'card_unavailable' | 'unavailable', public status: number) { super(code); }
}

export type CardInput = {
  visitType: 'assessment' | 'followup'; fund: 'clalit' | 'meuhedet' | 'leumit' | 'private'; moxo: boolean;
  childName: string; childId: string; parentName: string; phone: string; language: 'he' | 'ar' | 'en';
};

const hmac = (secret: string, v: string) => createHmac('sha256', secret).update(v).digest('hex');
const upayLang = (l: string) => (l === 'en' ? 'EN' : 'HE') as 'HE' | 'EN';
const descriptionFor = (visitType: string, moxo: boolean) => CARD_DESCRIPTION[visitType === 'followup' ? 'followup' : moxo ? 'assessmentMoxo' : 'assessment'];

async function countCard(filter: { col?: string; val?: string; sinceMs: number; now: Date }) {
  let q = db().from(REQ).select('id', { count: 'exact', head: true }).eq('payment_method', 'card').gt('created_at', new Date(filter.now.getTime() - filter.sinceMs).toISOString());
  if (filter.col && filter.val) q = q.eq(filter.col, filter.val);
  const r = await q;
  if (r.error) throw new CardError('unavailable', 503);
  return r.count ?? 0;
}

/** Creates (or hands back) a card checkout. Amount, description and target always come from the server. */
export async function createCardCheckout(b: CardInput, ctx: { ip: string; baseUrl: string; secret: string; now?: Date }) {
  if (!parentCardEnabled()) throw new CardError('card_unavailable', 409);
  const now = ctx.now ?? new Date();
  const moxo = b.visitType === 'assessment' && b.moxo;
  const amount = amountFor(b.visitType, moxo);
  if (amount === null || !Number.isInteger(amount) || amount <= 0) throw new CardError('card_unavailable', 409);
  const ipHash = hmac(ctx.secret, `card-ip:${ctx.ip || 'unknown'}`);
  const pairHash = hmac(ctx.secret, `card-pair:${b.phone}:${b.childId}`);
  const description = descriptionFor(b.visitType, moxo);

  // Same parent + child + visit within the reuse window and still unpaid: the same checkout, no new rows.
  const prev = await db().from(REQ).select('id,upay_payment_id,fund,amount_ils,language').eq('payment_method', 'card').eq('status', 'awaiting_card')
    .eq('card_pair_hash', pairHash).eq('visit_type', b.visitType).eq('moxo', moxo).eq('fund', b.fund)
    .gt('created_at', new Date(now.getTime() - CARD_REUSE_WINDOW_MS).toISOString()).not('upay_payment_id', 'is', null)
    .order('created_at', { ascending: false }).limit(1);
  if (prev.error) throw new CardError('unavailable', 503);
  const p = prev.data?.[0];
  if (p && p.amount_ils === amount) {
    const pay = await db().from(PAY).select('reference,status,expected_amount,purpose,target_id').eq('id', p.upay_payment_id).maybeSingle();
    if (pay.data && pay.data.purpose === 'adhd_payment' && pay.data.target_id === p.id && ['created', 'failed'].includes(pay.data.status) && toAgorot(pay.data.expected_amount) === amount * 100) {
      const f = hostedForm({ reference: pay.data.reference, amount, description, baseUrl: ctx.baseUrl, lang: upayLang(b.language) });
      return { action: f.action, fields: f.fields, reference: pay.data.reference as string, reused: true };
    }
  }

  const id = randomUUID();
  const ins = await db().from(REQ).insert({
    id, visit_type: b.visitType, fund: b.fund, moxo, amount_ils: amount, payment_method: 'card', child_name: b.childName, child_id: b.childId,
    parent_name: b.parentName, phone: b.phone, language: b.language, proof_path: null, proof_type: null, status: 'awaiting_card', ip_hash: ipHash, card_pair_hash: pairHash,
  });
  if (ins.error) throw new CardError('unavailable', 503);
  const drop = async () => { await db().from(REQ).delete().eq('id', id).eq('status', 'awaiting_card').is('upay_payment_id', null); };
  try {
    // Counted after our own insert: two concurrent requests both see each other, so the budget cannot be overshot.
    const over = (await countCard({ col: 'ip_hash', val: ipHash, sinceMs: 10 * 60_000, now })) > CARD_LIMITS.ipPer10Min
      || (await countCard({ col: 'ip_hash', val: ipHash, sinceMs: 864e5, now })) > CARD_LIMITS.ipPerDay
      || (await countCard({ col: 'card_pair_hash', val: pairHash, sinceMs: 3600_000, now })) > CARD_LIMITS.pairPerHour
      || (await countCard({ col: 'card_pair_hash', val: pairHash, sinceMs: 864e5, now })) > CARD_LIMITS.pairPerDay
      || (await countCard({ sinceMs: 3600_000, now })) > CARD_LIMITS.globalPerHour;
    if (over) { await drop(); throw new CardError('rate_limited', 429); }
    const c = await createPayment({ purpose: 'adhd_payment', amount, description, targetId: id, createdBy: null, baseUrl: ctx.baseUrl, lang: upayLang(b.language) });
    const link = await db().from(REQ).update({ upay_payment_id: c.row.id, updated_at: now.toISOString() }).eq('id', id).eq('status', 'awaiting_card').is('upay_payment_id', null).select('id');
    if (link.error || !link.data?.length) throw new CardError('unavailable', 503);
    return { action: c.action, fields: c.fields, reference: c.row.reference, reused: false };
  } catch (e) {
    if (e instanceof CardError) throw e;
    await drop().catch(() => null);
    throw new CardError(e instanceof Error && e.message === 'not_configured' ? 'card_unavailable' : 'unavailable', e instanceof Error && e.message === 'not_configured' ? 409 : 503);
  }
}

type ReqRow = {
  id: string; status: string; payment_method: string; visit_type: 'assessment' | 'followup'; moxo: boolean; amount_ils: number | null; language: string; phone: string;
  child_name: string; upay_payment_id: string | null; card_approved_at: string | null; card_notify_state: string | null; card_notify_claimed_at: string | null;
  booking_token_hash: string | null; created_at: string;
};
const NOTIFY_STATES = ['pending', 'accepted', 'failed', 'unknown', 'not_configured', 'unavailable'];
export const notifyState = (s: string) => (NOTIFY_STATES.includes(s) ? s : 'unknown');

export type FulfillOutcome = 'approved' | 'already_approved' | 'review' | 'not_paid' | 'not_adhd' | 'not_found' | 'error';

/**
 * Brings the request in line with its verified UPAY row. Safe to call any number of times, concurrently, from return,
 * IPN, the status poll, the reconciler and the staff re-check: the conditional update lets exactly one caller approve.
 */
export async function fulfillCardPayment(pay: Pick<UpayPaymentRow, 'id' | 'purpose' | 'status' | 'target_id' | 'expected_amount' | 'reference' | 'upay_cashierid'>, now = new Date()): Promise<{ outcome: FulfillOutcome; request: ReqRow | null; whatsapp?: string }> {
  if (pay.purpose !== 'adhd_payment' || !pay.target_id) return { outcome: 'not_adhd', request: null };
  const got = await db().from(REQ).select('*').eq('id', pay.target_id).maybeSingle();
  if (got.error) return { outcome: 'error', request: null };
  const r = got.data as ReqRow | null;
  if (!r || r.payment_method !== 'card' || r.upay_payment_id !== pay.id) return { outcome: 'not_found', request: r };
  const at = now.toISOString();
  const open = ['awaiting_card', 'card_expired'];
  if (pay.status === 'mismatch') {
    if (open.includes(r.status)) await db().from(REQ).update({ status: 'card_review', updated_at: at }).eq('id', r.id).in('status', open).eq('upay_payment_id', pay.id);
    return { outcome: 'review', request: { ...r, status: open.includes(r.status) ? 'card_review' : r.status } };
  }
  if (pay.status !== 'paid') return { outcome: 'not_paid', request: r };
  if (!open.includes(r.status)) return { outcome: r.card_approved_at ? 'already_approved' : 'review', request: r };
  // The amount snapshot must still match the server price for this visit, and the UPAY row's expected amount.
  const price = amountFor(r.visit_type, r.visit_type === 'assessment' && r.moxo);
  if (price === null || r.amount_ils !== price || toAgorot(pay.expected_amount) !== price * 100) {
    await db().from(REQ).update({ status: 'card_review', updated_at: at }).eq('id', r.id).in('status', open).eq('upay_payment_id', pay.id);
    return { outcome: 'review', request: { ...r, status: 'card_review' } };
  }
  const a = await approveRequest(r, {
    from: open, actor: { id: null, type: 'system' }, action: 'adhd_payment_card_approved', match: { upay_payment_id: pay.id, payment_method: 'card' },
    patch: { card_approved_at: at, card_notify_state: 'pending', card_notify_claimed_at: at }, metadata: { upay_reference: pay.reference, upay_cashierid: pay.upay_cashierid }, now,
  });
  if (!a.ok) return a.reason === 'state' ? { outcome: 'already_approved', request: r } : { outcome: 'error', request: r };
  const state = notifyState(a.whatsapp);
  await db().from(REQ).update({ card_notify_state: state, card_notify_claimed_at: null }).eq('id', r.id).eq('booking_token_hash', a.tokenHash).then(() => null, () => null);
  return { outcome: 'approved', request: { ...r, status: 'approved', card_notify_state: state }, whatsapp: state };
}

/** For return/IPN: after the generic callback handling, bring an ADHD request in line. Never throws. */
export async function afterCallback(pay: UpayPaymentRow | null) {
  if (!pay || pay.purpose !== 'adhd_payment') return null;
  try { return await fulfillCardPayment(pay); } catch { return null; }
}

async function payByReference(reference: string) {
  const r = await db().from(PAY).select('*').eq('reference', reference).maybeSingle();
  if (r.error) throw new Error('db');
  return r.data as UpayPaymentRow | null;
}

/** Public status by reference: coarse only. May run one throttled (anonymous-budget) lookup. */
export async function publicStatus(reference: string): Promise<{ status: 'paid' | 'pending' | 'failed'; visitType: 'assessment' | 'followup'; notified: boolean } | null> {
  if (!isPaymentReference(reference)) return null;
  let pay = await payByReference(reference);
  if (!pay || pay.purpose !== 'adhd_payment' || !pay.target_id) return null;
  if (['created', 'failed'].includes(pay.status)) pay = (await verifyPayment(pay)).row;
  const f = await fulfillCardPayment(pay);
  const req = f.request;
  if (!req || req.payment_method !== 'card') return null;
  // 'paid' only once the request is approved (or booked); a mismatch or a request under review stays 'pending' for the parent.
  const status = pay.status === 'paid' && ['approved', 'booked'].includes(req.status) ? 'paid' : pay.status === 'failed' ? 'failed' : 'pending';
  return { status, visitType: req.visit_type, notified: req.card_notify_state === 'accepted' };
}

export type CardDetails = {
  reference: string; upayStatus: 'created' | 'paid' | 'failed' | 'mismatch'; cashierId: string | null; last4: string | null; paidAt: string | null;
  autoApproved: boolean; approvedAt: string | null; whatsapp: string | null; reason: string | null; lastCheckAt: string | null;
};
export function cardDetails(req: Pick<ReqRow, 'card_approved_at' | 'card_notify_state'>, pay: UpayPaymentRow): CardDetails {
  const four = [pay.raw_ipn?.values?.fourdigits, pay.raw_return?.values?.fourdigits].find((v) => typeof v === 'string' && /^\d{4}$/.test(v)) ?? null;
  const lookup = (pay.raw_lookup ?? {}) as { decision?: { reason?: string | null }; error?: string };
  return {
    reference: pay.reference, upayStatus: pay.status, cashierId: pay.upay_cashierid, last4: four, paidAt: pay.paid_at,
    autoApproved: Boolean(req.card_approved_at), approvedAt: req.card_approved_at, whatsapp: req.card_notify_state,
    reason: lookup.decision?.reason ?? lookup.error ?? null, lastCheckAt: pay.last_verify_at,
  };
}

/** Admin: card details for the listed request ids (only card rows linked to their UPAY row). */
export async function loadCardDetails(ids: string[]): Promise<Record<string, CardDetails>> {
  if (!ids.length) return {};
  const reqs = await db().from(REQ).select('id,upay_payment_id,card_approved_at,card_notify_state').in('id', ids.slice(0, 500)).eq('payment_method', 'card');
  const rows = (reqs.data ?? []) as Pick<ReqRow, 'id' | 'upay_payment_id' | 'card_approved_at' | 'card_notify_state'>[];
  const payIds = rows.map((r) => r.upay_payment_id).filter((x): x is string => Boolean(x));
  if (!payIds.length) return {};
  const pays = await db().from(PAY).select('*').in('id', payIds);
  const byId = new Map(((pays.data ?? []) as UpayPaymentRow[]).map((p) => [p.id, p]));
  const out: Record<string, CardDetails> = {};
  for (const r of rows) { const p = r.upay_payment_id ? byId.get(r.upay_payment_id) : undefined; if (p && p.target_id === r.id) out[r.id] = cardDetails(r, p); }
  return out;
}

/** Admin: unfinished card attempts of the last 7 days (hidden from the main queue). */
export async function loadRecentCardAttempts(now = new Date()) {
  const r = await db().from(REQ).select('id,status,visit_type,moxo,amount_ils,child_name,created_at').eq('payment_method', 'card').in('status', ['awaiting_card', 'card_expired'])
    .gt('created_at', new Date(now.getTime() - 7 * 864e5).toISOString()).order('created_at', { ascending: false }).limit(50);
  const rows = (r.data ?? []) as Pick<ReqRow, 'id' | 'status' | 'visit_type' | 'moxo' | 'amount_ils' | 'child_name' | 'created_at'>[];
  const details = await loadCardDetails(rows.map((x) => x.id));
  return rows.filter((x) => details[x.id]).map((x) => ({
    id: x.id, status: x.status as 'awaiting_card' | 'card_expired', visitType: x.visit_type, moxo: x.moxo, amount: x.amount_ils, childName: x.child_name, createdAt: x.created_at, card: details[x.id],
  }));
}

/** Staff re-check: the trusted path (own budget, still 10 s apart and claimed atomically), then fulfilment. */
export async function adminCardRecheck(id: string, now = new Date()): Promise<{ outcome: VerifyOutcome | 'approved'; status: string; card: CardDetails } | null> {
  const r = await db().from(REQ).select('*').eq('id', id).maybeSingle();
  const req = r.data as ReqRow | null;
  if (r.error || !req || req.payment_method !== 'card' || !req.upay_payment_id) return null;
  const p = await db().from(PAY).select('*').eq('id', req.upay_payment_id).maybeSingle();
  let pay = p.data as UpayPaymentRow | null;
  if (p.error || !pay || pay.target_id !== req.id) return null;
  let outcome: VerifyOutcome | 'approved' = 'already_final';
  if (['created', 'failed'].includes(pay.status)) { const v = await verifyPayment(pay, { force: true, now }); outcome = v.outcome; pay = v.row; }
  const f = await fulfillCardPayment(pay, now);
  if (f.outcome === 'approved') outcome = 'approved';
  const fresh = await db().from(REQ).select('*').eq('id', id).maybeSingle();
  const cur = (fresh.data as ReqRow | null) ?? req;
  const pf = await db().from(PAY).select('*').eq('id', pay.id).maybeSingle();
  return { outcome, status: cur.status, card: cardDetails(cur, (pf.data as UpayPaymentRow | null) ?? pay) };
}

/** Reconciler cadence for one unpaid row: every 5 min in its first hour, then hourly, until the attempt expires. */
export function reconcileDue(pay: Pick<UpayPaymentRow, 'created_at' | 'last_verify_at'>, now: Date) {
  const age = now.getTime() - new Date(pay.created_at).getTime();
  if (age < 2 * 60_000) return false; // give the browser return / IPN a chance first
  if (!pay.last_verify_at) return true;
  const since = now.getTime() - new Date(pay.last_verify_at).getTime();
  return since >= (age < 3600_000 ? 5 * 60_000 : 3600_000);
}
export const RECONCILE = { batch: 20, scan: 200, budgetMs: 40_000, notifyLeaseMs: 2 * 60_000, paidLookbackMs: 7 * 864e5 } as const;

/**
 * Trusted reconciliation (cron): re-checks recent unpaid card payments with a bounded batch and time budget, approves
 * payments that were verified but never fulfilled, re-sends approvals whose WhatsApp step never finished, and expires
 * old unpaid attempts. Never creates checkouts, never trusts callbacks, never clears a mismatch.
 */
export async function reconcileCardPayments(o: { now?: Date; fetchImpl?: typeof fetch } = {}) {
  const now = o.now ?? new Date();
  const started = Date.now();
  const out = { checked: 0, paid: 0, approved: 0, review: 0, expired: 0, resent: 0, errors: 0, skipped_budget: 0, enabled: true };
  if (!upayConfig()) return { ...out, enabled: false };
  const timeLeft = () => Date.now() - started < RECONCILE.budgetMs;

  // 1) Paid at UPAY but the request was never approved (process died, or approval failed).
  const paid = await db().from(PAY).select('*').eq('purpose', 'adhd_payment').in('status', ['paid', 'mismatch'])
    .gt('updated_at', new Date(now.getTime() - RECONCILE.paidLookbackMs).toISOString()).order('updated_at', { ascending: true }).limit(100);
  const paidRows = (paid.data ?? []) as UpayPaymentRow[];
  if (paidRows.length) {
    const stuck = await db().from(REQ).select('id,upay_payment_id').in('upay_payment_id', paidRows.map((p) => p.id)).in('status', ['awaiting_card', 'card_expired']);
    const ids = new Set(((stuck.data ?? []) as { upay_payment_id: string }[]).map((s) => s.upay_payment_id));
    for (const p of paidRows.filter((x) => ids.has(x.id))) {
      if (!timeLeft()) { out.skipped_budget++; continue; }
      const f = await fulfillCardPayment(p, now).catch(() => ({ outcome: 'error' as const }));
      if (f.outcome === 'approved') out.approved++; else if (f.outcome === 'review') out.review++; else if (f.outcome === 'error') out.errors++;
    }
  }

  // 2) Approvals whose WhatsApp step never completed (claimed longer than the lease ago): a new link is issued and sent.
  const lease = new Date(now.getTime() - RECONCILE.notifyLeaseMs).toISOString();
  const pend = await db().from(REQ).select('*').eq('payment_method', 'card').eq('status', 'approved').eq('card_notify_state', 'pending').lt('card_notify_claimed_at', lease).limit(10);
  for (const r of (pend.data ?? []) as ReqRow[]) {
    if (!timeLeft()) { out.skipped_budget++; continue; }
    const a = await approveRequest(r, {
      from: ['approved'], actor: { id: null, type: 'system' }, action: 'adhd_payment_card_link_resent',
      match: { card_notify_state: 'pending', card_notify_claimed_at: r.card_notify_claimed_at, booking_token_hash: r.booking_token_hash },
      patch: { card_notify_claimed_at: now.toISOString() }, now,
    });
    if (a.ok) { out.resent++; await db().from(REQ).update({ card_notify_state: notifyState(a.whatsapp), card_notify_claimed_at: null }).eq('id', r.id).eq('booking_token_hash', a.tokenHash).then(() => null, () => null); }
  }

  // 3) Unpaid card payments of the last TTL (+2 h for a last check): oldest first, bounded batch.
  const open = await db().from(PAY).select('*').eq('purpose', 'adhd_payment').in('status', ['created', 'failed'])
    .gt('created_at', new Date(now.getTime() - CARD_ATTEMPT_TTL_MS - 2 * 3600_000).toISOString()).order('created_at', { ascending: true }).limit(RECONCILE.scan);
  const due = ((open.data ?? []) as UpayPaymentRow[]).filter((p) => reconcileDue(p, now)).slice(0, RECONCILE.batch);
  for (const p of due) {
    if (!timeLeft()) { out.skipped_budget++; continue; }
    out.checked++;
    const v = await verifyPayment(p, { force: true, now, fetchImpl: o.fetchImpl }).catch(() => null);
    if (!v) { out.errors++; continue; }
    if (v.outcome === 'lookup_error') out.errors++;
    if (v.row.status === 'paid' || v.row.status === 'mismatch') {
      if (v.row.status === 'paid') out.paid++;
      const f = await fulfillCardPayment(v.row, now).catch(() => ({ outcome: 'error' as const }));
      if (f.outcome === 'approved') out.approved++; else if (f.outcome === 'review') out.review++;
    }
  }

  // 4) Expire unpaid attempts older than the TTL whose payment is still open (hidden; a late payment is still approved).
  const cutoff = new Date(now.getTime() - CARD_ATTEMPT_TTL_MS).toISOString();
  const old = await db().from(REQ).select('id,upay_payment_id').eq('payment_method', 'card').eq('status', 'awaiting_card').lt('created_at', cutoff).limit(100);
  const oldRows = (old.data ?? []) as { id: string; upay_payment_id: string | null }[];
  if (oldRows.length) {
    const linked = oldRows.map((x) => x.upay_payment_id).filter((x): x is string => Boolean(x));
    const pays = linked.length ? await db().from(PAY).select('id,status').in('id', linked) : { data: [] as { id: string; status: string }[] };
    const st = new Map(((pays.data ?? []) as { id: string; status: string }[]).map((p) => [p.id, p.status]));
    for (const x of oldRows) {
      const s = x.upay_payment_id ? st.get(x.upay_payment_id) : 'created';
      if (s !== 'created' && s !== 'failed') continue;
      const u = await db().from(REQ).update({ status: 'card_expired', updated_at: now.toISOString() }).eq('id', x.id).eq('status', 'awaiting_card').select('id');
      if (u.data?.length) out.expired++;
    }
  }
  return out;
}

// Its own secret (UPAY_RECONCILE_SECRET, ≥32 chars), not shared with other jobs; Vercel's CRON_SECRET also works.
function same(given: string | null, want: string | undefined) {
  if (!want || want.length < 32 || !given) return false;
  const a = Buffer.from(given), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function reconcileAuth(req: { headers: { get(n: string): string | null } }, env: Record<string, string | undefined> = process.env) {
  return same(req.headers.get('x-reconcile-secret'), env.UPAY_RECONCILE_SECRET)
    || (!!env.CRON_SECRET && same(req.headers.get('authorization'), `Bearer ${env.CRON_SECRET}`));
}
