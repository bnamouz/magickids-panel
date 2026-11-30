import { NextRequest,NextResponse } from 'next/server';
import { z } from 'zod';
import { treatmentSchema } from '@/lib/treatments/schema';
import { BookingError,bookingProfile,publicBookingSlots,submitBooking,bookingStatus } from '@/lib/therapists/parent-booking';
import { parentCancelTracked } from '@/lib/therapists/parent-cancel';
import { CancelRateError,clientIp,takeCancelBudget } from '@/lib/booking/cancel-rate';
import { readBoundedBody } from '@/lib/http/read-body';
import { isTherapistTime,therapistTimeInfo,submitTherapistTimeRequest,therapistTimeStatus } from '@/lib/therapists/therapist-time';
export const dynamic='force-dynamic';
export const maxDuration=60;
const reply=(b:unknown,s=200)=>NextResponse.json(b,{status:s,headers:{'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}});
const capability=z.object({id:z.string().uuid(),token:z.string().regex(/^[a-f0-9]{64}$/)});
type Ctx={params:{slug:string}};
export async function GET(_req:NextRequest,{params}:Ctx){
 try{
  const p=await bookingProfile(params.slug);
  return reply(isTherapistTime(p)?await therapistTimeInfo(params.slug):await publicBookingSlots(params.slug));
 }catch(e){return reply({error:e instanceof BookingError?e.message:'unavailable'},e instanceof BookingError&&e.status===404?404:503);}
}
export async function POST(req:NextRequest,{params}:Ctx){
 if(req.headers.get('origin')!==req.nextUrl.origin)return reply({error:'forbidden'},403);
 try{
  const raw=await readBoundedBody(req,4096);if(raw===null)return reply({error:'invalid_request'},413);
  const b=JSON.parse(raw),c=capability.parse(b);
  if(b.action==='cancel'){
   // Parent cancels from the tracking page; the tracking token opens only its own record. A confirm echoes the preview's start.
   const preview=b.preview===true,start=preview?undefined:z.string().datetime({offset:true}).max(40).parse(b.start);
   try{await takeCancelBudget(clientIp(req));}catch(e){return reply({error:e instanceof CancelRateError?e.code:'unavailable'},e instanceof CancelRateError?e.status:503);}
   return reply(await parentCancelTracked(c.id,c.token,preview,start));
  }
  if(b.action==='status'){
   // Slot requests and therapist-set requests live in different tables; the
   // capability token only opens the record it was issued for.
   try{return reply(await bookingStatus(c.id,c.token));}
   catch(e){if(!(e instanceof BookingError&&e.status===404))throw e;}
   return reply(await therapistTimeStatus(c.id,c.token));
  }
  const profile=await bookingProfile(params.slug); // 404 for unknown/disabled therapists before any write
  if(b.action!=='request')return reply({error:'invalid_request'},400);
  const fields=treatmentSchema.pick({patient:true,contact:true,phone:true,national_id:true,consent:true,website:true}).parse({
   patient:b.patient,contact:b.contact,phone:b.phone,national_id:b.national_id,consent:b.consent,website:b.website});
  const ip=req.ip||req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()||'unknown';
  if(isTherapistTime(profile)){
   const note=z.string().trim().max(300).parse(b.note??''),service=z.string().regex(/^[a-z0-9_-]{1,30}$/).optional().parse(b.service||undefined);
   return reply(await submitTherapistTimeRequest({...c,...fields,note,service},ip,params.slug));
  }
  const start=z.string().datetime().parse(b.start);
  return reply(await submitBooking({...c,...fields,start},ip,params.slug));
 }catch(e){return reply({error:e instanceof BookingError?e.message:e instanceof z.ZodError||e instanceof SyntaxError?'invalid_request':'unavailable'},e instanceof BookingError?e.status:e instanceof z.ZodError||e instanceof SyntaxError?400:503);}
}
