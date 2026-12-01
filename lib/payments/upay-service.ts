/**
 * UPAY payments – database side (service role only). Callbacks are triggers: they record what arrived and ask
 * verifyPayment to check with UPAY; only verifyPayment can mark a row paid, exactly once, with an atomic conditional update.
 */
import { getSupabaseAdmin } from '@/lib/supabase';
import {
  UPAY_REDIRECT_URL, buildHostedFormFields, callbackUrls, decidePayment, isPaymentReference, newPaymentReference,
  hasReference, upayConfig, verifyByReference, type UpayTransaction,
} from '@/lib/payments/upay';

const TABLE = 'upay_payments';
export const VERIFY_MIN_INTERVAL_MS = 10_000;
export const VERIFY_MAX_ATTEMPTS = 30;
/** Callback-triggered lookups back off as attempts grow (10 s ×10, 60 s ×10, then 5 min), so anonymous hits on a known
 *  reference need about an hour to reach the cap. An admin re-check ignores the cap (still 10 s apart). */
export function verifyInterval(attempts: number, force = false) {
  if (force || attempts < 10) return VERIFY_MIN_INTERVAL_MS;
  return attempts < 20 ? 60_000 : 300_000;
}
/** Rows in these states may still be (re)checked with UPAY. 'paid' is final; 'mismatch' waits for a person. */
const OPEN = ['created', 'failed'];

export type UpayPurpose = 'test' | 'adhd_payment' | 'prescription_renewal' | 'payment_link' | 'store_order';
export type UpayStatus = 'created' | 'paid' | 'failed' | 'mismatch';
export type CallbackRecord = { received_at: string; count: number; method: string; content_type: string | null; param_names: string[]; values: Record<string, string> };
export type UpayPaymentRow = {
  id: string; reference: string; purpose: UpayPurpose; target_id: string | null; expected_amount: number | string; currency: string;
  status: UpayStatus; upay_cashierid: string | null; upay_transfer_status: string | null;
  raw_return: CallbackRecord | null; raw_ipn: CallbackRecord | null; raw_lookup: Record<string, unknown> | null;
  verify_attempts: number; last_verify_at: string | null; verified_at: string | null; paid_at: string | null;
  created_by: string | null; created_at: string; updated_at: string;
};

const db = () => getSupabaseAdmin();

