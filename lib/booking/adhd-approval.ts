/**
 * Approving an ADHD prepayment request: one place for both the staff "approve" button and the automatic approval
 * after a verified card payment. A conditional update moves the row to 'approved' with a fresh booking token; only the
 * caller whose update matched sends the WhatsApp (through notifyOnce, a keyed outbox row) and writes the audit entry.
 */
import { getSupabaseAdmin } from '@/lib/supabase';
import { notifyOnce } from '@/lib/moxo/notification';
import { newBookingToken, tokenHash } from '@/lib/booking/payment-tokens';

export function approvedText(lang: string, visitType: string, link: string) {
  const assess = visitType === 'assessment';
  if (lang === 'ar') return `مرحبًا، تم تأكيد الدفع في معهد أطفال السحر. لاختيار موعد ${assess ? 'تشخيص الانتباه والتركيز' : 'زيارة المتابعة'} افتحوا الرابط الشخصي:\n${link}${assess ? '\nلا يمكن تحديد موعد التشخيص قبل إكمال استبيان الأهل واستبيان المعلم؛ سيُطلب منكم لصق رابط الاستبيان. إذا لم يكن لديكم ملف بعد، افتحوا ملفًا واملؤوا الاستبيانات هنا:\nhttps://app.magickidsinstitute.com/register' : ''}`;
  if (lang === 'en') return `Hello, your payment to Magic Kids Institute was confirmed. To choose a time for the ${assess ? 'ADHD assessment' : 'follow-up visit'}, open your personal link:\n${link}${assess ? '\nThe assessment cannot be booked until the parent and teacher questionnaires are completed; you will be asked to paste the questionnaire link. No file yet? Open one and fill in the questionnaires here:\nhttps://app.magickidsinstitute.com/register' : ''}`;
  return `שלום, התשלום למכון ילדי הקסם אושר. לבחירת מועד ל${assess ? 'אבחון קשב וריכוז' : 'ביקור המעקב'} פתחו את הקישור האישי:\n${link}${assess ? '\nלא ניתן לקבוע את האבחון לפני השלמת שאלון ההורה ושאלון המורה; בקישור תתבקשו להדביק את קישור השאלון. אם עדיין אין לכם תיק, פתחו תיק ומלאו את השאלונים כאן:\nhttps://app.magickidsinstitute.com/register' : ''}`;
}
export function rejectedText(lang: string, note?: string) {
  if (lang === 'ar') return `مرحبًا، لم نتمكن من تأكيد الدفع لمعهد أطفال السحر.${note ? ` ${note}` : ''} للاستفسار: واتساب 054-402-0043.`;
  if (lang === 'en') return `Hello, we could not confirm your payment to Magic Kids Institute.${note ? ` ${note}` : ''} Questions: WhatsApp 054-402-0043.`;
  return `שלום, לא הצלחנו לאמת את התשלום למכון ילדי הקסם.${note ? ` ${note}` : ''} לבירור: וואטסאפ 054-402-0043.`;
}

export type ApprovalRow = { id: string; language: string; visit_type: string; phone: string };
export type Approval =
  | { ok: true; link: string; whatsapp: string; tokenHash: string }
  | { ok: false; reason: 'state' | 'db' };

/** Moves the row from one of `from` to 'approved' with a new booking token (any previous link stops working) and sends it. */
export async function approveRequest(r: ApprovalRow, o: {
  from: string[]; actor: { id: string | null; type: 'user' | 'system' }; note?: string | null; action: string;
  match?: Record<string, string | null>; patch?: Record<string, unknown>; metadata?: Record<string, unknown>; now?: Date;
}): Promise<Approval> {
  const db = getSupabaseAdmin();
  const now = (o.now ?? new Date()).toISOString();
  const token = newBookingToken();
  const hash = tokenHash(token);
  let q = db.from('adhd_payment_requests').update({
    status: 'approved', booking_token_hash: hash, reviewed_at: now, reviewed_by: o.actor.id, review_note: o.note ?? null, updated_at: now, ...(o.patch ?? {}),
  }).eq('id', r.id).in('status', o.from);
  for (const [k, v] of Object.entries(o.match ?? {})) q = v === null ? q.is(k, null) : q.eq(k, v);
  const u = await q.select('id');
  if (u.error) return { ok: false, reason: 'db' };
  if (!u.data?.length) return { ok: false, reason: 'state' };
  const link = `https://app.magickidsinstitute.com/book/adhd?lang=${r.language}&visitType=${r.visit_type}#pay=${token}`;
  const whatsapp = await notifyOnce(`adhd-pay:${r.id}:approved:${hash.slice(0, 8)}`, r.phone, approvedText(r.language, r.visit_type, link), { sender: 'institute' });
  await db.from('audit_log').insert({ actor_id: o.actor.id, actor_type: o.actor.type, action: o.action, entity_type: 'adhd_payment_request', entity_id: r.id, metadata: { whatsapp, ...(o.metadata ?? {}) } }).then(() => null, () => null);
  return { ok: true, link, whatsapp, tokenHash: hash };
}
