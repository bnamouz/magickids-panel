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
import { amountFor, type MoxoStages } from '@/lib/booking/payments';
import { approveRequest, resumeApprovalNotice } from '@/lib/booking/adhd-approval';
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
    cardPrices: { assessment: amountFor('assessment', false) as number, assessmentMoxo: amountFor('assessment', true) as number, assessmentMoxoFirst: amountFor('assessment', true, 'first') as number, followup: amountFor('followup', false) },
  } as const;
}

/** Statuses the admin queue never shows: unfinished uploads and card attempts without a verified payment. */
export const ADMIN_HIDDEN_STATUSES = ['uploading', 'awaiting_card', 'card_expired'] as const;
/** An unpaid card attempt expires after a day (it then stays hidden; a late payment is still approved). */
export const CARD_ATTEMPT_TTL_MS = 24 * 3600_000;
/**
 * Ingress budget for the public create endpoint, taken atomically (card_ingress_take) before any checkout is read or
 * written, and counted per incoming request (also reused and refused ones). Fixed windows, so a blocked caller waits at
 * most one window (the cooldown is bounded); staff can clear a parent's phone/child buckets (resetCardLimits).
 * Tunable policy: [bucket kind, window seconds, max requests].
 */
export const CARD_LIMITS = {
  ipPer10Min: 5, ipPerDay: 20, phonePerHour: 4, phonePerDay: 8, childPerHour: 4, childPerDay: 8, pairPerHour: 3, pairPerDay: 6, globalPerHour: 100,
} as const;

export const CARD_DESCRIPTION: Record<'assessment' | 'assessmentMoxo' | 'assessmentMoxoFirst' | 'followup', string> = {
  assessment: 'אבחון קשב וריכוז – מכון ילדי הקסם',
  assessmentMoxo: 'אבחון קשב וריכוז ו-MOXO – מכון ילדי הקסם',
  assessmentMoxoFirst: 'אבחון קשב וריכוז ו-MOXO שלב ראשון – מכון ילדי הקסם',
  followup: 'ביקור מעקב קשב וריכוז – מכון ילדי הקסם',
};

export class CardError extends Error {
  constructor(public code: 'invalid_body' | 'rate_limited' | 'card_unavailable' | 'unavailable', public status: number) { super(code); }
}

export type CardInput = {
  visitType: 'assessment' | 'followup'; fund: 'clalit' | 'meuhedet' | 'leumit' | 'private'; moxo: boolean; moxoStages?: MoxoStages;
  childName: string; childId: string; parentName: string; phone: string; language: 'he' | 'ar' | 'en';
};

const hmac = (secret: string, v: string) => createHmac('sha256', secret).update(v).digest('hex');
const upayLang = (l: string) => (l === 'en' ? 'EN' : 'HE') as 'HE' | 'EN';
const descriptionFor = (visitType: string, moxo: boolean, stages: MoxoStages | null) => CARD_DESCRIPTION[visitType === 'followup' ? 'followup' : !moxo ? 'assessment' : stages === 'first' ? 'assessmentMoxoFirst' : 'assessmentMoxo'];

/** Normalised E.164 phone (same rules as the proof route); null when invalid. */
export function normalizePhone(raw: string) {
  const digits = raw.replace(/\D/g, '');
  const phone = raw.trim().startsWith('+') ? `+${digits}` : digits.startsWith('0') ? `+972${digits.slice(1)}` : `+${digits}`;
  return /^\+[1-9]\d{6,14}$/.test(phone) ? phone : null;
}
const bucketKeys = (secret: string, phone: string, childId: string) => ({
  phone: `phone:${hmac(secret, `card-phone:${phone}`)}`, child: `child:${hmac(secret, `card-child:${childId}`)}`, pair: `pair:${hmac(secret, `card-pair:${phone}:${childId}`)}`,
});

async function takeIngress(ipHash: string, k: ReturnType<typeof bucketKeys>) {
  const L = CARD_LIMITS;
  const rows: [string, number, number][] = [
    [`ip:${ipHash}`, 600, L.ipPer10Min], [`ip:${ipHash}`, 86400, L.ipPerDay],
    [k.pair, 3600, L.pairPerHour], [k.pair, 86400, L.pairPerDay], [k.phone, 3600, L.phonePerHour], [k.phone, 86400, L.phonePerDay],
    [k.child, 3600, L.childPerHour], [k.child, 86400, L.childPerDay], ['global', 3600, L.globalPerHour],
  ];
  const r = await db().rpc('card_ingress_take', { p_buckets: rows.map((x) => x[0]), p_windows: rows.map((x) => x[1]), p_limits: rows.map((x) => x[2]) });
  if (r.error) throw new CardError('unavailable', 503);
  if (r.data) throw new CardError('rate_limited', 429);
}

