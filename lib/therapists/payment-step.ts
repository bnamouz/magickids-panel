// Treatment payment step. After the therapist sets a time the parent chooses cash
// or card (full price or a 20% deposit). The time is held in the database and is
// written to the calendar only once the choice is complete. When the therapist
// marks the session as finished, an open card balance is requested by WhatsApp.
// State changes are atomic SQL functions (supabase/migrations/20261202150000_*).
import { createHash, randomUUID } from 'node:crypto';
import { getSupabaseAdmin } from '@/lib/supabase';
import { notifyOnce } from '@/lib/moxo/notification';
import { emailOnce } from './mail';
import { markEventCompleted, syncTreatment } from './calendar';
import { bookingProfile, slugForTherapist, treatmentLabels } from './parent-booking';
import { therapistPortalLink } from './portal-link';
import { INSTITUTE_ADDRESS, INSTITUTE_MAP, SERVICE_PREFIX, parsePricing, serviceFor } from './therapist-time';
import { cancelUrlOrNull } from '@/lib/booking/cancel-tokens';
import { cancelBlock } from '@/lib/booking/cancel-copy';
import { hashLinkToken, linkCheckout, newLinkToken, parentPayEnabled, settleStage3, type Link } from '@/lib/payments/stage3';
import { verifyPayment, type UpayPaymentRow } from '@/lib/payments/upay-service';
import { balanceMessage, confirmedMessage, effectiveDeadline, holdDeadline, holdExpiredMessage, paymentStepMessage, planUrl, summarize, validPlanToken,
  type PlanRow, type PlanSummary } from './payment-step-core';

const db = () => getSupabaseAdmin();
const REQ = 'id,therapist_id,therapist,status,scheduled_at,duration_minutes,contact_name,patient_name,phone,language,availability,calendar_sync,calendar_event_id,room,completed_at,followup_of';
type Req = { id: string; therapist_id: string | null; therapist: string | null; status: string; scheduled_at: string | null; duration_minutes: number | null;
  contact_name: string; patient_name: string; phone: string; language: string; availability: string | null; calendar_sync: string;
  calendar_event_id: string | null; room: string | null; completed_at: string | null; followup_of: string | null };
/** `paid`/`review`/`inflight` describe the current cycle of the plan. `prior` = card money (or a capture under
 *  review) of an earlier cycle of the same request, e.g. a deposit of an appointment that was cancelled. */
type Paid = { paid: number; review: boolean; inflight: boolean; prior: boolean };
/** A hosted checkout that was opened this recently and has no result yet blocks a second one. */
const INFLIGHT_MS = 5 * 60_000;
/** Lifetime of one hosted checkout; matches the 'paying' window of release_treatment_hold. */
const ATTEMPT_MS = 30 * 60_000;
const NONE: Paid = { paid: 0, review: false, inflight: false, prior: false };

/** Card is offered only while parent card payments are switched on and UPAY is configured. */
export const cardAvailable = () => parentPayEnabled();

/** Verified card money per request, plus whether a capture is under review or a checkout is still open. */
async function paidState(plans: Pick<PlanRow, 'request_id' | 'token_version'>[]): Promise<Record<string, Paid>> {
  const out: Record<string, Paid> = {};
  if (!plans.length) return out;
  const versionOf = new Map(plans.map(p => [p.request_id, p.token_version]));
  const bound = await db().from('treatment_plan_links').select('link_id,request_id,plan_version').in('request_id', [...versionOf.keys()]);
  if (bound.error) throw new Error('unavailable');
  const ids = (bound.data ?? []).map(b => b.link_id as string);
  if (!ids.length) return out;
  const links = await db().from('payment_links').select('id,amount_agorot,paid_at,review_reason,revoked_at,upay_payment_id,created_at').in('id', ids);
  if (links.error) throw new Error('unavailable');
  const open = (links.data ?? []).filter(l => !l.paid_at && !l.review_reason && l.upay_payment_id).map(l => l.upay_payment_id as string);
  const pays = open.length ? await db().from('upay_payments').select('id,status').in('id', open) : { data: [], error: null };
  if (pays.error) throw new Error('unavailable');
  const statusOf = new Map((pays.data ?? []).map(p => [p.id as string, p.status as string]));
  const byId = new Map((links.data ?? []).map(l => [l.id as string, l]));
  for (const b of bound.data ?? []) {
    const l = byId.get(b.link_id as string);
    if (!l) continue;
    const s = out[b.request_id as string] ??= { ...NONE };
    const status = l.upay_payment_id ? statusOf.get(l.upay_payment_id as string) : undefined;
    // An earlier cycle never counts for this appointment; its money only needs a staff decision.
    if (b.plan_version !== versionOf.get(b.request_id as string)) { if (l.paid_at || l.review_reason || status === 'mismatch' || status === 'paid') s.prior = true; continue; }
    if (l.review_reason || status === 'mismatch') s.review = true;
    else if (l.paid_at) s.paid += l.amount_agorot as number;
    // Verified but not settled yet, or opened a moment ago and still without a result.
    else if (status === 'paid' || (status === 'created' && !l.revoked_at && Date.parse(l.created_at as string) > Date.now() - INFLIGHT_MS)) s.inflight = true;
  }
  return out;
}

