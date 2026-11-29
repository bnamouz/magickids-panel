/**
 * Approving an ADHD prepayment request: one place for both the staff "approve" button and the automatic approval
 * after a verified card payment. A conditional update moves the row to 'approved' with a fresh booking token; only the
 * caller whose update matched sends the WhatsApp (through notifyOnce, a keyed outbox row) and writes the audit entry.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { getSupabaseAdmin } from '@/lib/supabase';
import { notifyOnce } from '@/lib/moxo/notification';
import { BOOKING_TOKEN_TTL_DAYS, BOOKING_TOKEN_TTL_MS, newBookingToken, tokenHash } from '@/lib/booking/payment-tokens';

export function approvedText(lang: string, visitType: string, link: string, days = BOOKING_TOKEN_TTL_DAYS) {
  const assess = visitType === 'assessment';
  // Arabic: يومًا for 11–99, أيام for 3–10.
  const valid = lang === 'ar' ? `\nالرابط صالح لمدة ${days} ${days >= 3 && days <= 10 ? 'أيام' : 'يومًا'}.` : lang === 'en' ? `\nThe link is valid for ${days} days.` : `\nהקישור בתוקף למשך ${days} ימים.`;
  if (lang === 'ar') return `مرحبًا، تم تأكيد الدفع في معهد أطفال السحر. لاختيار موعد ${assess ? 'تشخيص الانتباه والتركيز' : 'زيارة المتابعة'} افتحوا الرابط الشخصي:\n${link}${valid}${assess ? '\nلا يمكن تحديد موعد التشخيص قبل إكمال استبيان الأهل واستبيان المعلم؛ سيُطلب منكم لصق رابط الاستبيان. إذا لم يكن لديكم ملف بعد، افتحوا ملفًا واملؤوا الاستبيانات هنا:\nhttps://app.magickidsinstitute.com/register' : ''}`;
  if (lang === 'en') return `Hello, your payment to Magic Kids Institute was confirmed. To choose a time for the ${assess ? 'ADHD assessment' : 'follow-up visit'}, open your personal link:\n${link}${valid}${assess ? '\nThe assessment cannot be booked until the parent and teacher questionnaires are completed; you will be asked to paste the questionnaire link. No file yet? Open one and fill in the questionnaires here:\nhttps://app.magickidsinstitute.com/register' : ''}`;
  return `שלום, התשלום למכון ילדי הקסם אושר. לבחירת מועד ל${assess ? 'אבחון קשב וריכוז' : 'ביקור המעקב'} פתחו את הקישור האישי:\n${link}${valid}${assess ? '\nלא ניתן לקבוע את האבחון לפני השלמת שאלון ההורה ושאלון המורה; בקישור תתבקשו להדביק את קישור השאלון. אם עדיין אין לכם תיק, פתחו תיק ומלאו את השאלונים כאן:\nhttps://app.magickidsinstitute.com/register' : ''}`;
}
export function rejectedText(lang: string, note?: string) {
  if (lang === 'ar') return `مرحبًا، لم نتمكن من تأكيد الدفع لمعهد أطفال السحر.${note ? ` ${note}` : ''} للاستفسار: واتساب 054-402-0043.`;
  if (lang === 'en') return `Hello, we could not confirm your payment to Magic Kids Institute.${note ? ` ${note}` : ''} Questions: WhatsApp 054-402-0043.`;
  return `שלום, לא הצלחנו לאמת את התשלום למכון ילדי הקסם.${note ? ` ${note}` : ''} לבירור: וואטסאפ 054-402-0043.`;
}

/** Stable outbox id of the approval WhatsApp for one booking token (also the clinic_notifications id). */
export const approvalNotifyId = (id: string, hash: string) => `adhd-pay:${id}:approved:${hash.slice(0, 8)}`;
export const bookingLink = (lang: string, visitType: string, token: string) => `https://app.magickidsinstitute.com/book/adhd?lang=${lang}&visitType=${visitType}#pay=${token}`;

