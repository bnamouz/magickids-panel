// Parent self-cancellation of therapist appointments.
//   3a treatment_requests (therapist sets the time): from the personal link in the time-set message
//      (cancel-treatment:v1:<id>) or from the tracking page (parent_hash). Atomic SQL function with the expected
//      start and the future check under the lock (supabase/migrations/20261201090000_parent_cancel_treatment.sql,
//      NOT APPLIED: until then the call fails and the parent sees 'unavailable' with nothing changed).
//   3b therapist_booking_requests (parent picked a slot): tracking page only; decideBooking's claim/lease.
// The therapist gets one email per cancellation (emailOnce, key derived from a persisted id, re-tried on the
// 'already' path). No WhatsApp to the owner, nothing to other families.
import { randomUUID } from 'node:crypto';
import { getSupabaseAdmin } from '@/lib/supabase';
import { emailOnce } from './mail';
import { syncTreatment } from './calendar';
import { BookingError, PARENT_CANCEL_AUDIT, bookingHash, decideBooking } from './parent-booking';
import { therapistPortalLink } from './portal-link';
import type { Therapist } from './schema';

export type ParentCancelResult = { cancelled: false; start: string } | { cancelled: true; already?: true };
export { PARENT_CANCEL_AUDIT, parentCancelledBookings } from './parent-booking';