/** Hosted-form fields for an existing reference (also used to hand back the same checkout on a repeated submit). */
export function hostedForm(i: { reference: string; amount: number; description: string; baseUrl: string; lang?: 'HE' | 'EN' }) {
  const cfg = upayConfig();
  if (!cfg) throw new Error('not_configured');
  if (!/^https:\/\//.test(i.baseUrl) && !/^http:\/\/localhost(:\d+)?$/.test(i.baseUrl)) throw new Error('invalid_base_url');
  return { action: UPAY_REDIRECT_URL, fields: buildHostedFormFields({ reference: i.reference, amount: i.amount, description: i.description, lang: i.lang, ...callbackUrls(i.baseUrl, i.reference) }, cfg) };
}

/** Creates the row and the hosted-form fields. Throws 'not_configured' while UPAY is off. */
export async function createPayment(i: { purpose: UpayPurpose; amount: number; description: string; targetId?: string | null; createdBy: string | null; baseUrl: string; lang?: 'HE' | 'EN' }) {
  if (!upayConfig()) throw new Error('not_configured');
  if (!/^https:\/\//.test(i.baseUrl) && !/^http:\/\/localhost(:\d+)?$/.test(i.baseUrl)) throw new Error('invalid_base_url');
  const reference = newPaymentReference();
  const { data, error } = await db().from(TABLE).insert({
    reference, purpose: i.purpose, target_id: i.targetId ?? null, expected_amount: i.amount, currency: 'NIS', status: 'created', created_by: i.createdBy,
  }).select('*').single();
  if (error || !data) throw new Error('db_insert_failed');
  const { action, fields } = hostedForm({ reference, amount: i.amount, description: i.description, baseUrl: i.baseUrl, lang: i.lang });
  return { row: data as UpayPaymentRow, action, fields };
}

const REF_IN_TEXT = /MK-[A-Z2-7]{10}/;
/** Finds our row from callback parameters: our own ?ref first, then a reference inside any echoed value, then a known UPAY transaction id. */
export async function findRowForCallback(params: Record<string, string>): Promise<UpayPaymentRow | null> {
  let reference: string | null = isPaymentReference(params.ref) ? params.ref : null;
  if (!reference) for (const v of Object.values(params)) { const m = typeof v === 'string' ? v.match(REF_IN_TEXT) : null; if (m) { reference = m[0]; break; } }
  if (reference) {
    const { data } = await db().from(TABLE).select('*').eq('reference', reference).maybeSingle();
    return (data as UpayPaymentRow | null) ?? null;
  }
  // UPAY's id only finds a row that was already verified; we never query UPAY with an id taken from an unauthenticated request.
  const tx = params.transactionid ?? params.cashierid;
  if (tx && /^\d{1,20}$/.test(tx)) {
    const { data } = await db().from(TABLE).select('*').eq('upay_cashierid', tx).maybeSingle();
    return (data as UpayPaymentRow | null) ?? null;
  }
  return null;
}

const MAX_PARAM_NAMES = 60;
/** The only callback fields whose values are stored (scalars, masked, capped). Everything else: name only. */
export const CALLBACK_VALUE_ALLOWLIST = ['ref', 'transactionid', 'cashierid', 'depositcashierid', 'amount', 'currency', 'errorcode', 'errormessage',
  'status', 'transferstatus', 'numberpayments', 'fourdigits', 'last4'] as const;
const maskText = (v: unknown, cap = 200) => String(v).replace(/\d(?:[ -]?\d){11,18}/g, (m) => `****${m.replace(/\D/g, '').slice(-4)}`).slice(0, cap);
const safeName = (k: string) => k.replace(/[^\w.\-\[\]]/g, '?').slice(0, 80);

/** What a callback carried, strictly: parameter names, plus values for allowlisted fields only. Never decides anything. */
export function callbackRecord(prevCount: number, meta: { method: string; contentType: string | null; params: Record<string, string> }, now: Date): CallbackRecord {
  const names = Object.keys(meta.params).slice(0, MAX_PARAM_NAMES);
  const values: Record<string, string> = {};
  for (const k of names) {
    const v = meta.params[k];
    if ((CALLBACK_VALUE_ALLOWLIST as readonly string[]).includes(k.toLowerCase()) && typeof v === 'string' && v !== '') values[k.toLowerCase()] = maskText(v);
  }
  return {
    received_at: now.toISOString(), count: prevCount + 1, method: meta.method.slice(0, 10).replace(/[^A-Z]/gi, ''),
    content_type: meta.contentType ? maskText(meta.contentType, 100) : null, param_names: names.map(safeName), values,
  };
}

export async function recordCallback(row: UpayPaymentRow, source: 'return' | 'ipn', meta: { method: string; contentType: string | null; params: Record<string, string> }, now = new Date()) {
  const col = source === 'return' ? 'raw_return' : 'raw_ipn';
  const rec = callbackRecord(row[col]?.count ?? 0, meta, now);
  await db().from(TABLE).update({ [col]: rec, updated_at: now.toISOString() }).eq('id', row.id);
  return { ...row, [col]: rec } as UpayPaymentRow;
}

export type VerifyOutcome = 'paid' | 'already_final' | 'pending' | 'failed' | 'mismatch' | 'throttled' | 'attempts_exhausted' | 'lookup_error' | 'not_configured';
/** raw_lookup keeps an explicit field list per transaction, nothing else from UPAY's answer. */
const txSummary = (t: UpayTransaction) => ({ cashierid: t.cashierid, transferstatus: t.transferstatus ? maskText(t.transferstatus, 10) : null, amount: t.amount,
  currency: t.currency ? maskText(t.currency, 10) : null, productdescription: maskText(t.productdescription) });

/** Checks the row with UPAY, throttled per row (min interval + attempt cap, claimed atomically), and marks it paid at most once. */
export async function verifyPayment(row: UpayPaymentRow, opts: { now?: Date; fetchImpl?: typeof fetch; force?: boolean } = {}): Promise<{ outcome: VerifyOutcome; row: UpayPaymentRow }> {
  const now = opts.now ?? new Date();
  const at = now.toISOString();
  if (!OPEN.includes(row.status)) return { outcome: 'already_final', row };
  if (!upayConfig()) return { outcome: 'not_configured', row };
  if (!opts.force && row.verify_attempts >= VERIFY_MAX_ATTEMPTS) return { outcome: 'attempts_exhausted', row };
  if (row.last_verify_at && now.getTime() - new Date(row.last_verify_at).getTime() < verifyInterval(row.verify_attempts, opts.force)) return { outcome: 'throttled', row };
  // Optimistic claim on the attempt counter: of two concurrent callbacks only one gets to call UPAY.
  const claim = await db().from(TABLE).update({ verify_attempts: row.verify_attempts + 1, last_verify_at: at, updated_at: at })
    .eq('id', row.id).eq('verify_attempts', row.verify_attempts).in('status', OPEN).select('id');
  if (claim.error || !claim.data?.length) return { outcome: 'throttled', row };
  const claimed = { ...row, verify_attempts: row.verify_attempts + 1, last_verify_at: at };

  const r = await verifyByReference(row.reference, { fetchImpl: opts.fetchImpl });
  if (!r.ok) {
    const raw_lookup = { at, error: r.error };
    await db().from(TABLE).update({ raw_lookup, updated_at: at }).eq('id', row.id).in('status', OPEN);
    return { outcome: r.error === 'not_configured' ? 'not_configured' : 'lookup_error', row: { ...claimed, raw_lookup } };
  }
  const d = decidePayment(row, r.transactions);
  const observed = 'transaction' in d && d.transaction ? d.transaction : r.transactions.find((t) => hasReference(t.productdescription, row.reference)) ?? null;
  const lookup = { at, decision: { status: d.status, reason: 'reason' in d ? d.reason : null }, observed_currency: observed ? (observed.currency ? maskText(observed.currency, 10) : null) : undefined, transactions: r.transactions.slice(0, 20).map(txSummary) };

  if (d.status === 'paid') {
    const patch = { status: 'paid', upay_cashierid: d.transaction.cashierid, upay_transfer_status: d.transaction.transferstatus, raw_lookup: lookup, verified_at: at, paid_at: at, updated_at: at };
    const upd = await db().from(TABLE).update(patch).eq('id', row.id).in('status', OPEN).select('*');
    if (upd.error) {
      // The unique index on upay_cashierid refuses a transaction already credited to another row (replay).
      const reused = (upd.error as { code?: string }).code === '23505';
      const raw_lookup = { ...lookup, decision: { status: 'mismatch', reason: reused ? 'cashier_reused' : 'db_error' } };
      if (reused) await db().from(TABLE).update({ status: 'mismatch', upay_transfer_status: d.transaction.transferstatus, raw_lookup, updated_at: at }).eq('id', row.id).in('status', OPEN);
      return { outcome: reused ? 'mismatch' : 'lookup_error', row: { ...claimed, status: reused ? 'mismatch' : claimed.status, raw_lookup } };
    }
    if (!upd.data?.length) {
      const { data } = await db().from(TABLE).select('*').eq('id', row.id).maybeSingle();
      return { outcome: 'already_final', row: (data as UpayPaymentRow) ?? claimed };
    }
    return { outcome: 'paid', row: upd.data[0] as UpayPaymentRow };
  }
  const transfer = d.status === 'failed' ? d.transferstatus : d.status === 'mismatch' ? d.transaction?.transferstatus ?? null : row.upay_transfer_status;
  const status: UpayStatus = d.status === 'pending' ? row.status : d.status;
  await db().from(TABLE).update({ status, upay_transfer_status: transfer, raw_lookup: lookup, updated_at: at }).eq('id', row.id).in('status', OPEN);
  return { outcome: d.status, row: { ...claimed, status, upay_transfer_status: transfer, raw_lookup: lookup } };
}

/** Shared handler for return and IPN: find the row, record the callback, verify. Never throws. */
export async function handleCallback(source: 'return' | 'ipn', meta: { method: string; contentType: string | null; params: Record<string, string> }, opts: { now?: Date; fetchImpl?: typeof fetch } = {}) {
  try {
    const found = await findRowForCallback(meta.params);
    if (!found) return { row: null, outcome: 'unknown_reference' as const };
    const row = await recordCallback(found, source, meta, opts.now);
    const v = await verifyPayment(row, opts);
    return { row: v.row, outcome: v.outcome };
  } catch {
    return { row: null, outcome: 'error' as const };
  }
}

/** Admin view of one row: no secrets, callback parameter names only. */
export function adminSummary(row: UpayPaymentRow) {
  const lookup = (row.raw_lookup ?? {}) as { decision?: { status?: string; reason?: string | null }; error?: string; at?: string; observed_currency?: string | null };
  return {
    reference: row.reference, purpose: row.purpose, status: row.status, expected_amount: Number(row.expected_amount), currency: row.currency,
    upay_cashierid: row.upay_cashierid, upay_transfer_status: row.upay_transfer_status,
    return_received: Boolean(row.raw_return), return_count: row.raw_return?.count ?? 0, return_param_names: row.raw_return?.param_names ?? [],
    ipn_received: Boolean(row.raw_ipn), ipn_count: row.raw_ipn?.count ?? 0, ipn_method: row.raw_ipn?.method ?? null, ipn_param_names: row.raw_ipn?.param_names ?? [],
    verify_attempts: row.verify_attempts, last_verify_at: row.last_verify_at, last_decision: lookup.decision ?? null, observed_currency: lookup.observed_currency === undefined ? 'not_seen' : lookup.observed_currency ?? 'null', last_lookup_error: lookup.error ?? null,
    paid_at: row.paid_at, created_at: row.created_at,
  };
}

/** Callback parameters from the query string and a small form-encoded or JSON body: top-level names only, values
 *  only for scalars (numbers become strings). Nested objects/arrays keep their name with an empty value and are
 *  never stringified; an unparseable body is ignored. Query wins, so ?ref cannot be overridden. Size-capped. */
export function collectParams(search: URLSearchParams, bodyText = '', contentType: string | null = null) {
  const out: Record<string, string> = {};
  const put = (k: string, v: unknown) => {
    if (Object.keys(out).length >= MAX_PARAM_NAMES || !k || k.length > 80 || k in out) return;
    out[k] = typeof v === 'string' ? v.slice(0, 1000) : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
  };
  search.forEach((v, k) => put(k, v));
  const body = bodyText.slice(0, 16_000).trim();
  if (body) {
    if ((contentType ?? '').includes('json') || body.startsWith('{') || body.startsWith('[')) {
      try { const j = JSON.parse(body); if (j && typeof j === 'object' && !Array.isArray(j)) for (const [k, v] of Object.entries(j)) put(k, v); } catch { /* ignored */ }
    } else {
      try { new URLSearchParams(body).forEach((v, k) => put(k, v)); } catch { /* ignored */ }
    }
  }
  return out;
}
