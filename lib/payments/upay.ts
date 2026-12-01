/**
 * UPAY (Israeli clearing provider) – server only. Never import from a client component.
 *
 * Flow: we create a row in upay_payments with a unique reference, the browser POSTs a hosted form to UPAY with the
 * reference inside `paymentdetails`, and UPAY sends the payer back to `returnurl` and may call `ipnurl`.
 * Neither callback is proof: a payment counts only after an authenticated server-side lookup (verifyByReference)
 * returns exactly one successful transaction with our reference and the expected amount (decidePayment).
 *
 * Everything reports "not configured" unless UPAY_ENABLED=1 and UPAY_MERCHANT_EMAIL and UPAY_API_KEY are set,
 * so this module can be merged before the key exists. The key is never logged, returned or stored.
 */
import { randomBytes } from 'node:crypto';

export const UPAY_REDIRECT_URL = 'https://app.upay.co.il/API6/clientsecure/redirectpage.php';
export const UPAY_JSON_URL = 'https://app.upay.co.il/API6/clientsecure/json.php';
export const UPAY_LOOKUP_TIMEOUT_MS = 8000;

export type UpayConfig = { merchantEmail: string; apiUsername: string; apiKey: string };
type Env = Record<string, string | undefined>;

/** null when UPAY is switched off or not fully configured. */
export function upayConfig(env: Env = process.env): UpayConfig | null {
  if ((env.UPAY_ENABLED ?? '').trim() !== '1') return null;
  const merchantEmail = (env.UPAY_MERCHANT_EMAIL ?? '').trim();
  const apiKey = (env.UPAY_API_KEY ?? '').trim();
  const apiUsername = (env.UPAY_API_USERNAME ?? '').trim() || merchantEmail;
  if (!merchantEmail || !apiKey || !apiUsername) return null;
  return { merchantEmail, apiUsername, apiKey };
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** "MK-" + 10 base32 characters (50 random bits). */
export function newPaymentReference(rand: (n: number) => Buffer = randomBytes) {
  // 256 is a multiple of 32, so `byte & 31` is uniform.
  return `MK-${Array.from(rand(10), (b) => B32[b & 31]).join('')}`;
}
export const REFERENCE_RE = /^MK-[A-Z2-7]{10}$/;
export const isPaymentReference = (v: unknown): v is string => typeof v === 'string' && REFERENCE_RE.test(v);

/** UPAY wants whole units when possible ("1"), otherwise two decimals. */
export function formatAmount(amount: number) {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('invalid_amount');
  return Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
}

export type HostedOrder = {
  reference: string; amount: number; description: string; returnUrl: string; ipnUrl: string;
  lang?: 'HE' | 'EN'; currency?: 'NIS'; documents?: { invoiceAndReceipt?: boolean; invoice?: boolean; receipt?: boolean };
};

/** Hidden fields for the browser form POST to UPAY_REDIRECT_URL. Contains no secret. */
export function buildHostedFormFields(order: HostedOrder, cfg: Pick<UpayConfig, 'merchantEmail'>): Record<string, string> {
  if (!isPaymentReference(order.reference)) throw new Error('invalid_reference');
  const description = order.description.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120);
  const d = order.documents ?? {};
  return {
    email: cfg.merchantEmail,
    amount: formatAmount(order.amount),
    returnurl: order.returnUrl,
    ipnurl: order.ipnUrl,
    // The reference goes first so it always survives any truncation on UPAY's side; lookups match on it.
    paymentdetails: description ? `${order.reference} ${description}` : order.reference,
    maxpayments: '1',
    livesystem: '1',
    commissionreduction: '',
    createinvoiceandreceipt: d.invoiceAndReceipt ? '1' : '0',
    createinvoice: d.invoice ? '1' : '0',
    createreceipt: d.receipt ? '1' : '0',
    refername: 'UPAY',
    lang: order.lang ?? 'HE',
    currency: order.currency ?? 'NIS',
  };
}

/** Our callback URLs: ?ref=<reference> lets the callbacks find the row without trusting UPAY's own parameters. */
export function callbackUrls(baseUrl: string, reference: string) {
  const base = baseUrl.replace(/\/+$/, '');
  const ref = encodeURIComponent(reference);
  return { returnUrl: `${base}/api/payments/upay/return?ref=${ref}`, ipnUrl: `${base}/api/payments/upay/ipn?ref=${ref}` };
}

