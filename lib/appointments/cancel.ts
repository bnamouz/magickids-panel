import { getSupabaseAdmin } from '@/lib/supabase';
import { getCalendarClient, getCalendarId } from '@/lib/google-calendar';
import { restoreAdhdPayment } from '@/lib/booking/server';

export type CancelError = 'not_found' | 'sync_pending' | 'calendar_pending' | 'past' | 'changed' | 'not_cancellable' | 'foreign_event';
export type CancelOutcome = { ok: true; already?: boolean } | { ok: false; error: CancelError };
export type CancelActor = { id: string; type: 'staff' | 'system' } | { id: 'parent_link'; type: 'parent' };

/** A cancellation holds calendar_sync='cancelling' with calendar_sync_started_at as its lease. A second canceller may
 *  take over only after the lease expired (e.g. the first one crashed). The calendar job never claims 'cancelling'. */
export const CANCEL_LEASE_MS = 3 * 60_000;
const ACTIVE = ['scheduled', 'confirmed'];
const missing = (e: any) => [404, 410].includes(Number(e?.code ?? e?.response?.status));

/** Cancels a panel appointment: removes the Google event, releases any mirrored website booking (and gives a paid ADHD
 *  request its booking link back), marks the row cancelled. Shared by the admin button, the secured maintenance route
 *  and the parent's personal link. For the parent (expectedStart = the start shown in the preview) the appointment must
 *  still be active, in the future and at that start, and the Google event must provably belong to it. */
export async function cancelAppointment(appointmentId: string, reason: string | null, actor: CancelActor, opts: { expectedStart?: string } = {}): Promise<CancelOutcome> {
  const db = getSupabaseAdmin();
  const parent = actor.type === 'parent';
  const found = await db.from('appointments').select('*').eq('id', appointmentId).maybeSingle();
  if (found.error) return { ok: false, error: 'sync_pending' };
  if (!found.data) return { ok: false, error: 'not_found' };
  const r = found.data;
  if (r.status === 'cancelled') return { ok: true, already: true };
  if (parent) {
    if (!ACTIVE.includes(r.status)) return { ok: false, error: 'not_cancellable' };
    if (!opts.expectedStart || Date.parse(opts.expectedStart) !== Date.parse(r.scheduled_at)) return { ok: false, error: 'changed' };
    if (Date.parse(r.scheduled_at) <= Date.now()) return { ok: false, error: 'past' };
  }
  const now = new Date();
  const lease = now.toISOString();
  let claim = db.from('appointments').update({ calendar_sync: 'cancelling', calendar_sync_started_at: lease }).eq('id', r.id).neq('status', 'cancelled')
    .or(`calendar_sync.not.in.(syncing,cancelling),and(calendar_sync.eq.cancelling,calendar_sync_started_at.lt.${new Date(now.getTime() - CANCEL_LEASE_MS).toISOString()})`);
  // Atomic recheck of what the parent saw: same start, still active, still in the future.
  if (parent) claim = claim.in('status', ACTIVE).eq('scheduled_at', r.scheduled_at).gt('scheduled_at', lease);
  const claimed = await claim.select('id').maybeSingle();
  if (claimed.error || !claimed.data) {
    if (!parent) return { ok: false, error: 'sync_pending' };
    const again = await db.from('appointments').select('status,scheduled_at').eq('id', r.id).maybeSingle();
    if (again.data?.status === 'cancelled') return { ok: true, already: true };
    if (again.data && Date.parse(again.data.scheduled_at) !== Date.parse(r.scheduled_at)) return { ok: false, error: 'changed' };
    return { ok: false, error: 'sync_pending' };
  }
  // Left 'cancelling' on any failure below: resetting it would let the calendar job recreate the event. A retry after
  // the lease (or the staff button) finishes the job; every step is idempotent.
  try {
    if (r.gcal_event_id) {
      const calendarId = r.gcal_calendar_id || getCalendarId();
      const calendar = getCalendarClient();
      if (parent) {
        let event: any = null;
        try { event = (await calendar.events.get({ calendarId, eventId: r.gcal_event_id })).data; } catch (e) { if (!missing(e)) throw e; }
        // The parent confirmed the stored time; a live event at another time (moved directly in Google) is not cancelled.
        const otherTime = event && event.status !== 'cancelled' && Date.parse(event.start?.dateTime ?? '') !== Date.parse(r.scheduled_at);
        if (event && event.status !== 'cancelled' && (otherTime || !(await ownsEvent(r.id, calendarId, r.gcal_event_id, event.extendedProperties?.private ?? {})))) {
          // Not provably ours (or not at the confirmed time): touch nothing in Google, hand the row back unchanged.
          await db.from('appointments').update({ calendar_sync: r.calendar_sync, calendar_sync_started_at: r.calendar_sync_started_at }).eq('id', r.id).eq('calendar_sync', 'cancelling').eq('calendar_sync_started_at', lease);
          return { ok: false, error: 'foreign_event' };
        }
      }
      try { await calendar.events.delete({ calendarId, eventId: r.gcal_event_id, sendUpdates: 'none' }); }
      catch (e) { if (!missing(e)) throw e; }
      const released = await db.from('website_bookings').update({ status: 'released', updated_at: new Date().toISOString() }).eq('event_id', r.gcal_event_id).eq('calendar_id', calendarId).select('id,clinic');
      if (released.error) throw released.error;
      for (const b of released.data ?? []) if (b.clinic === 'adhd' && !(await restoreAdhdPayment(b.id))) throw new Error('payment_restore');
    }
    const via = actor.type === 'staff' ? 'admin' : actor.id;
    const updated = await db.from('appointments').update({ status: 'cancelled', calendar_sync: 'synced', cancelled_reason: parent ? 'parent_link' : reason || null, cancelled_at: new Date().toISOString() })
      .eq('id', r.id).eq('calendar_sync', 'cancelling').eq('calendar_sync_started_at', lease).neq('status', 'cancelled').select('id').maybeSingle();
    if (updated.error) throw updated.error;
    if (!updated.data) {
      // Lost the lease (another canceller took over) or the row changed meanwhile.
      const now2 = await db.from('appointments').select('status').eq('id', r.id).maybeSingle();
      return now2.data?.status === 'cancelled' ? { ok: true, already: true } : { ok: false, error: 'sync_pending' };
    }
    await db.from('audit_log').insert({ actor_id: actor.type === 'staff' ? actor.id : null, actor_type: actor.type === 'staff' ? 'user' : actor.type, action: 'appointment_cancelled', entity_type: 'appointment', entity_id: r.id, metadata: { reason: parent ? 'parent_link' : reason || null, scheduled_at: r.scheduled_at, type: r.appointment_type, via } }).then(() => null, () => null);
    return { ok: true };
  } catch { return { ok: false, error: 'calendar_pending' }; }
}

/** The event carries this appointment's marker, or it is the website booking mirrored into this exact appointment
 *  (same calendar and event id stored on both rows, and the event's own websiteBooking marker names that booking). */
async function ownsEvent(appointmentId: string, calendarId: string, eventId: string, priv: Record<string, string>) {
  if (priv.appointmentId) return priv.appointmentId === appointmentId;
  if (!priv.websiteBooking) return false;
  const wb = await getSupabaseAdmin().from('website_bookings').select('id').eq('id', priv.websiteBooking).eq('event_id', eventId).eq('calendar_id', calendarId).maybeSingle();
  if (wb.error) throw wb.error;
  return !!wb.data;
}