/** Staff recovery: clears the phone, child and phone+child buckets of one parent (not the IP or global ones). */
export async function resetCardLimits(rawPhone: string, childId: string, o: { secret?: string; actorId?: string | null } = {}) {
  const secret = o.secret ?? process.env.BOOKING_HASH_SECRET;
  const phone = normalizePhone(rawPhone);
  if (!phone || !/^[0-9]{9}$/.test(childId) || !secret || secret.length < 32) return { ok: false as const, error: 'invalid' as const };
  const k = bucketKeys(secret, phone, childId);
  // Audit first and required: short prefixes of the bucket keys (HMACs, no raw phone or ID). No audit, no reset.
  const buckets = [k.phone, k.child, k.pair].map((b) => b.slice(0, b.indexOf(':') + 13));
  const audit = await db().from('audit_log').insert({ actor_id: o.actorId ?? null, actor_type: 'user', action: 'adhd_card_limit_reset', entity_type: 'adhd_payment_request', entity_id: null, metadata: { buckets } });
  if (audit.error) return { ok: false as const, error: 'audit' as const };
  const d = await db().from('card_ingress_hits').delete().in('bucket', [k.phone, k.child, k.pair]).select('bucket');
  return d.error ? { ok: false as const, error: 'db' as const } : { ok: true as const, buckets, cleared: (d.data ?? []).length };
}

/** Grace for a just-inserted attempt whose UPAY row is still being created by another request. */
const LINK_GRACE_MS = 2 * 60_000;

/**
 * Creates (or hands back) a card checkout. Amount, description and target always come from the server.
 * At most one unpaid attempt per phone+child exists (unique index), so concurrent submits converge on one checkout.
 */
export async function createCardCheckout(b: CardInput, ctx: { ip: string; baseUrl: string; secret: string; now?: Date }) {
  if (!parentCardEnabled()) throw new CardError('card_unavailable', 409);
  const now = ctx.now ?? new Date();
  const moxo = b.visitType === 'assessment' && b.moxo;
  const stages: MoxoStages | null = moxo ? b.moxoStages ?? 'both' : null;
  const amount = amountFor(b.visitType, moxo, stages);
  if (amount === null || !Number.isInteger(amount) || amount <= 0) throw new CardError('card_unavailable', 409);
  const phone = normalizePhone(b.phone);
  if (!phone) throw new CardError('invalid_body', 400);
  const ipHash = hmac(ctx.secret, `card-ip:${ctx.ip || 'unknown'}`);
  const keys = bucketKeys(ctx.secret, phone, b.childId);
  const pairHash = keys.pair.slice(5);
  const description = descriptionFor(b.visitType, moxo, stages);
  await takeIngress(ipHash, keys);

  for (let round = 0; round < 3; round++) {
    const prev = await db().from(REQ).select('id,upay_payment_id,fund,visit_type,moxo,moxo_stages,amount_ils,created_at').eq('status', 'awaiting_card').eq('card_pair_hash', pairHash).limit(1);
    if (prev.error) throw new CardError('unavailable', 503);
    const p = prev.data?.[0] as { id: string; upay_payment_id: string | null; fund: string; visit_type: string; moxo: boolean; moxo_stages: MoxoStages | null; amount_ils: number | null; created_at: string } | undefined;
    if (p) {
      if (!p.upay_payment_id) {
        // Another request is still creating its UPAY row; an attempt left unlinked past the grace is recovered or dropped.
        if (now.getTime() - new Date(p.created_at).getTime() < LINK_GRACE_MS) throw new CardError('unavailable', 503);
        await recoverUnlinked({ id: p.id }, now);
        continue;
      }
      const pay = await db().from(PAY).select('*').eq('id', p.upay_payment_id).maybeSingle();
      if (pay.error || !pay.data) throw new CardError('unavailable', 503);
      const row = pay.data as UpayPaymentRow;
      if (row.status === 'paid' || row.status === 'mismatch') { await fulfillCardPayment(row, now); continue; }
      const same = p.visit_type === b.visitType && p.moxo === moxo && (p.moxo_stages ?? (p.moxo ? 'both' : null)) === stages && p.fund === b.fund && p.amount_ils === amount;
      if (same && row.purpose === 'adhd_payment' && row.target_id === p.id && toAgorot(row.expected_amount) === amount * 100) {
        const f = hostedForm({ reference: row.reference, amount, description, baseUrl: ctx.baseUrl, lang: upayLang(b.language) });
        return { action: f.action, fields: f.fields, reference: row.reference, reused: true };
      }
      // A different visit / fund / price: the old attempt is retired (a late payment for it is still approved).
      await db().from(REQ).update({ status: 'card_expired', updated_at: now.toISOString() }).eq('id', p.id).eq('status', 'awaiting_card');
      continue;
    }
    const id = randomUUID();
    const ins = await db().from(REQ).insert({
      id, visit_type: b.visitType, fund: b.fund, moxo, moxo_stages: stages, amount_ils: amount, payment_method: 'card', child_name: b.childName, child_id: b.childId,
      parent_name: b.parentName, phone, language: b.language, proof_path: null, proof_type: null, status: 'awaiting_card', ip_hash: ipHash, card_pair_hash: pairHash,
    });
    if (ins.error?.code === '23505') continue; // a concurrent submit won; take its checkout
    if (ins.error) throw new CardError('unavailable', 503);
    let c: Awaited<ReturnType<typeof createPayment>>;
    try {
      c = await createPayment({ purpose: 'adhd_payment', amount, description, targetId: id, createdBy: null, baseUrl: ctx.baseUrl, lang: upayLang(b.language) });
    } catch (e) {
      await db().from(REQ).delete().eq('id', id).eq('status', 'awaiting_card').is('upay_payment_id', null).then(() => null, () => null);
      const nc = e instanceof Error && e.message === 'not_configured';
      throw new CardError(nc ? 'card_unavailable' : 'unavailable', nc ? 409 : 503);
    }
    for (let i = 0; i < 2; i++) {
      const link = await db().from(REQ).update({ upay_payment_id: c.row.id, updated_at: now.toISOString() }).eq('id', id).eq('status', 'awaiting_card').is('upay_payment_id', null).select('id');
      if (!link.error && link.data?.length) return { action: c.action, fields: c.fields, reference: c.row.reference, reused: false };
    }
    // The UPAY row exists but the link did not stick: the reconciler links it (or drops the attempt); the parent retries.
    throw new CardError('unavailable', 503);
  }
  throw new CardError('unavailable', 503);
}

