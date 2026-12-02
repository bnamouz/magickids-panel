import { NextRequest,NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentStaff } from '@/lib/admin/auth';
import { authenticateTherapist } from '@/lib/therapists/server';
import { BookingError,bookingProfile,therapistBookingData,decideBooking,saveBookingHours,publicBookingSlots } from '@/lib/therapists/parent-booking';
import {scheduleReferral} from '@/lib/therapists/referral-booking';
import {closeTreatment} from '@/lib/therapists/workflow';
import {ChangeError,previewChange,rescheduleTreatment,cancelAppointment,removePatient,listTreatmentChanges} from '@/lib/therapists/appointment-changes';
import {getSupabaseAdmin} from '@/lib/supabase';
import {notifyTherapistTimeSet,parsePricing,serviceFor,SERVICE_PREFIX} from '@/lib/therapists/therapist-time';
import {paymentStepEnabled,seriesEnabled,parsePriceShekels} from '@/lib/therapists/payment-step-core';
import {activeRooms,occupancy,diaryExtras,notifyPaymentStep,completeSession,staffConfirm,createFollowup,discardFollowup,expireHolds,cardAvailable} from '@/lib/therapists/payment-step';
import type {ScheduleOptions} from '@/lib/therapists/referral-booking';
export const dynamic='force-dynamic';
export const maxDuration=60;
/** Room and price of a new appointment. Both are required only while their feature is switched on. */
async function bookingOptions(b:{room?:unknown;price?:unknown},row:{duration_minutes?:number|null;availability?:string|null},pricing:unknown):Promise<ScheduleOptions>{
 const o:ScheduleOptions={};
 if(seriesEnabled()){
  const rooms=await activeRooms();
  if(typeof b.room!=='string'||!rooms.some(r=>r.key===b.room))throw new BookingError('room_required',400);
  o.room=b.room;
 }
 if(paymentStepEnabled()){
  // The published price of the chosen service is authoritative; without one the therapist types it.
  const listed=serviceFor(parsePricing(pricing),row)?.price;
  const price=typeof listed==='number'&&listed>=1&&listed<=5000?Math.round(listed*100):parsePriceShekels(b.price);
  if(!price)throw new BookingError('price_required',400);
  o.priceAgorot=price;
 }
 return o;
}
const reply=(b:unknown,s=200)=>NextResponse.json(b,{status:s,headers:{'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}});
export async function POST(req:NextRequest,{params}:{params:{slug:string}}){
 if(req.headers.get('origin')!==req.nextUrl.origin)return reply({error:'forbidden'},403);
 try{
  const raw=await req.text();if(raw.length>14000)return reply({error:'invalid_request'},413);
  const b=JSON.parse(raw);
  // Authenticate before touching booking records. No caller-selected therapist.
  const t=typeof b.token==='string'?await authenticateTherapist(String(b.id??''),b.token):null;
  const staff=t?null:await getCurrentStaff();
  if(!t&&!staff)return reply({error:'forbidden'},403);
  const profile=await bookingProfile(params.slug);
  if(t&&t.id!==profile.therapist_id)return reply({error:'forbidden'},403);
  const id=profile.therapist_id;
  if(b.action==='read'){
   // Holds whose deadline passed are released before the list is read (there is no frequent scheduler).
   if(paymentStepEnabled())await expireHolds().catch(()=>0);
   const data=await therapistBookingData(id,params.slug),changes=await listTreatmentChanges(data.referrals.map(r=>r.id));
   const pricing=parsePricing(profile.pricing);
   let features={series:false,payment_step:false,card:false},rooms:{key:string;label:string}[]=[],extras:Awaited<ReturnType<typeof diaryExtras>>={};
   if(seriesEnabled()){
    // Fail-soft: the diary keeps working as before if the new tables are unavailable.
    try{[rooms,extras]=await Promise.all([activeRooms(),diaryExtras(data.referrals.map(r=>r.id))]);features={series:true,payment_step:paymentStepEnabled(),card:cardAvailable()};}
    catch{rooms=[];extras={};}
   }
   return reply({...data,features,rooms,staff:!t,referrals:data.referrals.map(r=>({...r,changes:changes[r.id]??[],...(extras[r.id]??{}),
    listed_price:serviceFor(pricing,r)?.price??null}))});
  }
  if(b.action==='occupancy'){
   if(!seriesEnabled())return reply({error:'invalid_request'},400);
   const [rooms,busy]=await Promise.all([activeRooms(),occupancy(id)]);
   return reply({rooms,busy});
  }
  if(b.action==='referral_slots'){
   // Slots follow the duration of the service the parent chose (when known).
   let duration:number|null=null;
   // For a scheduled request being moved, its own current slot does not block itself.
   let exclude:string|null=null;
   if(typeof b.requestId==='string'){const r=await getSupabaseAdmin().from('treatment_requests').select('id,duration_minutes').eq('id',z.string().uuid().parse(b.requestId)).eq('therapist_id',id).maybeSingle();duration=r.data?.duration_minutes??null;exclude=r.data?.id??null;}
   // Follow-up session: a new appointment next to the existing one, optionally of another listed service.
   if(b.followup===true){exclude=null;const svc=parsePricing(profile.pricing).find(x=>x.key===b.service);if(svc?.duration)duration=svc.duration;}
   return reply(await publicBookingSlots(params.slug,duration,exclude));
  }
  if(b.action==='hours')return reply(await saveBookingHours(id,z.number().int().positive().parse(b.version),b.availability));
  const requestId=z.string().uuid().parse(b.requestId);
  if(b.action==='schedule_referral'){
   if(b.confirmed!==true)return reply({error:'confirm_parent'},400);
   const start=z.string().datetime().parse(b.start);
   const row=await getSupabaseAdmin().from('treatment_requests').select('status,duration_minutes,availability').eq('id',requestId).eq('therapist_id',id).maybeSingle();
   if(row.error)return reply({error:'unavailable'},503);
   // Room and price belong to a new appointment. Completing the registration of a time that is already
   // reserved needs no room; its payment step is retried from the published price when there is one.
   const listed=row.data?serviceFor(parsePricing(profile.pricing),row.data)?.price:null;
   const opts:ScheduleOptions=row.data&&['pending','contacted'].includes(row.data.status)?await bookingOptions(b,row.data,profile.pricing)
    :paymentStepEnabled()?{priceAgorot:typeof listed==='number'&&listed>=1&&listed<=5000?Math.round(listed*100):parsePriceShekels(b.price)}:{};
   const scheduled=await scheduleReferral(requestId,id,start,staff?.id??null,params.slug,opts);
   // The parent is told by WhatsApp from the institute number (once per time): the payment
   // choice while the time is held, otherwise the therapist-set time as before.
   const whatsapp=scheduled.status==='awaiting_payment'?await notifyPaymentStep(requestId).catch(()=>'failed')
    :scheduled.planned?'skipped':await notifyTherapistTimeSet(requestId,params.slug).catch(()=>'failed');
   return reply({status:scheduled.status,whatsapp});
  }
  if(b.action==='followup'){
   if(!seriesEnabled())return reply({error:'invalid_request'},400);
   if(b.confirmed!==true)return reply({error:'confirm_parent'},400);
   const start=z.string().datetime().parse(b.start);
   const svc=parsePricing(profile.pricing).find(x=>x.key===b.service);
   const created=await createFollowup(requestId,id,svc?{line:SERVICE_PREFIX+svc.label,duration:svc.duration}:null);
   if(!created)return reply({error:'invalid_state'},409);
   try{
    const scheduled=await scheduleReferral(created.id,id,start,staff?.id??null,params.slug,await bookingOptions(b,created,profile.pricing));
    const whatsapp=scheduled.status==='awaiting_payment'?await notifyPaymentStep(created.id).catch(()=>'failed')
     :await notifyTherapistTimeSet(created.id,params.slug).catch(()=>'failed');
    return reply({status:scheduled.status,whatsapp,id:created.id});
   }catch(e){
    // Nothing was scheduled: the empty follow-up request is removed (a scheduled one stays for a retry).
    await discardFollowup(created.id,id).catch(()=>null);
    throw e;
   }
  }
  if(b.action==='resend_payment_step'){
   // Sends only when the earlier attempt failed or was never made (once per held time).
   if(!seriesEnabled())return reply({error:'invalid_request'},400);
   const owned=await getSupabaseAdmin().from('treatment_requests').select('id').eq('id',requestId).eq('therapist_id',id).maybeSingle();
   if(owned.error)return reply({error:'unavailable'},503);
   if(!owned.data)return reply({error:'not_found'},404);
   return reply({whatsapp:await notifyPaymentStep(requestId).catch(()=>'failed')});
  }
  if(b.action==='complete_session'){
   if(!seriesEnabled())return reply({error:'invalid_request'},400);
   const done=await completeSession(requestId,id,b.cash===true);
   return ['completed','already'].includes(done.status)?reply(done):reply({error:done.status},409);
  }
  if(b.action==='confirm_plan'){
   // Staff only: the payment was settled with the family directly.
   if(!staff)return reply({error:'forbidden'},403);
   const state=await staffConfirm(requestId,id,staff.id);
   return ['confirmed','already'].includes(state)?reply({status:state}):reply({error:state==='not_found'?'not_found':'invalid_state'},409);
  }
  if(b.action==='close_referral'){
   try{return reply(await closeTreatment(requestId,id));}catch(e){return reply({error:e instanceof Error&&e.message==='syncing'?'busy':'unavailable'},409);}
  }
  // Staff using the diary are recorded as actor 'staff'.
  const actor={therapistId:id,staffId:t?null:staff?.id??null,slug:params.slug};
  if(b.action==='change_preview')return reply(await previewChange(requestId,actor,b));
  if(b.action==='reschedule')return reply(await rescheduleTreatment(requestId,actor,b));
  if(b.action==='cancel_appointment')return reply(await cancelAppointment(requestId,actor,b));
  if(b.action==='remove_patient')return reply(await removePatient(requestId,actor,b));
  if(['approve','reject','cancel'].includes(b.action))return reply(await decideBooking(requestId,id,b.action));
  return reply({error:'invalid_request'},400);
 }catch(e){if(e instanceof ChangeError)return reply({error:e.message},e.status);return reply({error:e instanceof BookingError?e.message:e instanceof z.ZodError?'invalid_request':['invalid_availability','overlapping_windows'].includes(e instanceof Error?e.message:'')?'invalid_availability':'unavailable'},e instanceof BookingError?e.status:400);}
}
