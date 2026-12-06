import { getCurrentStaff } from '@/lib/admin/auth';
import { intakeProgress } from '@/lib/intake/progress';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { getCalendarClient, getCalendarId } from '@/lib/google-calendar';
import { getPediatricsCalendarId } from '@/lib/pediatrics-calendar';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fundLines } from './fund-lines';
import { MOXO_STAGES, type MoxoStages } from './payments';
import { eventTitle } from '@/lib/calendar-title';
import { BOOKING_TOKEN_TTL_MS, isBookingToken, tokenExpired, tokenHash } from './payment-tokens';
import { candidateSlots, leadMinutesFor, durationFor, freeSlots, overlaps, parseFreeBusy, TIME_ZONE, type Clinic, type VisitType } from './schedule';
import { loadOverrides } from './overrides';
import { addressFor, INSTITUTE_MAP_URL } from '@/lib/addresses';

export class BookingError extends Error {
  constructor(public code: string, public status = 503) { super(code); }
}
const name = z.string().trim().min(2).max(100).refine(value => !/[\r\n\x00-\x1f]/.test(value));
export const intakeTokenSchema = z.union([z.string().uuid(), z.string().regex(/^[0-9a-f]{48}$/i)]);
export const bookingSchema = z.object({
  visitType: z.enum(['assessment', 'followup', 'flu']).optional(),
  requestId: z.string().uuid(),
  start: z.string().datetime(),
  childName: name,
  childId: z.string().trim().regex(/^[0-9]{9}$/).refine(value => value !== '000000000'),
  parentName: name,
  phone: z.string().trim().regex(/^[+\d() .-]{7,25}$/),
  parentToken: intakeTokenSchema.optional(),
  consent: z.literal(true),
  reminderConsent: z.boolean().optional(),
  language: z.enum(['he', 'ar', 'en']).optional(),
  website: z.literal('').default(''),
  fund: z.enum(['maccabi', 'clalit', 'meuhedet', 'leumit', 'private']).optional(),
  maccabiSheli: z.boolean().optional(),
  moxo: z.boolean().optional(),
  moxoStages: z.enum(MOXO_STAGES).optional(),
  payToken: z.string().regex(/^[0-9a-f]{48}$/).optional(),
}).strict();
// Public/staff HTTP routes require the ID through bookingSchema.
// The authenticated legacy voice workflow uses an existing case and retains its contract.
type BookingBody = Omit<z.infer<typeof bookingSchema>, 'childId'> & { childId?: string };