/** An attempt without upay_payment_id: link the UPAY row created for it, or drop it when none exists. */
async function recoverUnlinked(r: { id: string }, now: Date) {
  const pay = await db().from(PAY).select('id').eq('purpose', 'adhd_payment').eq('target_id', r.id).maybeSingle();
  if (pay.error) return 'error';
  if (pay.data) {
    const u = await db().from(REQ).update({ upay_payment_id: (pay.data as { id: string }).id, updated_at: now.toISOString() }).eq('id', r.id).is('upay_payment_id', null).select('id');
    return u.data?.length ? 'linked' : 'error';
  }
  await db().from(REQ).delete().eq('id', r.id).eq('payment_method', 'card').eq('status', 'awaiting_card').is('upay_payment_id', null);
  return 'dropped';
}

type ReqRow = {
  id: string; status: string; payment_method: string; visit_type: 'assessment' | 'followup'; moxo: boolean; moxo_stages: MoxoStages | null; amount_ils: number | null; language: string; phone: string;
  child_name: string; upay_payment_id: string | null; card_approved_at: string | null; card_notify_state: string | null; card_notify_claimed_at: string | null;
  booking_token_hash: string | null; created_at: string; card_notify_id: string | null; card_notify_token: string | null; card_redacted_at: string | null;
};
const NOTIFY_STATES = ['pending', 'accepted', 'failed', 'unknown', 'not_configured', 'unavailable'];
export const notifyState = (s: string) => (NOTIFY_STATES.includes(s) ? s : 'unknown');
/** notifyOnce results that mean nothing was sent yet (database trouble): the send stays pending and is resumed. */
const RESUMABLE = ['unavailable', 'pending'];

/** Records the outcome of the approval WhatsApp; the sealed token is dropped once the send is final. */
/** Failed persistence writes of one run (counted into the reconciler's errors). */
export type WriteErrors = { n: number };
const ok = async (q: PromiseLike<{ error: unknown }>, errs?: WriteErrors) => {
  const r = await Promise.resolve(q).catch((e: unknown) => ({ error: e }));
  if (r.error && errs) errs.n++;
  return !r.error;
};

export async function recordCardNotice(id: string, tokenHash: string, result: string, errs?: WriteErrors) {
  if (RESUMABLE.includes(result)) return 'pending';
  const state = notifyState(result);
  await ok(db().from(REQ).update({ card_notify_state: state, card_notify_token: null, card_notify_claimed_at: null })
    .eq('id', id).eq('booking_token_hash', tokenHash).eq('card_notify_state', 'pending'), errs);
  return state;
}