export const SECRET_KEY_RE = /(^|[_.])(key|apikey|password|passwordmd5|session|sessionid|token|cvv|cvc|cvv2|expiry|expdate|expirationdate|cardexp|cardnumber|creditcardnumber|pan|track2)$/i;
/** Deep copy without secrets or card data: secret-like keys are dropped, any 12–19 digit run keeps only its last 4 digits. */
export function sanitizeUpay(value: unknown, depth = 0): unknown {
  if (depth > 8) return null;
  if (typeof value === 'string') return value.replace(/\d(?:[ -]?\d){11,18}/g, (m) => `****${m.replace(/\D/g, '').slice(-4)}`).slice(0, 2000);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitizeUpay(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 100)) {
      if (SECRET_KEY_RE.test(k)) continue;
      out[k.slice(0, 80)] = sanitizeUpay(v, depth + 1);
    }
    return out;
  }
  return null;
}

export type UpayTransaction = { cashierid: string; transferstatus: string | null; amount: number | null; currency: string | null; productdescription: string };
export type LookupResult =
  | { ok: true; transactions: UpayTransaction[]; raw: unknown }
  | { ok: false; error: 'not_configured' | 'timeout' | 'network' | 'http_error' | 'bad_response' | 'login_failed' | 'lookup_failed' };

const okCode = (code: unknown) => code !== undefined && code !== null && String(code).trim() !== '' && /^\d+$/.test(String(code).trim()) && Number(String(code).trim()) % 100 === 0;
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null);

/** Strict parse of one UPAY transaction; null when a required field is missing or malformed. */
export function parseTransaction(t: unknown): UpayTransaction | null {
  if (!t || typeof t !== 'object') return null;
  const o = t as Record<string, unknown>;
  const cashierid = str(o.cashierid)?.trim();
  if (!cashierid || !/^\d{1,20}$/.test(cashierid)) return null;
  const amountText = str(o.amount)?.trim().replace(/,/g, '');
  const amount = amountText && /^\d+(\.\d+)?$/.test(amountText) ? Number(amountText) : null;
  const status = str(o.transferstatus)?.trim().toUpperCase() || null;
  const currency = str(o.currency)?.trim().toUpperCase() || null;
  return { cashierid, transferstatus: status, amount, currency, productdescription: str(o.productdescription) ?? '' };
}

/** Parses the batch answer: results[0] = LOGIN, results[1] = GETTRANSACTIONS. */
export function parseLookupResponse(body: unknown): LookupResult {
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results) || results.length < 2) return { ok: false, error: 'bad_response' };
  const [login, lookup] = results as { header?: { errorcode?: unknown }; result?: { sendertransactions?: unknown } }[];
  if (!okCode(login?.header?.errorcode)) return { ok: false, error: 'login_failed' };
  if (!okCode(lookup?.header?.errorcode)) return { ok: false, error: 'lookup_failed' };
  const list = lookup?.result?.sendertransactions;
  // A success code with no list simply means no match yet.
  if (list === undefined || list === null || list === '') return { ok: true, transactions: [], raw: sanitizeUpay(lookup) };
  if (!Array.isArray(list)) return { ok: false, error: 'bad_response' };
  const parsed = list.map(parseTransaction);
  if (parsed.some((t) => t === null)) return { ok: false, error: 'bad_response' };
  return { ok: true, transactions: parsed as UpayTransaction[], raw: sanitizeUpay(lookup) };
}

export function lookupBody(cfg: Pick<UpayConfig, 'apiUsername' | 'apiKey'>, parameters: Record<string, unknown>) {
  const header = { refername: 'UPAY', livesystem: 1, language: 'HE' };
  const msgs = [
    { header, request: { mainaction: 'CONNECTION', minoraction: 'LOGIN', encoding: 'json', parameters: { email: cfg.apiUsername, key: cfg.apiKey } } },
    { header, request: { mainaction: 'TRANSACTIONSINFO', minoraction: 'GETTRANSACTIONS', encoding: 'json', parameters } },
  ];
  return new URLSearchParams({ msgs: JSON.stringify(msgs) }).toString();
}

/** LOGIN + GETTRANSACTIONS in one batch, filtered by our reference inside paymentdetails. */
export async function verifyByReference(reference: string, opts: { fetchImpl?: typeof fetch; env?: Env; timeoutMs?: number } = {}): Promise<LookupResult> {
  const cfg = upayConfig(opts.env);
  if (!cfg) return { ok: false, error: 'not_configured' };
  if (!isPaymentReference(reference)) return { ok: false, error: 'lookup_failed' };
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(UPAY_JSON_URL, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: lookupBody(cfg, { paymentdetails: reference }), signal: AbortSignal.timeout(opts.timeoutMs ?? UPAY_LOOKUP_TIMEOUT_MS), cache: 'no-store',
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timeout' : 'network' };
  }
  if (!res.ok) return { ok: false, error: 'http_error' };
  let body: unknown;
  try { body = JSON.parse((await res.text()).slice(0, 1_000_000)); } catch { return { ok: false, error: 'bad_response' }; }
  return parseLookupResponse(body);
}