const when = (s: string) => new Intl.DateTimeFormat('he-IL-u-nu-latn', { timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(s));
const same = (a: string | undefined, b: string) => a !== undefined && Date.parse(a) === Date.parse(b);

/** Copy editor C1/C2 (therapistParentCancelEmail). Pure. */
export function therapistCancelEmail(kind: 'treatment' | 'booking', i: { therapistName: string; patientName: string; startsAt: string; portalLink: string }) {
  const w = when(i.startsAt);
  const treatment = kind === 'treatment';
  return {
    subject: `${treatment ? 'ביטול מפגש' : 'ביטול תור'} על ידי ההורה: ${i.patientName}, ${w}`,
    body: [
      `שלום ${i.therapistName},`,
      `ההורה ביטל/ה דרך הקישור האישי את ${treatment ? 'המפגש' : 'התור'} של ${i.patientName} שנקבע ל־${w}.`,
      treatment ? `הפנייה של ${i.patientName} נשארה ברשימה שלך לקביעת מועד חדש.` : 'השעה שוחררה ביומן שלך.',
      'פרטים בפורטל האישי:',
      i.portalLink,
      'צוות Magic Kids',
    ].join('\n'),
  };
}

async function mailTherapist(key: string, therapistId: string | null, kind: 'treatment' | 'booking', patientName: string, startsAt: string | null) {
  if (!therapistId || !startsAt) return 'skipped';
  const t = await getSupabaseAdmin().from('therapists').select('*').eq('id', therapistId).maybeSingle();
  if (t.error || !t.data) return 'unavailable';
  const th = t.data as Therapist;
  const m = therapistCancelEmail(kind, { therapistName: th.name, patientName, startsAt, portalLink: await therapistPortalLink(th) });
  return emailOnce(key, th.email, m.subject, m.body).catch(() => 'unknown');
}

/** 3a. Caller has already authenticated the parent for this request id (link token or tracking hash). */
export async function parentCancelTreatment(id: string, preview: boolean, expectedStart?: string): Promise<ParentCancelResult> {
  const db = getSupabaseAdmin();
  const r = await db.from('treatment_requests').select('id,status,scheduled_at,therapist_id,calendar_sync,patient_name').eq('id', id).maybeSingle();
  if (r.error) throw new BookingError('unavailable', 503);
  if (!r.data) throw new BookingError('invalid_link', 403);
  const row = r.data;
  if (row.status !== 'scheduled') {
    // A cancelled appointment returns the request to 'contacted' (or it was closed later); the change row says who.
    const last = await db.from('treatment_request_changes').select('id,kind,actor,previous_at').eq('request_id', id).order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (last.error) throw new BookingError('unavailable', 503);
    if (last.data?.kind !== 'cancelled') throw new BookingError('not_cancellable', 409);
    // Repeat after a lost response: the persisted change id makes the email key stable (sent at most once).
    if (last.data.actor === 'parent' && !preview) await mailTherapist(`parent-cancel:treatment:${last.data.id}`, row.therapist_id, 'treatment', row.patient_name, last.data.previous_at);
    return { cancelled: true, already: true };
  }
  if (!row.therapist_id || !row.scheduled_at) throw new BookingError('not_cancellable', 409);
  if (Date.parse(row.scheduled_at) <= Date.now()) throw new BookingError('past_appointment', 409);
  if (row.calendar_sync === 'syncing') throw new BookingError('processing', 503);
  if (preview) return { cancelled: false, start: row.scheduled_at };
  if (!same(expectedStart, row.scheduled_at)) throw new BookingError('changed', 409);
  const changeId = randomUUID();
  const rpc = await db.rpc('parent_cancel_treatment_appointment', { p_id: id, p_expected: row.scheduled_at, p_change: changeId });
  if (rpc.error) throw new BookingError('unavailable', 503); // includes "function does not exist" before the migration
  if (rpc.data === 'changed') throw new BookingError('changed', 409);
  if (rpc.data === 'past') throw new BookingError('past_appointment', 409);
  if (rpc.data === 'busy') throw new BookingError('processing', 503);
  if (rpc.data === 'invalid_state') return parentCancelTreatment(id, false, expectedStart); // raced: re-read decides
  if (rpc.data !== 'cancelled') throw new BookingError('unavailable', 503);
  // Event removal: now, or by the treatment worker (calendar_sync 'pending'/'failed' is retried every run).
  await syncTreatment(id).catch(() => 'failed');
  await mailTherapist(`parent-cancel:treatment:${changeId}`, row.therapist_id, 'treatment', row.patient_name, row.scheduled_at);
  return { cancelled: true };
}

/** 3b. Caller has authenticated the parent through the tracking hash. */
async function parentCancelBooking(row: { id: string; therapist_id: string; status: string; starts_at: string; patient_name: string }, preview: boolean, expectedStart?: string): Promise<ParentCancelResult> {
  const db = getSupabaseAdmin();
  const intent = async () => {
    const a = await db.from('audit_log').select('id').eq('action', PARENT_CANCEL_AUDIT).eq('entity_id', row.id).limit(1);
    if (a.error) throw new BookingError('unavailable', 503);
    return a.data?.[0]?.id as string | undefined;
  };
  const mail = () => mailTherapist(`parent-cancel:booking:${row.id}`, row.therapist_id, 'booking', row.patient_name, row.starts_at);
  if (row.status === 'cancelled') {
    if (!preview && (await intent())) await mail();
    return { cancelled: true, already: true };
  }
  if (row.status !== 'confirmed' && row.status !== 'cancelling') throw new BookingError(row.status === 'syncing' ? 'processing' : 'not_cancellable', row.status === 'syncing' ? 503 : 409);
  if (Date.parse(row.starts_at) <= Date.now()) throw new BookingError('past_appointment', 409);
  if (preview) return { cancelled: false, start: row.starts_at };
  if (!same(expectedStart, row.starts_at)) throw new BookingError('changed', 409);
  // Who cancelled is recorded before the calendar write, so a crash after it still attributes it to the parent.
  let written: string | undefined = await intent();
  if (!written) {
    const ins = await db.from('audit_log').insert({ actor_id: null, actor_type: 'parent', action: PARENT_CANCEL_AUDIT, entity_type: 'therapist_booking_request', entity_id: row.id, metadata: { via: 'tracking', starts_at: row.starts_at } }).select('id').single();
    if (ins.error) throw new BookingError('unavailable', 503);
    written = ins.data.id;
  }
  let status: string;
  try { status = (await decideBooking(row.id, row.therapist_id, 'cancel')).status; }
  catch (e) {
    const code = e instanceof BookingError ? e.message : 'unavailable';
    // The cancellation definitely did not happen: drop the intent so a later therapist cancel is not shown as the parent's.
    if (code === 'event_mismatch' || code === 'invalid_state') {
      const now = await db.from('therapist_booking_requests').select('status').eq('id', row.id).maybeSingle();
      if (now.data && now.data.status !== 'cancelling' && now.data.status !== 'cancelled') await db.from('audit_log').delete().eq('id', written).then(() => null, () => null);
    }
    throw new BookingError(code === 'busy' || code === 'sync_pending' ? 'processing' : 'unavailable', 503);
  }
  if (status !== 'cancelled') throw new BookingError('not_cancellable', 409);
  await mail();
  return { cancelled: true };
}

/** Tracking page (/api/therapy/[slug] action 'cancel'): the tracking token proves the parent. */
export async function parentCancelTracked(id: string, token: string, preview: boolean, expectedStart?: string): Promise<ParentCancelResult> {
  const db = getSupabaseAdmin();
  const hash = bookingHash(token);
  const b = await db.from('therapist_booking_requests').select('id,therapist_id,status,starts_at,patient_name').eq('id', id).eq('parent_hash', hash).maybeSingle();
  if (b.error) throw new BookingError('unavailable', 503);
  if (b.data) return parentCancelBooking(b.data, preview, expectedStart);
  const t = await db.from('treatment_requests').select('id').eq('id', id).eq('parent_hash', hash).maybeSingle();
  if (t.error) throw new BookingError('unavailable', 503);
  if (!t.data) throw new BookingError('not_found', 404);
  return parentCancelTreatment(id, preview, expectedStart);
}

/** Treatment worker: re-attempts the therapist email of recent parent cancellations whose send never started (no
 *  clinic_notifications row, or still 'pending'). Never re-sends 'sending'/'unknown'/'accepted' (emailOnce). */
const SCAN = 1000, PER_RUN = 20; // a week of parent cancellations is far below SCAN
export async function recoverParentCancelEmails(now = Date.now()) {
  const db = getSupabaseAdmin(), since = new Date(now - 7 * 864e5).toISOString();
  const [changes, bookings] = await Promise.all([
    db.from('treatment_request_changes').select('id,request_id,therapist_id,previous_at').eq('actor', 'parent').eq('kind', 'cancelled').gt('created_at', since).order('created_at', { ascending: false }).limit(SCAN),
    db.from('audit_log').select('entity_id').eq('action', PARENT_CANCEL_AUDIT).gt('created_at', since).order('created_at', { ascending: false }).limit(SCAN),
  ]);
  const jobs: { key: string; run: () => Promise<unknown> }[] = [];
  for (const c of changes.data ?? []) jobs.push({ key: `parent-cancel:treatment:${c.id}`, run: async () => {
    const r = await db.from('treatment_requests').select('patient_name').eq('id', c.request_id).maybeSingle();
    if (r.data) await mailTherapist(`parent-cancel:treatment:${c.id}`, c.therapist_id, 'treatment', r.data.patient_name, c.previous_at);
  } });
  for (const a of bookings.data ?? []) jobs.push({ key: `parent-cancel:booking:${a.entity_id}`, run: async () => {
    const b = await db.from('therapist_booking_requests').select('therapist_id,status,starts_at,patient_name').eq('id', a.entity_id).maybeSingle();
    if (b.data?.status === 'cancelled') await mailTherapist(`parent-cancel:booking:${a.entity_id}`, b.data.therapist_id, 'booking', b.data.patient_name, b.data.starts_at);
  } });
  // Filter out finished sends first, then cap the work: already-sent rows never crowd out an unsent one.
  const state = new Map<string, string>();
  for (let i = 0; i < jobs.length; i += 100) {
    const sent = await db.from('clinic_notifications').select('id,state').in('id', jobs.slice(i, i + 100).map(j => j.key));
    if (sent.error) return 0;
    for (const x of sent.data ?? []) state.set(x.id as string, x.state as string);
  }
  const todo = jobs.filter(j => { const s = state.get(j.key); return s === undefined || s === 'pending'; }).slice(0, PER_RUN);
  for (const j of todo) await j.run().catch(() => null);
  return todo.length;
}