export async function loadPlan(requestId: string) {
  const [p, r] = await Promise.all([
    db().from('treatment_payment_plans').select('*').eq('request_id', requestId).maybeSingle(),
    db().from('treatment_requests').select(REQ).eq('id', requestId).maybeSingle(),
  ]);
  if (p.error || r.error) throw new Error('unavailable');
  if (!p.data || !r.data) return null;
  const plan = p.data as PlanRow, request = r.data as Req;
  const paid = (await paidState([plan]))[requestId] ?? NONE;
  return { plan, request, paid, summary: summarize(plan, paid.paid, request.scheduled_at, paid.review) };
}

/** Opens the plan of a request that was just scheduled. 'skipped' = too close to the start. */
export async function openPlan(requestId: string, therapistId: string, priceAgorot: number, start: string) {
  const hold = holdDeadline(Date.now(), Date.parse(start));
  if (!hold) return 'skipped' as const;
  const r = await db().rpc('open_treatment_plan', { p_id: requestId, p_therapist: therapistId, p_price: priceAgorot, p_hold: hold.toISOString() });
  return r.error ? 'failed' as const : (r.data as 'opened' | 'kept' | 'not_assigned' | 'invalid_state' | 'invalid_request');
}

async function messageContext(request: Req) {
  const slug = request.therapist_id ? await slugForTherapist(request.therapist_id).catch(() => null) : null;
  const p = slug ? await bookingProfile(slug).catch(() => null) : null;
  const name = (p?.therapist.name as string | undefined) ?? request.therapist ?? '';
  const service = p ? serviceFor(parsePricing(p.pricing), request) : undefined;
  return { contactName: request.contact_name, patientName: request.patient_name, therapistFirst: name.split(' ')[0],
    label: service?.label.split(' · ')[0] ?? treatmentLabels(p?.therapist.treatments).he,
    scheduledAt: request.scheduled_at!, duration: request.duration_minutes ?? 0 };
}

/** WhatsApp from the institute number with the parent's personal link. Once per plan version. */
export async function notifyPaymentStep(requestId: string) {
  const s = await loadPlan(requestId);
  if (!s || s.plan.status !== 'awaiting' || s.request.status !== 'scheduled' || !s.request.scheduled_at) return 'skipped';
  const text = paymentStepMessage({ ...await messageContext(s.request), price: s.summary.price, deadline: s.summary.deadline,
    link: planUrl(requestId, s.plan.token_version, 'he'), card: cardAvailable() });
  return notifyOnce(`therapy-pay-step:${requestId}:${s.plan.token_version}`, s.request.phone, text, { sender: 'institute' });
}

/** After the plan is confirmed: write the calendar event and tell the parent. */
async function afterConfirm(requestId: string) {
  const calendar = await syncTreatment(requestId).catch(() => 'failed');
  const s = await loadPlan(requestId);
  if (!s || s.plan.status !== 'confirmed' || s.request.status !== 'scheduled' || !s.request.scheduled_at) return { calendar, whatsapp: 'skipped' };
  const link = cancelUrlOrNull('treatment', requestId, 'he');
  const text = confirmedMessage({ ...await messageContext(s.request), plan: s.summary, address: INSTITUTE_ADDRESS, map: INSTITUTE_MAP,
    cancelBlock: link ? cancelBlock(link, 'he') : null });
  const whatsapp = await notifyOnce(`therapy-pay-confirmed:${requestId}:${s.plan.token_version}`, s.request.phone, text, { sender: 'institute' }).catch(() => 'unknown');
  return { calendar, whatsapp };
}