// The booking token is sealed at rest only while its WhatsApp is pending (AES-256-GCM, key derived from
// BOOKING_HASH_SECRET, bound to the request id), so a crashed send can be resumed with the same id and link.
const sealKey = (secret: string) => createHash('sha256').update(`adhd-card-notify:v1:${secret}`).digest();
export function sealToken(token: string, id: string, secret = process.env.BOOKING_HASH_SECRET) {
  if (!secret || secret.length < 32) throw new Error('not_configured');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', sealKey(secret), iv); c.setAAD(Buffer.from(id));
  const ct = Buffer.concat([c.update(token, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${ct.toString('base64url')}`;
}
export function openToken(sealed: string | null, id: string, secret = process.env.BOOKING_HASH_SECRET): string | null {
  try {
    if (!sealed || !secret || secret.length < 32) return null;
    const [v, iv, tag, ct] = sealed.split('.');
    if (v !== 'v1' || !iv || !tag || !ct) return null;
    const d = createDecipheriv('aes-256-gcm', sealKey(secret), Buffer.from(iv, 'base64url')); d.setAAD(Buffer.from(id)); d.setAuthTag(Buffer.from(tag, 'base64url'));
    const t = Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
    return /^[0-9a-f]{48}$/.test(t) ? t : null;
  } catch { return null; }
}

export type ApprovalRow = { id: string; language: string; visit_type: string; phone: string };
export type Approval =
  | { ok: true; link: string; whatsapp: string; tokenHash: string }
  | { ok: false; reason: 'state' | 'db' };

/** Moves the row from one of `from` to 'approved' with a new booking token (any previous link stops working) and sends it. */
export async function approveRequest(r: ApprovalRow, o: {
  from: string[]; actor: { id: string | null; type: 'user' | 'system' }; note?: string | null; action: string;
  match?: Record<string, string | null>; patch?: Record<string, unknown>; metadata?: Record<string, unknown>; now?: Date;
  /** Card rows: persist the outbox id and the sealed token in the same update as the approval (resumable send). */
  durable?: boolean;
}): Promise<Approval> {
  const db = getSupabaseAdmin();
  const now = (o.now ?? new Date()).toISOString();
  const token = newBookingToken();
  const hash = tokenHash(token);
  const notifyId = approvalNotifyId(r.id, hash);
  let durable: Record<string, unknown> = {};
  if (o.durable) {
    try { durable = { card_notify_id: notifyId, card_notify_token: sealToken(token, r.id), card_notify_state: 'pending', card_notify_claimed_at: now }; }
    catch { return { ok: false, reason: 'db' }; }
  }
  let q = db.from('adhd_payment_requests').update({
    status: 'approved', booking_token_hash: hash, booking_token_expires_at: new Date(Date.parse(now) + BOOKING_TOKEN_TTL_MS).toISOString(), reviewed_at: now, reviewed_by: o.actor.id, review_note: o.note ?? null, updated_at: now, ...(o.patch ?? {}), ...durable,
  }).eq('id', r.id).in('status', o.from);
  for (const [k, v] of Object.entries(o.match ?? {})) q = v === null ? q.is(k, null) : q.eq(k, v);
  const u = await q.select('id');
  if (u.error) return { ok: false, reason: 'db' };
  if (!u.data?.length) return { ok: false, reason: 'state' };
  const link = bookingLink(r.language, r.visit_type, token);
  const whatsapp = await notifyOnce(notifyId, r.phone, approvedText(r.language, r.visit_type, link), { sender: 'institute' });
  await db.from('audit_log').insert({ actor_id: o.actor.id, actor_type: o.actor.type, action: o.action, entity_type: 'adhd_payment_request', entity_id: r.id, metadata: { whatsapp, ...(o.metadata ?? {}) } }).then(() => null, () => null);
  return { ok: true, link, whatsapp, tokenHash: hash };
}

/** Outbox state of one notification id (clinic_notifications), or null when no row exists. */
export async function outboxState(id: string): Promise<string | null | 'db'> {
  const r = await getSupabaseAdmin().from('clinic_notifications').select('state').eq('id', id).maybeSingle();
  if (r.error) return 'db';
  return (r.data as { state?: string } | null)?.state ?? null;
}

/**
 * Resumes a pending approval WhatsApp after a crash, with the same outbox id and the same link (never a new token).
 * accepted → accepted; sending/unknown (provider may have delivered) → 'unknown', never re-sent; failed → 'failed';
 * nothing sent yet → sent now through notifyOnce (which claims the outbox row atomically). Returns the new state.
 */
export async function resumeApprovalNotice(r: ApprovalRow & { card_notify_id: string | null; card_notify_token: string | null }): Promise<string> {
  if (!r.card_notify_id) return 'unknown';
  const s = await outboxState(r.card_notify_id);
  if (s === 'db') return 'pending';
  if (s === 'accepted') return 'accepted';
  if (s === 'sending' || s === 'unknown') return 'unknown';
  if (s === 'failed') return 'failed';
  const token = openToken(r.card_notify_token, r.id);
  if (!token) return 'failed'; // never sent and nothing to resume with: staff send a new link
  return notifyOnce(r.card_notify_id, r.phone, approvedText(r.language, r.visit_type, bookingLink(r.language, r.visit_type, token)), { sender: 'institute' });
}