export const PAID_STATUSES = ['S'] as const;
/** Statuses UPAY uses for refused / cancelled / failed transfers. */
export const FAILED_STATUSES = ['R', 'C', 'N', 'F', 'U'] as const;
const ACCEPTED_CURRENCIES = new Set(['NIS', 'ILS', '1']);
/** UPAY returns currency = null for shekel charges (seen on both live 1 NIS tests). That shows UPAY omits the field, not
 *  that every null is NIS, so a missing currency is accepted only for the admin test, and for ADHD card payments only when
 *  the owner sets UPAY_ACCEPT_NULL_CURRENCY=1 (a recorded risk decision: the merchant account is shekel-only). Without
 *  it a null-currency payment goes to manual review (mismatch / currency_unknown), never auto-approved. */
export const NULL_CURRENCY_ACCEPTED_FOR: readonly string[] = ['test'];
export const NULL_CURRENCY_OPT_IN_PURPOSES: readonly string[] = ['adhd_payment'];
export const NULL_CURRENCY_STAGE3_PURPOSES: readonly string[] = ['payment_link', 'prescription_renewal'];
export function nullCurrencyAccepted(purpose: string | undefined, env: Env = process.env) {
  if (NULL_CURRENCY_ACCEPTED_FOR.includes(purpose ?? '')) return true;
  if (NULL_CURRENCY_STAGE3_PURPOSES.includes(purpose ?? '')) return env.UPAY_STAGE3_ACCEPT_NULL_CURRENCY === '1';
  // MKS store: its own default-off owner decision, same meaning as the Stage 3 gate.
  if (purpose === 'store_order') return env.UPAY_STORE_ACCEPT_NULL_CURRENCY === '1';
  return env.UPAY_ACCEPT_NULL_CURRENCY === '1' && NULL_CURRENCY_OPT_IN_PURPOSES.includes(purpose ?? '');
}
/** Whole agorot, or null when the value is not a finite positive amount with at most 2 decimals. */
export function toAgorot(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const text = typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : String(v).trim();
  const m = /^(\d{1,9})(?:\.(\d{1,2})0*)?$/.exec(text);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return cents > 0 ? cents : null;
}
/** Our reference as a whole word in UPAY's productdescription ("<ref> <description>"). */
export const hasReference = (description: string, reference: string) =>
  isPaymentReference(reference) && new RegExp(`(^|\\s)${reference}(\\s|$)`).test(description);

export type Decision =
  | { status: 'paid'; transaction: UpayTransaction }
  | { status: 'pending'; reason: 'no_transaction' | 'not_final' }
  | { status: 'failed'; reason: 'declined'; transferstatus: string | null }
  | { status: 'mismatch'; reason: 'multiple_paid' | 'amount' | 'currency' | 'currency_unknown'; transaction?: UpayTransaction };

/** Pure decision: paid only with exactly one successful transaction carrying our reference, the expected amount and a shekel currency (or none). */
export function decidePayment(row: { reference: string; expected_amount: number | string; purpose?: string }, transactions: UpayTransaction[], opts: { acceptNullCurrency?: boolean } = {}): Decision {
  const expected = toAgorot(row.expected_amount);
  const mine = transactions.filter((t) => hasReference(t.productdescription, row.reference));
  if (!mine.length) return { status: 'pending', reason: 'no_transaction' };
  const paid = mine.filter((t) => (PAID_STATUSES as readonly string[]).includes(t.transferstatus ?? ''));
  if (paid.length > 1) return { status: 'mismatch', reason: 'multiple_paid' };
  if (paid.length === 1) {
    const t = paid[0];
    if (expected === null || toAgorot(t.amount) !== expected) return { status: 'mismatch', reason: 'amount', transaction: t };
    const nullOk = opts.acceptNullCurrency ?? nullCurrencyAccepted(row.purpose);
    if (t.currency === null && !nullOk) return { status: 'mismatch', reason: 'currency_unknown', transaction: t };
    if (t.currency !== null && !ACCEPTED_CURRENCIES.has(t.currency)) return { status: 'mismatch', reason: 'currency', transaction: t };
    return { status: 'paid', transaction: t };
  }
  if (mine.every((t) => (FAILED_STATUSES as readonly string[]).includes(t.transferstatus ?? ''))) return { status: 'failed', reason: 'declined', transferstatus: mine[mine.length - 1].transferstatus };
  return { status: 'pending', reason: 'not_final' };
}