/** Marks the UPAY row as settled for its request, so the reconciler stops looking at it. */
async function settle(payId: string, now: Date, errs?: WriteErrors) {
  await ok(db().from(PAY).update({ target_settled_at: now.toISOString() }).eq('id', payId).is('target_settled_at', null), errs);
}

export type FulfillOutcome = 'approved' | 'already_approved' | 'review' | 'not_paid' | 'not_adhd' | 'not_found' | 'error';

/**
 * Brings the request in line with its verified UPAY row. Safe to call any number of times, concurrently, from return,
 * IPN, the status poll, the reconciler and the staff re-check: the conditional update lets exactly one caller approve.
 */
export async function fulfillCardPayment(pay: Pick<UpayPaymentRow, 'id' | 'purpose' | 'status' | 'target_id' | 'expected_amount' | 'reference' | 'upay_cashierid'>, now = new Date(), errs?: WriteErrors): Promise<{ outcome: FulfillOutcome; request: ReqRow | null; whatsapp?: string }> {
  const f = await fulfillInner(pay, now, errs);
  if ((pay.status === 'paid' || pay.status === 'mismatch') && ['approved', 'already_approved', 'review', 'not_found'].includes(f.outcome)) await settle(pay.id, now, errs);
  return f;
}

async function fulfillInner(pay: Pick<UpayPaymentRow, 'id' | 'purpose' | 'status' | 'target_id' | 'expected_amount' | 'reference' | 'upay_cashierid'>, now: Date, errs?: WriteErrors): Promise<{ outcome: FulfillOutcome; request: ReqRow | null; whatsapp?: string }> {
  if (pay.purpose !== 'adhd_payment' || !pay.target_id) return { outcome: 'not_adhd', request: null };
  const got = await db().from(REQ).select('*').eq('id', pay.target_id).maybeSingle();
  if (got.error) return { outcome: 'error', request: null };
  const r = got.data as ReqRow | null;
  if (!r || r.payment_method !== 'card' || r.upay_payment_id !== pay.id) return { outcome: 'not_found', request: r };
  const at = now.toISOString();
  const open = ['awaiting_card', 'card_expired'];
  // Moves the request to card_review; 'review' only once the row is confirmed out of the open states (else retried).
  const toReview = async (): Promise<{ outcome: FulfillOutcome; request: ReqRow | null }> => {
    const u = await db().from(REQ).update({ status: 'card_review', updated_at: at }).eq('id', r.id).in('status', open).eq('upay_payment_id', pay.id).select('id');
    if (u.error) return { outcome: 'error', request: r };
    if (u.data?.length) return { outcome: 'review', request: { ...r, status: 'card_review' } };
    const again = await db().from(REQ).select('*').eq('id', r.id).maybeSingle();
    const cur = again.data as ReqRow | null;
    if (again.error || !cur || open.includes(cur.status)) return { outcome: 'error', request: r };
    return { outcome: cur.card_approved_at ? 'already_approved' : 'review', request: cur };
  };
  if (pay.status === 'mismatch') return open.includes(r.status) ? toReview() : { outcome: 'review', request: r };
  if (pay.status !== 'paid') return { outcome: 'not_paid', request: r };
  if (!open.includes(r.status)) return { outcome: r.card_approved_at ? 'already_approved' : 'review', request: r };
  // Personal fields already removed by retention: there is no phone to send a link to; staff decide.
  if (r.card_redacted_at) return toReview();
  // The amount snapshot must still match the server price for this visit, and the UPAY row's expected amount.
  const price = amountFor(r.visit_type, r.visit_type === 'assessment' && r.moxo, r.moxo_stages);
  if (price === null || r.amount_ils !== price || toAgorot(pay.expected_amount) !== price * 100) return toReview();
  // Approval, outbox id and sealed link are written in one conditional update; the send can then be resumed after a crash.
  const a = await approveRequest(r, {
    from: open, actor: { id: null, type: 'system' }, action: 'adhd_payment_card_approved', match: { upay_payment_id: pay.id, payment_method: 'card' },
    patch: { card_approved_at: at }, metadata: { upay_reference: pay.reference, upay_cashierid: pay.upay_cashierid }, now, durable: true,
  });
  if (!a.ok) return a.reason === 'state' ? { outcome: 'already_approved', request: r } : { outcome: 'error', request: r };
  const state = await recordCardNotice(r.id, a.tokenHash, a.whatsapp, errs);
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
  /** Request details were blanked by retention before this payment arrived: identify the payer in the UPAY console. */
  redacted: boolean;
};
export function cardDetails(req: Pick<ReqRow, 'card_approved_at' | 'card_notify_state'> & { card_redacted_at?: string | null }, pay: UpayPaymentRow): CardDetails {
  const four = [pay.raw_ipn?.values?.fourdigits, pay.raw_return?.values?.fourdigits].find((v) => typeof v === 'string' && /^\d{4}$/.test(v)) ?? null;
  const lookup = (pay.raw_lookup ?? {}) as { decision?: { reason?: string | null }; error?: string };
  return {
    reference: pay.reference, upayStatus: pay.status, cashierId: pay.upay_cashierid, last4: four, paidAt: pay.paid_at,
    autoApproved: Boolean(req.card_approved_at), approvedAt: req.card_approved_at, whatsapp: req.card_notify_state,
    reason: lookup.decision?.reason ?? lookup.error ?? null, lastCheckAt: pay.last_verify_at, redacted: Boolean(req.card_redacted_at),
  };
}