async function confirm(requestId: string, method: 'cash' | 'card', share: 'full' | 'deposit' | null, staffId: string | null) {
  const r = await db().rpc('confirm_treatment_plan', { p_id: requestId, p_method: method, p_share: share, p_staff: staffId });
  if (r.error) throw new Error('unavailable');
  if (r.data === 'confirmed') await afterConfirm(requestId);
  return r.data as 'confirmed' | 'already' | 'closed' | 'not_found' | 'invalid_request' | 'paid' | 'unpaid';
}

/** Confirms an awaiting plan once verified card money covers the deposit. Idempotent. */
export async function reconcilePlan(requestId: string) {
  const s = await loadPlan(requestId);
  if (!s) return 'not_found';
  if (s.plan.status !== 'awaiting' || s.request.status !== 'scheduled' || s.paid.paid < s.plan.deposit_agorot) return s.plan.status;
  return confirm(requestId, 'card', s.paid.paid >= s.plan.price_agorot ? 'full' : 'deposit', null);
}

/** Called after a payment link settled (lib/payments/stage3.ts). Links of other flows are ignored. */
export async function onPaymentLinkSettled(linkId: string | null | undefined) {
  if (!linkId) return;
  const b = await db().from('treatment_plan_links').select('request_id,kind').eq('link_id', linkId).maybeSingle();
  if (b.error || !b.data) return;
  const id = b.data.request_id as string;
  await reconcilePlan(id);
  if (b.data.kind === 'balance') await noteCompletion(id).catch(() => null);
}

/** Whether a payment link is a card attempt of a treatment plan (used by the UPAY return route). */
export async function isPlanLink(linkId: string) {
  const b = await db().from('treatment_plan_links').select('link_id').eq('link_id', linkId).maybeSingle();
  return !b.error && !!b.data;
}

/** Payment line written into the calendar event of a finished session. */
function completionNote(s: NonNullable<Awaited<ReturnType<typeof loadPlan>>> | null) {
  const head = 'המפגש הסתיים.';
  if (!s || s.plan.status !== 'confirmed') return head;
  const p = s.summary;
  if (p.cash_received) return `${head} התשלום התקבל במזומן.`;
  if (p.balance <= 0) return `${head} שולם במלואו בכרטיס אשראי.`;
  if (p.method === 'cash') return `${head} תשלום במזומן: טרם סומן שהתקבל.`;
  return `${head} שולמו ${p.paid} ₪ בכרטיס אשראי; יתרה לתשלום: ${p.balance} ₪.`;
}
async function noteCompletion(requestId: string) {
  const s = await loadPlan(requestId).catch(() => null);
  if (s && !s.request.completed_at) return 'skipped';
  return markEventCompleted(requestId, completionNote(s));
}

/** Re-checks open hosted checkouts of the plan with UPAY, then reconciles. Fail-soft. */
async function refreshAttempts(requestId: string) {
  try {
    const bound = await db().from('treatment_plan_links').select('link_id').eq('request_id', requestId).order('created_at', { ascending: false }).limit(3);
    const ids = (bound.data ?? []).map(b => b.link_id as string);
    if (!ids.length) return;
    const links = await db().from('payment_links').select('id,upay_payment_id').in('id', ids).is('paid_at', null).is('review_reason', null).not('upay_payment_id', 'is', null);
    for (const l of links.data ?? []) {
      const pay = await db().from('upay_payments').select('*').eq('id', l.upay_payment_id as string).maybeSingle();
      let row = pay.data as UpayPaymentRow | null;
      if (!row) continue;
      if (row.status === 'created') row = (await verifyPayment(row, { force: true }).catch(() => null))?.row ?? row;
      if (row.status === 'paid' || row.status === 'mismatch') await settleStage3(row).catch(() => null);
    }
    await reconcilePlan(requestId);
  } catch { /* the reconcile cron and the next view retry */ }
}