export function bookingSettings() {
  if (process.env.PUBLIC_BOOKING_ENABLED !== 'true' || !process.env.BOOKING_HASH_SECRET || process.env.BOOKING_HASH_SECRET.length < 32) throw new BookingError('unavailable');
  const ids = { pediatrics: getPediatricsCalendarId().trim(), adhd: getCalendarId().trim() };
  // A generic "primary" calendar cannot establish two distinct clinic targets.
  if (!ids.pediatrics || !ids.adhd || ids.pediatrics === ids.adhd || Object.values(ids).includes('primary')) throw new BookingError('unavailable');
  return ids;
}
function digest(value: string) {
  return createHmac('sha256', process.env.BOOKING_HASH_SECRET!).update(value).digest('hex');
}
async function ensureWritable(ids: string[]) {
  try {
    const client = getCalendarClient();
    const calendars = await Promise.all(ids.map(calendarId => client.calendarList.get({ calendarId })));
    if (calendars.some(calendar => !['writer', 'owner'].includes(calendar.data.accessRole ?? ''))) throw new Error();
  } catch { throw new BookingError('unavailable'); }
}
async function busyFromGoogle(start: string, end: string, ids: string[]) {
  const response = await getCalendarClient().freebusy.query({ requestBody: { timeMin: start, timeMax: end, timeZone: TIME_ZONE, items: ids.map(id => ({ id })) } });
  return parseFreeBusy(response.data.calendars, ids);
}
export async function getSlots(clinic: Clinic, visitType: VisitType = 'assessment') {
  const ids = bookingSettings();
  await ensureWritable(Object.values(ids));
  const overrides = await loadOverrides(clinic).catch(() => { throw new BookingError('unavailable'); });
  const candidates = candidateSlots(clinic, new Date(), visitType, overrides);
  if (!candidates.length) return [];
  const from = candidates[0];
  const to = new Date(Date.parse(candidates[candidates.length - 1]) + durationFor(clinic, visitType) * 60000).toISOString();
  const [busy, held] = await Promise.all([
    busyFromGoogle(from, to, Object.values(ids)),
    getSupabaseAdmin().from('website_bookings').select('id,status,calendar_id,event_id,starts_at,ends_at').neq('status', 'released').lt('starts_at', to).gt('ends_at', from).limit(1000),
  ]);
  if (held.error || (held.data?.length ?? 0) >= 1000) throw new BookingError('unavailable');
  // Staff can cancel in Google Calendar. Release a confirmed website hold only
  // after Google explicitly confirms that event is absent/cancelled. Uncertain
  // pending writes remain reserved for retry or staff reconciliation.
  const released = new Set<string>();
  for (const row of (held.data ?? []).filter(row => row.status === 'confirmed' && !busy.some(interval => overlaps(row.starts_at, row.ends_at, interval))).slice(0, 25)) {
    let cancelled = false;
    try { cancelled = (await getCalendarClient().events.get({ calendarId: row.calendar_id, eventId: row.event_id })).data.status === 'cancelled'; }
    catch (error) { if (isMissing(error)) cancelled = true; }
    if (cancelled) {
      const db = getSupabaseAdmin();
      const result = await db.from('website_bookings').update({ status: 'released', updated_at: new Date().toISOString() }).eq('id', row.id).eq('status', 'confirmed');
      if (!result.error) {
        released.add(row.id);
        await db.from('appointments').update({ status: 'cancelled' }).eq('gcal_event_id', row.event_id).eq('gcal_calendar_id', row.calendar_id).eq('status', 'scheduled');
      }
    }
  }
  return freeSlots(clinic, candidates, [...busy, ...(held.data ?? []).filter(row => !released.has(row.id)).map(row => ({ start: row.starts_at, end: row.ends_at }))], visitType);
}

export async function checkIntake(token: string, retryEventId?: string) {
  if (!intakeTokenSchema.safeParse(token).success) throw new BookingError('invalid_intake', 403);
  const db = getSupabaseAdmin();
  const { data: session, error } = await db.from('intake_sessions')
    .select('id,patient_id,parent_token_expires_at,patients(first_name,last_name,national_id)')
    .eq('parent_token', token).maybeSingle();
  if (error) throw new BookingError('unavailable');
  if (!session || !session.parent_token_expires_at || Date.parse(session.parent_token_expires_at) <= Date.now() || !Number.isFinite(Date.parse(session.parent_token_expires_at))) throw new BookingError('invalid_intake', 403);
  const { data: forms, error: formError } = await db.from('questionnaires').select('type,is_complete,submitted_at,responses').eq('session_id', session.id);
  if (formError || !forms) throw new BookingError('unavailable');
  if (!intakeProgress(forms).bothComplete) throw new BookingError('intake_incomplete', 409);
  const { data: existing, error: appointmentError } = await db.from('appointments').select('id,gcal_event_id')
    .eq('session_id', session.id).eq('status', 'scheduled').gte('scheduled_at', new Date().toISOString()).limit(1);
  if (appointmentError) throw new BookingError('unavailable');
  if (existing?.some(row => row.gcal_event_id !== retryEventId)) throw new BookingError('already_booked', 409);
  const patient = Array.isArray(session.patients) ? session.patients[0] : session.patients;
  return { id: session.id, patientId: session.patient_id, childName: `${patient?.first_name ?? ''} ${patient?.last_name ?? ''}`.trim(), nationalId: (patient as { national_id?: string | null } | null)?.national_id ?? null };
}
function isMissing(error: unknown) {
  return [404, 410].includes(Number((error as { code?: number })?.code));
}
function confirmed(clinic: Clinic, start: string, reference: string, visitType: VisitType = 'assessment') {
  return { confirmed: true, clinic, start, durationMinutes: durationFor(clinic, visitType), reference, cancellationToken: cancellationToken(reference, clinic) };
}