/** Admin: card details for the listed request ids (only card rows linked to their UPAY row). */
export async function loadCardDetails(ids: string[]): Promise<Record<string, CardDetails>> {
  if (!ids.length) return {};
  const reqs = await db().from(REQ).select('id,upay_payment_id,card_approved_at,card_notify_state,card_redacted_at').in('id', ids.slice(0, 500)).eq('payment_method', 'card');
  const rows = (reqs.data ?? []) as Pick<ReqRow, 'id' | 'upay_payment_id' | 'card_approved_at' | 'card_notify_state' | 'card_redacted_at'>[];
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
  const r = await db().from(REQ).select('id,status,visit_type,moxo,moxo_stages,amount_ils,child_name,created_at').eq('payment_method', 'card').in('status', ['awaiting_card', 'card_expired'])
    .gt('created_at', new Date(now.getTime() - 7 * 864e5).toISOString()).order('created_at', { ascending: false }).limit(50);
  const rows = (r.data ?? []) as Pick<ReqRow, 'id' | 'status' | 'visit_type' | 'moxo' | 'moxo_stages' | 'amount_ils' | 'child_name' | 'created_at'>[];
  const details = await loadCardDetails(rows.map((x) => x.id));
  return rows.filter((x) => details[x.id]).map((x) => ({
    id: x.id, status: x.status as 'awaiting_card' | 'card_expired', visitType: x.visit_type, moxo: x.moxo, moxoStages: x.moxo_stages, amount: x.amount_ils, childName: x.child_name, createdAt: x.created_at, card: details[x.id],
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
/**
 * batch: unpaid rows verified per run; settleBatch: paid-but-unsettled rows per run; budgetMs: wall time per run;
 * notifyLeaseMs: how long a pending WhatsApp may be in flight before it is resumed; leaseMs: the run lease;
 * paidLookbackMs: late-payment recovery horizon (payments created within 7 days; older ones only via callback / staff).
 */
export const RECONCILE = { batch: 20, settleBatch: 25, budgetMs: 40_000, notifyLeaseMs: 2 * 60_000, leaseMs: 90_000, paidLookbackMs: 7 * 864e5 } as const;

/** Abandoned unpaid card attempts keep their personal fields for 30 days after they expired, then they are blanked. */
export const CARD_RETENTION_MS = 30 * 864e5;
/** Retention has its own per-run budget of fresh UPAY lookups, separate from the recovery batch (RECONCILE.batch). */
export const RETENTION_BATCH = 20;
/** Only these lookup answers count as unpaid for retention: no transaction for the reference, or every one declined. */
const RETENTION_UNPAID = new Set(['no_transaction', 'declined']);

/**
 * Blanks child name, child ID, parent name and phone ('' + card_redacted_at) on card_expired rows last changed more than
 * CARD_RETENTION_MS ago, only after a fresh UPAY lookup in this run shows no successful transaction. A lookup that is
 * unavailable, throttled or not final skips the row (retried on a later run). A payment found paid or mismatched goes
 * through normal fulfilment instead. The blanking itself (card_redact_expired) locks the request and its UPAY row and
 * re-checks status, binding and this run's lookup, so a payment marked paid concurrently is never blanked.
 * Never review, approved, booked or bank/Bit rows; the UPAY rows are kept; the pair hash is cleared.
 */
async function redactExpired(now: Date, out: { redacted: number; errors: number; retention_skipped: number }, errs: WriteErrors, timeLeft: () => boolean, fetchImpl?: typeof fetch) {
  const cutoff = new Date(now.getTime() - CARD_RETENTION_MS).toISOString();
  const q = await db().from(REQ).select('id,upay_payment_id').eq('payment_method', 'card').eq('status', 'card_expired').is('card_redacted_at', null)
    .is('booking_token_hash', null).lt('updated_at', cutoff).not('upay_payment_id', 'is', null)
    .order('card_retention_checked_at', { ascending: true, nullsFirst: true }).order('updated_at', { ascending: true }).limit(RETENTION_BATCH);
  if (q.error) { out.errors++; return; }
  const rows = (q.data ?? []) as { id: string; upay_payment_id: string }[];
  if (!rows.length) return;
  // Fair rotation: every selected row moves to the back of the queue, so rows that keep being skipped (lookup
  // unavailable, payment not final) cannot hold back the others.
  await ok(db().from(REQ).update({ card_retention_checked_at: now.toISOString() }).in('id', rows.map((r) => r.id)), errs);
  const pays = await db().from(PAY).select('*').in('id', rows.map((r) => r.upay_payment_id));
  if (pays.error) { out.errors++; return; }
  const byId = new Map(((pays.data ?? []) as UpayPaymentRow[]).map((p) => [p.id, p]));
  const runStart = now.toISOString();
  const verified: string[] = [];
  for (const r of rows) {
    const p = byId.get(r.upay_payment_id);
    if (!p || p.target_id !== r.id || p.purpose !== 'adhd_payment') { out.retention_skipped++; continue; }
    if (!timeLeft()) { out.retention_skipped++; continue; }
    let cur = p;
    if (p.status === 'created' || p.status === 'failed') {
      const v = await verifyPayment(p, { force: true, now, fetchImpl }).catch(() => null);
      if (!v) { out.retention_skipped++; continue; }
      cur = v.row;
      const reason = (cur.raw_lookup as { decision?: { reason?: string | null } } | null)?.decision?.reason ?? '';
      if ((v.outcome === 'pending' || v.outcome === 'failed') && RETENTION_UNPAID.has(reason)) { verified.push(p.id); continue; }
      if (cur.status !== 'paid' && cur.status !== 'mismatch') { out.retention_skipped++; continue; }
    }
    // Paid or mismatched at UPAY: never blanked; normal fulfilment (approval, or staff review).
    if (cur.status === 'paid' || cur.status === 'mismatch') {
      const f = await fulfillCardPayment(cur, now, errs).catch(() => ({ outcome: 'error' as const }));
      if (f.outcome === 'error') out.errors++;
    } else out.retention_skipped++;
  }
  if (!verified.length) return;
  const u = await db().rpc('card_redact_expired', { p_cutoff: cutoff, p_pay_ids: verified, p_verified_after: runStart });
  if (u.error || typeof u.data !== 'number') { out.errors++; return; }
  out.redacted += u.data;
  out.retention_skipped += verified.length - u.data;
}

/** One run at a time across all servers (a row lease in upay_cron_leases), independent of the scheduler. */
async function takeLease(now: Date) {
  const holder = randomUUID();
  const u = await db().from('upay_cron_leases').update({ holder, expires_at: new Date(now.getTime() + RECONCILE.leaseMs).toISOString() })
    .eq('name', 'upay-reconcile').lt('expires_at', now.toISOString()).select('name');
  if (u.error) throw new Error('lease_unavailable');
  return u.data?.length ? holder : null;
}
async function releaseLease(holder: string, errs: WriteErrors) {
  await ok(db().from('upay_cron_leases').update({ expires_at: new Date(0).toISOString() }).eq('name', 'upay-reconcile').eq('holder', holder), errs);
}

/** Unpaid ADHD rows that are due for a check, selected in the database (never "first N, then filter"), least recently checked first. */
async function dueOpenRows(now: Date) {
  const t = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const base = () => db().from(PAY).select('*').eq('purpose', 'adhd_payment').in('status', ['created', 'failed']).gt('created_at', t(CARD_ATTEMPT_TTL_MS + 2 * 3600_000));
  const [never, young, old] = await Promise.all([
    base().is('last_verify_at', null).lt('created_at', t(2 * 60_000)).order('created_at', { ascending: true }).limit(RECONCILE.batch),
    base().gt('created_at', t(3600_000)).lt('last_verify_at', t(5 * 60_000 - 1)).order('last_verify_at', { ascending: true }).limit(RECONCILE.batch),
    base().lt('created_at', t(3600_000)).lt('last_verify_at', t(3600_000 - 1)).order('last_verify_at', { ascending: true }).limit(RECONCILE.batch),
  ]);
  if (never.error || young.error || old.error) return null;
  const seen = new Set<string>();
  // Never-checked first, then by how long ago the last check was.
  const rows = ([...(never.data ?? []), ...(young.data ?? []), ...(old.data ?? [])] as UpayPaymentRow[])
    .filter((p) => !seen.has(p.id) && seen.add(p.id) && reconcileDue(p, now))
    .sort((x, y) => (x.last_verify_at ? new Date(x.last_verify_at).getTime() : 0) - (y.last_verify_at ? new Date(y.last_verify_at).getTime() : 0));
  return rows.slice(0, RECONCILE.batch);
}

/** Of these UPAY rows, the ones whose request links back to them (only correctly linked targets are reconciled). */
async function linkedOnly<T extends { id: string; target_id: string | null }>(rows: T[], now: Date) {
  if (!rows.length) return rows;
  const r = await db().from(REQ).select('id,upay_payment_id').in('upay_payment_id', rows.map((p) => p.id));
  if (r.error) throw new Error('db');
  const ok = new Set(((r.data ?? []) as { id: string; upay_payment_id: string }[]).map((x) => `${x.id}/${x.upay_payment_id}`));
  const orphans = rows.filter((p) => !(p.target_id && ok.has(`${p.target_id}/${p.id}`))).map((p) => p.id);
  // Orphans (their attempt was dropped) are not looked up; their check time moves on so they cannot crowd out others.
  if (orphans.length) await db().from(PAY).update({ last_verify_at: now.toISOString() }).in('id', orphans).then(() => null, () => null);
  return rows.filter((p) => p.target_id && ok.has(`${p.target_id}/${p.id}`));
}

/**
 * Trusted reconciliation (cron): links or drops attempts whose UPAY row was never linked, settles verified payments
 * that were never fulfilled, resumes approval WhatsApps whose send never finished (same id and link), re-checks
 * unpaid card payments that are due, and expires old unpaid attempts. Bounded by batch sizes and a time budget, one
 * run at a time. Never creates checkouts, never trusts callbacks, never clears a mismatch, never deletes payments.
 */
export async function reconcileCardPayments(o: { now?: Date; fetchImpl?: typeof fetch } = {}) {
  const now = o.now ?? new Date();
  const started = Date.now();
  const out = { checked: 0, paid: 0, approved: 0, review: 0, expired: 0, resumed: 0, linked: 0, dropped: 0, errors: 0, redacted: 0, retention_skipped: 0, skipped_budget: 0, enabled: true, locked: false };
  const errs: WriteErrors = { n: 0 };
  if (!upayConfig()) return { ...out, enabled: false };
  const holder = await takeLease(now);
  if (!holder) return { ...out, locked: true };
  try {
    const timeLeft = () => Date.now() - started < RECONCILE.budgetMs;
    const at = now.toISOString();

    // 0) Attempts whose UPAY row was created but never linked (crash between the two writes).
    const unl = await db().from(REQ).select('id').eq('payment_method', 'card').eq('status', 'awaiting_card').is('upay_payment_id', null)
      .lt('created_at', new Date(now.getTime() - LINK_GRACE_MS).toISOString()).order('created_at', { ascending: true }).limit(20);
    if (unl.error) out.errors++;
    for (const r of (unl.data ?? []) as { id: string }[]) {
      if (!timeLeft()) { out.skipped_budget++; continue; }
      const x = await recoverUnlinked(r, now).catch(() => 'error');
      if (x === 'linked') out.linked++; else if (x === 'dropped') out.dropped++; else out.errors++;
    }

    // 1) Paid (or mismatch) at UPAY but the request never reached its final state. Only unsettled rows are selected,
    //    least recently tried first (fair rotation), within the late-payment horizon.
    const paid = await db().from(PAY).select('*').eq('purpose', 'adhd_payment').in('status', ['paid', 'mismatch']).is('target_settled_at', null)
      .gt('created_at', new Date(now.getTime() - RECONCILE.paidLookbackMs).toISOString())
      .order('settle_checked_at', { ascending: true, nullsFirst: true }).limit(RECONCILE.settleBatch);
    if (paid.error) out.errors++;
    for (const p of (paid.data ?? []) as UpayPaymentRow[]) {
      if (!timeLeft()) { out.skipped_budget++; continue; }
      await ok(db().from(PAY).update({ settle_checked_at: at }).eq('id', p.id), errs);
      const f = await fulfillCardPayment(p, now, errs).catch(() => ({ outcome: 'error' as const }));
      if (f.outcome === 'approved') out.approved++; else if (f.outcome === 'review') out.review++; else if (f.outcome === 'error') out.errors++;
    }

    // 2) Approval WhatsApps still pending past the lease: resumed with the same outbox id and link; an uncertain send is
    //    never repeated (it becomes 'unknown' for staff), a definite failure becomes 'failed' for staff.
    const lease = new Date(now.getTime() - RECONCILE.notifyLeaseMs).toISOString();
    const pend = await db().from(REQ).select('*').eq('payment_method', 'card').eq('status', 'approved').eq('card_notify_state', 'pending').lt('card_notify_claimed_at', lease)
      .order('card_notify_claimed_at', { ascending: true }).limit(10);
    if (pend.error) out.errors++;
    for (const r of (pend.data ?? []) as ReqRow[]) {
      if (!timeLeft()) { out.skipped_budget++; continue; }
      const claim = await db().from(REQ).update({ card_notify_claimed_at: at }).eq('id', r.id).eq('card_notify_state', 'pending').eq('card_notify_claimed_at', r.card_notify_claimed_at as string).select('id');
      if (claim.error) { out.errors++; continue; }
      if (!claim.data?.length || !r.booking_token_hash) continue;
      const res = await resumeApprovalNotice(r).catch(() => 'pending');
      const state = await recordCardNotice(r.id, r.booking_token_hash, res, errs);
      if (state !== 'pending') out.resumed++;
    }

    // 3) Unpaid card payments that are due for a check (selected in the database), correctly linked only.
    const dueRaw = await dueOpenRows(now);
    if (!dueRaw) out.errors++;
    const due = await linkedOnly(dueRaw ?? [], now).catch(() => { out.errors++; return [] as UpayPaymentRow[]; });
    for (const p of due) {
      if (!timeLeft()) { out.skipped_budget++; continue; }
      out.checked++;
      const v = await verifyPayment(p, { force: true, now, fetchImpl: o.fetchImpl }).catch(() => null);
      if (!v) { out.errors++; continue; }
      if (v.outcome === 'lookup_error') out.errors++;
      if (v.row.status === 'paid' || v.row.status === 'mismatch') {
        if (v.row.status === 'paid') out.paid++;
        const f = await fulfillCardPayment(v.row, now, errs).catch(() => ({ outcome: 'error' as const }));
        if (f.outcome === 'approved') out.approved++; else if (f.outcome === 'review') out.review++;
      }
    }

    // 4) Expire unpaid attempts older than the TTL whose payment is still open (hidden; a late payment is still approved).
    const cutoff = new Date(now.getTime() - CARD_ATTEMPT_TTL_MS).toISOString();
    const old = await db().from(REQ).select('id,upay_payment_id').eq('payment_method', 'card').eq('status', 'awaiting_card').lt('created_at', cutoff)
      .not('upay_payment_id', 'is', null).order('created_at', { ascending: true }).limit(100);
    if (old.error) out.errors++;
    const oldRows = (old.data ?? []) as { id: string; upay_payment_id: string }[];
    if (oldRows.length) {
      const pays = await db().from(PAY).select('*').in('id', oldRows.map((x) => x.upay_payment_id));
      if (pays.error) out.errors++;
      const byId = new Map(((pays.data ?? []) as UpayPaymentRow[]).map((p) => [p.id, p]));
      for (const x of oldRows) {
        const pr = byId.get(x.upay_payment_id);
        if (!pr) continue; // payment not readable: never treated as unpaid
        if (pr && (pr.status === 'paid' || pr.status === 'mismatch')) { if (timeLeft()) await fulfillCardPayment(pr, now, errs).catch(() => { out.errors++; }); continue; }
        if (pr.status !== 'created' && pr.status !== 'failed') continue;
        const u = await db().from(REQ).update({ status: 'card_expired', updated_at: at }).eq('id', x.id).eq('status', 'awaiting_card').select('id');
        if (u.error) out.errors++; else if (u.data?.length) out.expired++;
      }
    }

    // 5) Ingress counters older than two days are useless (the longest window is one day).
    await ok(db().from('card_ingress_hits').delete().lt('window_start', new Date(now.getTime() - 2 * 864e5).toISOString()), errs);

    // 6) Retention: personal fields of card attempts that expired unpaid more than CARD_RETENTION_MS ago are blanked.
    if (timeLeft()) await redactExpired(now, out, errs, timeLeft, o.fetchImpl);
    return out;
  } finally {
    await releaseLease(holder, errs);
    out.errors += errs.n;
  }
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