async function therapistOf(request: Req) {
  if (!request.therapist_id) return null;
  const t = await db().from('therapists').select('*').eq('id', request.therapist_id).maybeSingle();
  return t.data ?? null;
}
const whenHe = (s: string) => new Intl.DateTimeFormat('he-IL-u-nu-latn', { timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(s));

async function release(requestId: string, reason: 'payment_hold_expired' | 'payment_declined') {
  const before = await db().from('treatment_requests').select(REQ).eq('id', requestId).maybeSingle();
  const changeId = randomUUID();
  const r = await db().rpc('release_treatment_hold', { p_id: requestId, p_change: changeId, p_reason: reason });
  if (r.error) throw new Error('unavailable');
  // Verified card money arrived in the meantime: confirm instead of releasing.
  if (r.data === 'paid') await reconcilePlan(requestId).catch(() => null);
  if (r.data !== 'released') return r.data as string;
  const request = before.data as Req | null;
  // An event exists only when the time was moved after an earlier confirmation; the regular sync removes it.
  if (request?.calendar_event_id) await syncTreatment(requestId).catch(() => 'failed');
  // The parents are told once, from the institute number, that the appointment was cancelled. Not when they declined the time themselves.
  if (reason === 'payment_hold_expired' && request?.scheduled_at && request.phone)
    await notifyOnce(`therapy-hold-expired:${changeId}`, request.phone, holdExpiredMessage(await messageContext(request)), { sender: 'institute' }).catch(() => 'unknown');
  const t = request ? await therapistOf(request) : null;
  if (t && request?.scheduled_at) {
    // A hold that ran out is a cancelled appointment: the parents did not finish the booking by choosing how to pay.
    const expired = reason === 'payment_hold_expired';
    const subject = expired ? 'התור בוטל: ההורים לא השלימו את קביעת התור — ילדי הקסם' : 'מועד שנשמר שוחרר — ילדי הקסם';
    const what = expired
      ? `התור שנשמר ל${whenHe(request.scheduled_at)} בוטל, כי ההורים לא השלימו את קביעת התור: הם לא בחרו אמצעי תשלום עד המועד האחרון.`
      : `המועד שנשמר ל${whenHe(request.scheduled_at)} שוחרר, כי ההורים סימנו שהמועד אינו מתאים להם.`;
    await emailOnce(`treatment-hold-released:${changeId}`, t.email, subject,
      `שלום ${t.name},\n${what} הפנייה נשארה ברשימה שלך לתיאום מועד חדש.\n${await therapistPortalLink(t)}\nהקישור אישי, אין להעבירו לאחרים.`).catch(() => null);
  }
  return 'released';
}

/** Releases holds whose deadline passed. Called lazily (diary, parent page, worker); bounded and fail-soft. */
export async function expireHolds(limit = 20) {
  let released = 0;
  try {
    const open = await db().from('treatment_payment_plans').select('request_id,hold_expires_at').eq('status', 'awaiting').order('hold_expires_at').limit(limit);
    if (open.error || !open.data?.length) return released;
    const rows = await db().from('treatment_requests').select('id,scheduled_at').in('id', open.data.map(p => p.request_id as string));
    const startOf = new Map((rows.data ?? []).map(r => [r.id as string, r.scheduled_at as string | null]));
    for (const p of open.data) {
      const id = p.request_id as string;
      if (effectiveDeadline(p.hold_expires_at as string, startOf.get(id) ?? null).getTime() > Date.now()) continue;
      await refreshAttempts(id);
      if (await release(id, 'payment_hold_expired').catch(() => 'failed') === 'released') released++;
    }
  } catch { /* next call retries */ }
  return released;
}

export type ParentView = {
  state: 'choose' | 'pending' | 'review' | 'confirmed' | 'balance_due' | 'done' | 'released' | 'cancelled';
  patient: string; therapist: string; label: string; starts_at: string | null; duration: number | null;
  price: number; deposit: number; paid: number; balance: number; deadline: string; method: PlanRow['method']; share: PlanRow['share']; card: boolean; manual: boolean;
};
function viewOf(s: NonNullable<Awaited<ReturnType<typeof loadPlan>>>, ctx: Awaited<ReturnType<typeof messageContext>>): ParentView {
  const { plan, request, paid, summary } = s;
  const state: ParentView['state'] = plan.status === 'released' ? 'released' : plan.status === 'void' ? 'cancelled'
    : plan.status === 'awaiting' ? (request.status !== 'scheduled' ? 'cancelled' : paid.review ? 'review' : paid.inflight ? 'pending' : 'choose')
      : request.completed_at ? (plan.method === 'card' && summary.balance > 0 ? (paid.review ? 'review' : paid.inflight ? 'pending' : 'balance_due') : 'done')
        : request.status === 'scheduled' ? 'confirmed' : 'cancelled';
  return { state, patient: request.patient_name.split(' ')[0], therapist: ctx.therapistFirst, label: ctx.label, starts_at: request.scheduled_at,
    duration: request.duration_minutes, price: summary.price, deposit: summary.deposit, paid: summary.paid, balance: summary.balance,
    deadline: summary.deadline, method: plan.method, share: plan.share, card: cardAvailable(), manual: summary.manual };
}

/** Authenticates the parent's link. Null for an unknown request or a wrong/old token. */
async function authorized(requestId: string, token: unknown) {
  const s = await loadPlan(requestId);
  return s && validPlanToken(requestId, s.plan.token_version, token) ? s : null;
}
export async function parentView(requestId: string, token: unknown): Promise<ParentView | null> {
  let s = await authorized(requestId, token);
  if (!s) return null;
  if (s.paid.inflight || (s.plan.status === 'awaiting' && Date.parse(s.summary.deadline) <= Date.now())) {
    await refreshAttempts(requestId);
    if (s.plan.status === 'awaiting' && Date.parse(s.summary.deadline) <= Date.now()) await release(requestId, 'payment_hold_expired').catch(() => null);
    s = (await loadPlan(requestId)) ?? s;
  }
  return viewOf(s, await messageContext(s.request));
}

export type ParentAction = { action: 'cash' } | { action: 'decline' } | { action: 'card'; share: 'full' | 'deposit' | 'balance' };
/** The parent's choice. Returns the fresh view, and for card the hosted checkout to submit. */
export async function parentAct(requestId: string, token: unknown, a: ParentAction, baseUrl: string) {
  const s = await authorized(requestId, token);
  if (!s) return null;
  const open = s.plan.status === 'awaiting' && s.request.status === 'scheduled' && Date.parse(s.summary.deadline) > Date.now();
  let checkout: Awaited<ReturnType<typeof linkCheckout>> = null, link: { id: string; generation: number } | null = null, error: string | null = null;
  if (a.action === 'cash') {
    if (!open || s.paid.review || s.paid.inflight || s.paid.paid > 0) error = 'closed';
    else {
      const state = await confirm(requestId, 'cash', null, null);
      // A card payment was verified at the same moment: the appointment is confirmed by card.
      if (state === 'paid') await reconcilePlan(requestId).catch(() => null);
      if (!['confirmed', 'already'].includes(state)) error = 'closed';
    }
  } else if (a.action === 'decline') {
    if (!open || s.paid.review || s.paid.inflight || s.paid.paid > 0) error = 'closed';
    else if (await release(requestId, 'payment_declined') !== 'released') error = 'closed';
  } else {
    const started = await startCard(requestId, a.share, baseUrl);
    if (started.state === 'checkout') { checkout = started.checkout; link = started.link; } else if (started.state !== 'settled') error = started.state;
  }
  const fresh = (await loadPlan(requestId)) ?? s;
  return { view: viewOf(fresh, await messageContext(fresh.request)), checkout, link, error };
}

/** Starts one hosted card checkout for the first payment (full / deposit) or the balance. */
async function startCard(requestId: string, want: 'full' | 'deposit' | 'balance', baseUrl: string) {
  if (!cardAvailable()) return { state: 'unavailable' as const };
  await refreshAttempts(requestId);
  const s = await loadPlan(requestId);
  if (!s) return { state: 'closed' as const };
  const { plan, request, paid } = s;
  if (paid.review) return { state: 'review' as const };
  if (paid.inflight) return { state: 'pending' as const };
  let amount: number;
  if (plan.status === 'awaiting') {
    if (want === 'balance' || request.status !== 'scheduled' || Date.parse(s.summary.deadline) <= Date.now()) return { state: 'closed' as const };
    amount = (want === 'deposit' ? plan.deposit_agorot : plan.price_agorot) - paid.paid;
  } else if (plan.status === 'confirmed') {
    // The first payment may have settled a moment ago (same click repeated).
    if (want !== 'balance') return { state: 'settled' as const };
    // The balance is paid only after the therapist finished the session (the page offers it only then),
    // and never once the institute recorded that it was received in cash.
    if (plan.method !== 'card' || !request.completed_at || plan.cash_received_at) return { state: 'closed' as const };
    amount = plan.price_agorot - paid.paid;
  } else return { state: 'closed' as const };
  if (amount < 100) return { state: 'closed' as const };
  // One checkout at a time: a second click within 15 seconds does not open another hosted form.
  const now = new Date();
  const claim = await db().from('treatment_payment_plans').update({ checkout_started_at: now.toISOString(), updated_at: now.toISOString() })
    .eq('request_id', requestId).eq('status', plan.status).eq('token_version', plan.token_version)
    .or(`checkout_started_at.is.null,checkout_started_at.lt.${new Date(now.getTime() - 15_000).toISOString()}`).select('request_id').maybeSingle();
  if (claim.error) throw new Error('unavailable');
  if (!claim.data) return { state: 'pending' as const };
  const created = await db().from('payment_links').insert({ category: 'therapy', name: request.contact_name, child_name: request.patient_name,
    phone: request.phone, language: ['ar', 'en'].includes(request.language) ? request.language : 'he', amount_agorot: amount,
    token_hash: hashLinkToken(newLinkToken()), idempotency_key: randomUUID(), expires_at: new Date(now.getTime() + ATTEMPT_MS).toISOString() }).select('*').single();
  if (created.error || !created.data) throw new Error('unavailable');
  const link = created.data as Link;
  // One atomic step: re-checks that the plan still expects this payment, closes earlier attempts without a result
  // (a late capture on one of them goes to staff review, never to a second charge that counts) and ties the new one.
  // If the plan changed meanwhile (cash chosen or recorded, cancelled, released), the new checkout is closed unused.
  const bound = await db().rpc('bind_treatment_plan_link', { p_id: requestId, p_link: link.id, p_kind: want, p_version: plan.token_version });
  if (bound.error) throw new Error('unavailable');
  if (bound.data !== 'bound') {
    // Refused because a first payment was verified in the meantime: confirm by card instead of a second checkout.
    const state = plan.status === 'awaiting' ? await reconcilePlan(requestId).catch(() => null) : null;
    return { state: state === 'confirmed' || state === 'already' ? 'settled' as const : 'closed' as const };
  }
  const checkout = await linkCheckout(link, baseUrl);
  if (!checkout) return { state: 'closed' as const };
  return { state: 'checkout' as const, checkout, link: { id: link.id, generation: link.generation } };
}

/** Staff confirm an awaiting appointment by hand (payment settled with the family directly). */
export async function staffConfirm(requestId: string, therapistId: string, staffId: string) {
  const s = await loadPlan(requestId);
  if (!s || s.request.therapist_id !== therapistId) return 'not_found';
  let state = await confirm(requestId, 'cash', null, staffId);
  // Verified card money exists: the appointment is confirmed by card, not as "agreed with the staff".
  if (state === 'paid') { const card = await reconcilePlan(requestId); state = card === 'confirmed' || card === 'already' ? 'already' : 'closed'; }
  if (state === 'confirmed') await db().from('audit_log').insert({ actor_id: staffId, actor_type: 'user', action: 'treatment_plan_staff_confirm',
    entity_type: 'treatment_request', entity_id: requestId, metadata: { price_agorot: s.plan.price_agorot } }).then(() => null, () => null);
  return state;
}

/** Admin overview of the payment plans: newest first, with the cases that need a decision. */
export async function adminPlans(limit = 150) {
  const plans = await db().from('treatment_payment_plans').select('*').order('updated_at', { ascending: false }).limit(limit);
  if (plans.error) throw new Error('unavailable');
  const ids = (plans.data ?? []).map(p => p.request_id as string);
  if (!ids.length) return [];
  const [rows, paid, rooms] = await Promise.all([
    db().from('treatment_requests').select('id,patient_name,contact_name,phone,therapist,therapist_id,status,scheduled_at,duration_minutes,room,completed_at').in('id', ids),
    paidState((plans.data ?? []) as PlanRow[]), db().from('institute_rooms').select('key,label_he'),
  ]);
  if (rows.error) throw new Error('unavailable');
  const rowOf = new Map((rows.data ?? []).map(r => [r.id as string, r]));
  const roomOf = new Map((rooms.data ?? []).map(r => [r.key as string, r.label_he as string]));
  return (plans.data ?? []).flatMap(raw => {
    const p = raw as PlanRow, r = rowOf.get(p.request_id);
    if (!r) return [];
    const money = paid[p.request_id] ?? NONE, summary = summarize(p, money.paid, r.scheduled_at as string | null, money.review);
    // Money that needs a person: a capture under review, a payment on an appointment that is no longer
    // active (refund decision), or a finished session whose balance is still open.
    // Also: card money of an earlier, cancelled cycle of the same request, and card money on top of cash.
    const extra = p.status === 'confirmed' && money.paid > 0 && (p.method === 'cash' || (!!p.cash_received_at && money.paid >= p.price_agorot));
    const attention = money.review ? 'review' as const : summary.paid > 0 && ['released', 'void'].includes(p.status) ? 'refund' as const
      : extra ? 'extra' as const : p.status === 'confirmed' && r.completed_at && summary.balance > 0 ? 'balance' as const
        : money.prior ? 'prior' as const : null;
    return [{ id: p.request_id, patient: r.patient_name as string, contact: r.contact_name as string, phone: r.phone as string, therapist: (r.therapist as string | null) ?? '',
      therapist_id: r.therapist_id as string | null, request_status: r.status as string, scheduled_at: r.scheduled_at as string | null, completed_at: r.completed_at as string | null,
      room: r.room ? roomOf.get(r.room as string) ?? null : null, updated_at: (raw as { updated_at: string }).updated_at, summary, attention }];
  });
}
/** Admin: the open amount of a finished session was received at the institute (cash). */
export async function adminCashReceived(requestId: string, staffId: string) {
  // Atomic: only a finished session with an open amount; open card checkouts for the balance are closed with it.
  const done = await db().rpc('mark_treatment_cash_received', { p_id: requestId });
  if (done.error) throw new Error('unavailable');
  if (done.data !== 'saved') return 'invalid_state';
  await db().from('audit_log').insert({ actor_id: staffId, actor_type: 'user', action: 'treatment_plan_cash_received',
    entity_type: 'treatment_request', entity_id: requestId, metadata: {} }).then(() => null, () => null);
  await noteCompletion(requestId).catch(() => null);
  return 'saved';
}

/** "The session is finished". Marks the calendar event and sends the balance request when a card deposit left one open. */
export async function completeSession(requestId: string, therapistId: string, cashReceived: boolean) {
  const r = await db().rpc('complete_treatment_session', { p_id: requestId, p_therapist: therapistId, p_cash: cashReceived });
  if (r.error) throw new Error('unavailable');
  if (r.data !== 'completed') return { status: r.data as string, balance: 'none', calendar: 'skipped' };
  const s = await loadPlan(requestId).catch(() => null);
  const calendar = await markEventCompleted(requestId, completionNote(s)).catch(() => 'failed');
  if (!s || s.plan.status !== 'confirmed' || s.plan.method !== 'card' || s.summary.balance <= 0 || !cardAvailable()) return { status: 'completed', balance: 'none', calendar };
  const ctx = await messageContext(s.request);
  const text = balanceMessage({ ...ctx, balance: s.summary.balance, link: planUrl(requestId, s.plan.token_version, 'he') });
  const sent = await notifyOnce(`therapy-pay-balance:${requestId}:${s.plan.token_version}`, s.request.phone, text, { sender: 'institute' }).catch(() => 'unknown');
  if (sent === 'accepted') await db().from('treatment_payment_plans').update({ balance_requested_at: new Date().toISOString() }).eq('request_id', requestId);
  return { status: 'completed', balance: sent, calendar };
}

export async function activeRooms() {
  const r = await db().from('institute_rooms').select('key,label_he').eq('active', true).order('sort');
  if (r.error) throw new Error('unavailable');
  return (r.data ?? []).map(x => ({ key: x.key as string, label: x.label_he as string }));
}
/** Busy times of every scheduled treatment in the next four weeks: time and room only, never a name. */
export async function occupancy(therapistId: string) {
  const now = Date.now();
  const r = await db().from('treatment_requests').select('therapist_id,scheduled_at,duration_minutes,room').eq('status', 'scheduled')
    .gte('scheduled_at', new Date(now - 86_400_000).toISOString()).lt('scheduled_at', new Date(now + 29 * 86_400_000).toISOString()).order('scheduled_at').limit(1000);
  if (r.error) throw new Error('unavailable');
  return (r.data ?? []).map(x => ({ start: x.scheduled_at as string, end: new Date(Date.parse(x.scheduled_at as string) + (x.duration_minutes as number) * 60_000).toISOString(),
    room: (x.room as string | null) ?? null, mine: x.therapist_id === therapistId }));
}

/** Room, completion and payment state of the therapist's requests (for her diary). */
export async function diaryExtras(ids: string[]) {
  const out: Record<string, { room: string | null; completed_at: string | null; followup_of: string | null; payment: PlanSummary | null; payment_message: string | null }> = {};
  if (!ids.length) return out;
  const [rows, plans] = await Promise.all([
    db().from('treatment_requests').select('id,room,completed_at,followup_of,scheduled_at').in('id', ids),
    db().from('treatment_payment_plans').select('*').in('request_id', ids),
  ]);
  if (rows.error || plans.error) throw new Error('unavailable');
  const paid = await paidState((plans.data ?? []) as PlanRow[]);
  const planOf = new Map((plans.data ?? []).map(p => [p.request_id as string, p as PlanRow]));
  // Delivery state of the payment message of plans that still wait for the parent.
  const keyOf = (p: PlanRow) => `therapy-pay-step:${p.request_id}:${p.token_version}`;
  const waiting = [...planOf.values()].filter(p => p.status === 'awaiting');
  const sent = waiting.length ? await db().from('clinic_notifications').select('id,state').in('id', waiting.map(keyOf)) : { data: [] };
  const stateOf = new Map((sent.data ?? []).map(n => [n.id as string, n.state as string]));
  for (const r of rows.data ?? []) {
    const p = planOf.get(r.id as string), money = paid[r.id as string];
    out[r.id as string] = { room: r.room as string | null, completed_at: r.completed_at as string | null, followup_of: r.followup_of as string | null,
      payment: p ? summarize(p, money?.paid ?? 0, r.scheduled_at as string | null, money?.review ?? false) : null,
      payment_message: p?.status === 'awaiting' ? stateOf.get(keyOf(p)) ?? 'none' : null };
  }
  return out;
}

/** A new request for the same patient and therapist, ready to be scheduled as a follow-up session.
 *  `service` = another listed service chosen by the therapist; otherwise the service of the source request. */
export async function createFollowup(sourceId: string, therapistId: string, service: { line: string; duration: number | null } | null) {
  const src = await db().from('treatment_requests').select('*').eq('id', sourceId).eq('therapist_id', therapistId).maybeSingle();
  if (src.error) throw new Error('unavailable');
  const s = src.data;
  if (!s || !(s.status === 'scheduled' || (s.status === 'closed' && s.completed_at))) return null;
  const first = String(s.availability ?? '').split('\n')[0];
  const line = service ? service.line : first.startsWith(SERVICE_PREFIX) ? first : '';
  const id = randomUUID(), availability = [line, 'פגישת המשך'].filter(Boolean).join('\n').slice(0, 300);
  const duration_minutes = (service?.duration ?? s.duration_minutes) as number | null;
  // Not the parent's network address: follow-ups never count against the public form's rate limits.
  const created = await db().from('treatment_requests').insert({ id, patient_name: s.patient_name, contact_name: s.contact_name, phone: s.phone,
    ip_hash: createHash('sha256').update(`followup:${id}`).digest('hex'), treatment: s.treatment, language: s.language, availability,
    status: 'contacted', therapist: s.therapist, therapist_id: therapistId, duration_minutes, reminder_consent: s.reminder_consent,
    national_id: s.national_id, room: s.room, followup_of: s.followup_of ?? s.id });
  if (created.error) throw new Error('unavailable');
  return { id, duration_minutes, availability };
}
/** Removes a follow-up request that could not be scheduled (still without a time). */
export async function discardFollowup(id: string, therapistId: string) {
  const gone = await db().from('treatment_requests').delete().eq('id', id).eq('therapist_id', therapistId).eq('status', 'contacted').not('followup_of', 'is', null);
  if (gone.error) await db().from('treatment_requests').update({ status: 'closed' }).eq('id', id).eq('therapist_id', therapistId).eq('status', 'contacted');
}