export async function book(clinic: Clinic, body: BookingBody, clientIp: string, staffBooking = false) {
  if (staffBooking && (clinic !== 'pediatrics' || !await getCurrentStaff())) throw new BookingError('forbidden',403);
  const visitType = body.visitType ?? 'assessment';
  if (clinic !== 'adhd' && visitType === 'followup') throw new BookingError('invalid_body', 400);
  if (clinic === 'adhd' && visitType === 'flu') throw new BookingError('invalid_body', 400);
  const ids = bookingSettings();
  const phoneDigits = body.phone.replace(/\D/g, '');
  let phone = body.phone.startsWith('+') ? `+${phoneDigits}` : phoneDigits.startsWith('0') ? `+972${phoneDigits.slice(1)}` : `+${phoneDigits}`;
  if (!/^\+[1-9]\d{6,14}$/.test(phone)) throw new BookingError('invalid_body', 400);
  const start = new Date(body.start).toISOString();
  const end = new Date(Date.parse(start) + durationFor(clinic, visitType) * 60000).toISOString();
  const fingerprint = digest(JSON.stringify([clinic, start, body.childName, body.parentName, phone, body.parentToken ?? '', ...(visitType === 'followup' || visitType === 'flu' ? [visitType] : []), ...(body.childId ? [body.childId] : [])]));
  const db = getSupabaseAdmin();
  const { data: prior, error: priorError } = await db.from('website_bookings').select('*').eq('id', body.requestId).maybeSingle();
  if (priorError) throw new BookingError('unavailable');
  if (prior && prior.fingerprint !== fingerprint) throw new BookingError('invalid_retry', 409);
  if (prior?.status === 'confirmed') return confirmed(clinic, prior.starts_at, prior.id, visitType);
  if (prior?.status === 'released') throw new BookingError('slot_taken', 409);
  await ensureWritable(Object.values(ids));
  const overrides = prior ? {} : await loadOverrides(clinic).catch(() => { throw new BookingError('unavailable'); });
  if (!prior && (!candidateSlots(clinic, staffBooking ? new Date(Date.now()-leadMinutesFor(clinic)*60000) : new Date(), visitType, overrides).includes(start) || (staffBooking && Date.parse(start)<=Date.now()))) throw new BookingError('invalid_slot', 400);
  const eventId = `mk${body.requestId.replaceAll('-', '')}`; // Calendar-compatible, stable across retries.
  // Outside Maccabi, an ADHD visit is booked only with the personal link issued after the payment proof was approved.
  let payment: { id: string; status: string } | null = null;
  // MOXO stages in the calendar event: a paying family's choice is read from its approved payment, a Maccabi family's from the form.
  let moxoStages: MoxoStages | null = body.fund === 'maccabi' && body.moxo && !body.maccabiSheli ? body.moxoStages ?? null : null;
  if (clinic === 'adhd' && body.fund && body.fund !== 'maccabi') {
    if (!isBookingToken(body.payToken)) throw new BookingError('payment_required', 402);
    const pr = await db.from('adhd_payment_requests').select('id,status,visit_type,moxo,moxo_stages,booking_id,booking_token_expires_at').eq('booking_token_hash', tokenHash(body.payToken)).maybeSingle();
    if (pr.error) throw new BookingError('unavailable');
    if (!pr.data || pr.data.visit_type !== visitType) throw new BookingError('invalid_payment', 403);
    if (pr.data.status === 'booked' && pr.data.booking_id !== body.requestId) throw new BookingError('payment_used', 409);
    if (pr.data.status !== 'approved' && pr.data.status !== 'booked') throw new BookingError('invalid_payment', 403);
    // An approved link past its 14 days no longer books (staff send a new one); a booked retry of the same request still completes.
    if (pr.data.status === 'approved' && tokenExpired(pr.data.booking_token_expires_at)) throw new BookingError('payment_expired', 410);
    payment = pr.data;
    moxoStages = pr.data.moxo && (pr.data.moxo_stages === 'first' || pr.data.moxo_stages === 'both') ? pr.data.moxo_stages : null;
  }
  const intake = clinic === 'adhd' && visitType === 'assessment' ? await checkIntake(body.parentToken ?? '', prior ? eventId : undefined) : null;
  // The ID typed here must be the child whose case was opened; a case opened before the ID field existed adopts it.
  if (intake && body.childId) {
    if (intake.nationalId && intake.nationalId !== body.childId) throw new BookingError('id_mismatch', 400);
    if (!intake.nationalId) await db.from('patients').update({ national_id: body.childId }).eq('id', intake.patientId).is('national_id', null);
  }
  const attemptId = randomUUID();
  const { data: reservation, error: reservationError } = await db.rpc('reserve_website_booking', {
    p_id: body.requestId, p_clinic: clinic, p_start: start, p_end: end,
    p_fingerprint: fingerprint, p_phone_hash: digest(`phone:${phone}`), p_ip_hash: digest(`ip:${clientIp}`),
    p_session_id: intake?.id ?? null, p_calendar_id: ids[clinic], p_event_id: eventId, p_attempt_id: attemptId,
  });
  if (reservationError) throw new BookingError(reservationError.code==='23P01'?'slot_taken':'unavailable',reservationError.code==='23P01'?409:503);
  if (reservation === 'confirmed') return confirmed(clinic, start, body.requestId, visitType);
  if (reservation === 'processing') throw new BookingError('processing', 503);
  if (reservation !== 'pending') throw new BookingError(reservation === 'released' ? 'slot_taken' : String(reservation), reservation === 'rate_limited' ? 429 : 409);

  const calendar = getCalendarClient();
  const calendarId = prior?.calendar_id ?? ids[clinic];
  // Resolve an uncertain earlier write before attempting another insert.
  let event;
  try { event = (await calendar.events.get({ calendarId, eventId })).data; }
  catch (error) { if (!isMissing(error)) throw new BookingError('processing', 503); }
  if (event?.status === 'cancelled') {
    await db.from('website_bookings').update({ status: 'released', updated_at: new Date().toISOString() }).eq('id', body.requestId).eq('attempt_id', attemptId);
    throw new BookingError('slot_taken', 409);
  }
  if (!event) {
    let available;
    try {
      const busy = await busyFromGoogle(start, end, Object.values(ids));
      available = freeSlots(clinic, [start], busy, visitType).length === 1;
    } catch { throw new BookingError('processing', 503); }
    if (!available) {
      await db.from('website_bookings').update({ status: 'released', updated_at: new Date().toISOString() }).eq('id', body.requestId).eq('attempt_id', attemptId);
      throw new BookingError('slot_taken', 409);
    }
    try {
      event = (await calendar.events.insert({ calendarId, sendUpdates: 'none', requestBody: {
        id: eventId,
        summary: eventTitle(intake?.childName || body.childName, clinic === 'adhd' ? (visitType === 'flu' ? 'assessment' : visitType) : visitType === 'flu' ? 'flu' : 'pediatrics'),
        description: `${body.childId ? `תעודת זהות המטופל/ת: ${body.childId}\n` : ''}הורה: ${body.parentName}\nטלפון: ${phone}\n${fundLines(clinic, { ...body, moxoStages }, visitType)}${staffBooking ? 'נקבע בדאשבורד המרפאה' : 'נקבע באתר המכון'}\nאסמכתא: ${body.requestId}${clinic === 'adhd' ? `\nניווט למכון: ${INSTITUTE_MAP_URL}` : ''}`,
        location: addressFor(clinic, 'he'),
        start: { dateTime: start, timeZone: TIME_ZONE }, end: { dateTime: end, timeZone: TIME_ZONE },
        visibility: 'private', transparency: 'opaque',
        extendedProperties: { private: { websiteBooking: body.requestId, clinic, visitType, reminderConsent: body.reminderConsent === true ? 'true' : 'false', reminderPhone: phone, language: body.language ?? 'ar' } },
      } })).data;
    } catch {
      // Timeout/409 may mean the insert already succeeded. Never release the
      // reservation or create another ID until the result has been reconciled.
      try { event = (await calendar.events.get({ calendarId, eventId })).data; }
      catch { throw new BookingError('processing', 503); }
    }
  }
  if (!event?.id || event.status === 'cancelled' || event.extendedProperties?.private?.websiteBooking !== body.requestId || event.extendedProperties?.private?.clinic !== clinic
    || Date.parse(event.start?.dateTime ?? '') !== Date.parse(start) || Date.parse(event.end?.dateTime ?? '') !== Date.parse(end)) throw new BookingError('processing', 503);
  if (intake) {
    const existing = await db.from('appointments').select('id').eq('gcal_event_id', eventId).maybeSingle();
    if (existing.error) throw new BookingError('processing', 503);
    if (!existing.data) {
      const saved = await db.from('appointments').upsert({ id: body.requestId, session_id: intake.id, patient_id: intake.patientId, appointment_type: 'assessment', scheduled_at: start, duration_minutes: durationFor(clinic, visitType), status: 'scheduled', gcal_event_id: eventId, gcal_calendar_id: calendarId, location: 'תופיק זיאד 21, שפרעם', notes: 'נקבע באתר המכון' }, { onConflict: 'id', ignoreDuplicates: true });
      if (saved.error) throw new BookingError('processing', 503);
    }
  }
  const saved = await db.from('website_bookings').update({ status: 'confirmed', updated_at: new Date().toISOString() }).eq('id', body.requestId).eq('attempt_id', attemptId).neq('status', 'released').select('id').single();
  if (saved.error || !saved.data) throw new BookingError('processing', 503);
  if (payment && payment.status === 'approved') {
    await db.from('adhd_payment_requests').update({ status: 'booked', booking_id: body.requestId, booked_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', payment.id).eq('status', 'approved');
  }
  return confirmed(clinic, start, body.requestId, visitType);
}

// The booking UUID is a reference, never authorization to cancel a patient's visit.
export function cancellationToken(id: string, clinic: Clinic = 'pediatrics') {
  if ((process.env.BOOKING_HASH_SECRET?.length ?? 0) < 32) throw new BookingError('unavailable');
  return digest(`cancel-${clinic}:v1:${id}`); // pediatrics links issued before ADHD support keep working
}
export const cancelPediatrics = (id: string, token: string, preview = false) => cancelBooking('pediatrics', id, token, preview);

/** Decision for the owner (PR note): a cancelled ADHD visit gets its personal booking link back with a fresh
 *  validity window. Set to false to keep the original expiry instead. Legacy links (null expiry) stay null and a
 *  longer remaining validity is never shortened. */
export const RENEW_PAYMENT_LINK_ON_CANCEL = true;
/** booked → approved for the paid ADHD request that pointed at this booking, so the same personal link can book
 *  again. Idempotent; false when the database refused (callers report 'processing' so the parent retries). */
export async function restoreAdhdPayment(bookingId: string, now = Date.now()) {
  const db = getSupabaseAdmin();
  const found = await db.from('adhd_payment_requests').select('id,booking_token_expires_at').eq('booking_id', bookingId).eq('status', 'booked');
  if (found.error) return false;
  for (const r of (found.data ?? []) as { id: string; booking_token_expires_at: string | null }[]) {
    const exp = r.booking_token_expires_at;
    const expires = exp === null || !RENEW_PAYMENT_LINK_ON_CANCEL ? exp : new Date(Math.max(new Date(exp).getTime() || 0, now + BOOKING_TOKEN_TTL_MS)).toISOString();
    const u = await db.from('adhd_payment_requests').update({ status: 'approved', booking_id: null, booked_at: null, booking_token_expires_at: expires, updated_at: new Date(now).toISOString() })
      .eq('id', r.id).eq('booking_id', bookingId).eq('status', 'booked');
    if (u.error) return false;
  }
  return true;
}

/** Self-service cancellation from the personal link in the confirmation message; releases the slot for other families.
 *  preview never writes. A repeat cancel returns { cancelled: true, already: true } (and repairs a payment restore
 *  that failed the first time). */
export async function cancelBooking(clinic: Clinic, id: string, token: string, preview = false, expectedStart?: string): Promise<{ cancelled: boolean; already?: true; start?: string }> {
  if (clinic !== 'pediatrics' && clinic !== 'adhd') throw new BookingError('invalid_link', 403);
  if (!z.string().uuid().safeParse(id).success || !/^[a-f0-9]{64}$/.test(token)) throw new BookingError('invalid_link', 403);
  if (!timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(cancellationToken(id, clinic), 'hex'))) throw new BookingError('invalid_link', 403);
  const db = getSupabaseAdmin();
  const { data: row, error } = await db.from('website_bookings').select('*').eq('id', id).eq('clinic', clinic).maybeSingle();
  if (error) throw new BookingError('unavailable');
  if (!row) throw new BookingError('invalid_link', 403);
  if (row.status === 'released') {
    if (clinic === 'adhd') {
      if (preview) {
        // Released but the payment link restore failed earlier: show the time again so the parent can re-confirm
        // (the confirm only repeats the restore). Read-only.
        const stuck = await db.from('adhd_payment_requests').select('id').eq('booking_id', id).eq('status', 'booked').limit(1);
        if (stuck.error) throw new BookingError('unavailable');
        if (stuck.data?.length) return { cancelled: false, start: row.starts_at };
      } else if (!(await restoreAdhdPayment(id))) throw new BookingError('processing');
    }
    return { cancelled: true, already: true };
  }
  if (row.status !== 'confirmed') throw new BookingError('processing');
  if (Date.parse(row.starts_at) <= Date.now()) throw new BookingError('past_appointment', 409);
  const calendar = getCalendarClient();
  let event;
  try { event = (await calendar.events.get({ calendarId: row.calendar_id, eventId: row.event_id })).data; }
  catch (error) { if (!isMissing(error)) throw new BookingError('unavailable'); }
  const live = event && event.status !== 'cancelled';
  if (live) {
    if (event!.extendedProperties?.private?.websiteBooking !== id || event!.extendedProperties?.private?.clinic !== clinic) throw new BookingError('unavailable');
    if (!Number.isFinite(Date.parse(event!.start?.dateTime ?? ''))) throw new BookingError('unavailable');
    if (Date.parse(event!.start!.dateTime!) <= Date.now()) throw new BookingError('past_appointment', 409);
  }
  // The time the parent is shown and must confirm is the live calendar time (staff may have moved the event);
  // the stored start only when the event is already gone.
  const shown = live ? event!.start!.dateTime! : row.starts_at;
  // Nothing below runs for a preview, whatever the state of the Google event.
  if (preview) return { cancelled: false, start: shown };
  if (expectedStart !== undefined && Date.parse(expectedStart) !== Date.parse(shown)) throw new BookingError('changed', 409);
  if (live) {
    try { await calendar.events.delete({ calendarId: row.calendar_id, eventId: row.event_id, sendUpdates: 'none' }); }
    catch (error) { if (!isMissing(error)) throw new BookingError('processing'); }
  }
  const released = await db.from('website_bookings').update({ status: 'released', updated_at: new Date().toISOString() }).eq('id', id).eq('status', 'confirmed');
  if (released.error) throw new BookingError('processing');
  // A paid ADHD visit that was cancelled may be rebooked with the same personal payment link.
  if (clinic === 'adhd' && !(await restoreAdhdPayment(id))) throw new BookingError('processing');
  return { cancelled: true };
}
