import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentStaff } from '@/lib/admin/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { notifyOnce } from '@/lib/moxo/notification';
import {getCalendarId} from '@/lib/google-calendar';
import { syncMoxoCalendar } from '@/lib/moxo/calendar';
import { REFERRAL_BUCKET } from '@/lib/moxo/referral';
import { MOXO_UPDATE_KEYS, MOXO_UPDATE_SENDERS } from '@/lib/moxo/update-templates';
export const maxDuration=60;
const schema=z.object({id:z.string().uuid(),start:z.string().datetime(),duration:z.number().int().min(15).max(120),phone_verified:z.literal(true)}).strict();
export async function POST(req:NextRequest){
 if(req.headers.get('origin')!==req.nextUrl.origin)return NextResponse.json({error:'forbidden'},{status:403});
 const staff=await getCurrentStaff();if(!staff)return NextResponse.json({error:'forbidden'},{status:403});
 try{
  const input=await req.json();
  if(input.action==='referral'){
   // The physician's referral the family attached: a short-lived link, and a record of who opened it.
   const {id}=z.object({id:z.string().uuid(),action:z.literal('referral')}).strict().parse(input),db=getSupabaseAdmin();
   const row=await db.from('moxo_requests').select('referral_path').eq('id',id).maybeSingle();
   if(row.error)return NextResponse.json({error:'unavailable'},{status:503});
   if(!row.data?.referral_path)return NextResponse.json({error:'not_found'},{status:404});
   const url=await db.storage.from(REFERRAL_BUCKET).createSignedUrl(row.data.referral_path,300);
   if(url.error)return NextResponse.json({error:'unavailable'},{status:503});
   await db.from('audit_log').insert({actor_id:staff.id,actor_type:'user',action:'moxo_referral_viewed',entity_type:'moxo_request',entity_id:id,metadata:{}});
   return NextResponse.json({url:url.data.signedUrl},{headers:{'Cache-Control':'private, no-store'}});
  }
  if(input.action==='sync_calendar'){const {id}=z.object({id:z.string().uuid(),action:z.literal('sync_calendar')}).strict().parse(input);return NextResponse.json({calendar:await syncMoxoCalendar(id)},{headers:{'Cache-Control':'no-store'}});}
  if(input.action==='message'){
   // An update about the request, written or approved by a staff member, sent once. It leaves from the institute WhatsApp
   // unless the staff member picked another number; the chosen number is checked first and never swapped for another.
   const body=z.object({id:z.string().uuid(),action:z.literal('message'),text:z.string().trim().min(2).max(1000),template:z.enum(MOXO_UPDATE_KEYS),request_id:z.string().uuid(),sender:z.enum(MOXO_UPDATE_SENDERS).default('institute')}).strict().parse(input),db=getSupabaseAdmin();
   const row=await db.from('moxo_requests').select('id,phone').eq('id',body.id).maybeSingle();
   if(row.error)return NextResponse.json({error:'unavailable'},{status:503});
   if(!row.data)return NextResponse.json({error:'not_found'},{status:404});
   if(!/^\+9725\d{8}$/.test(row.data.phone??''))return NextResponse.json({error:'not_mobile'},{status:400});
   // The same request_id never sends twice; an unclear outcome stays unclear until a person checks.
   const state=await notifyOnce(`moxo-msg:${body.request_id}`,row.data.phone,body.text,{sender:body.sender}).catch(()=>'unknown');
   if(state==='accepted'||state==='unknown')await db.from('audit_log').insert({actor_id:staff.id,actor_type:'user',action:'moxo_whatsapp_update',entity_type:'moxo_request',entity_id:row.data.id,metadata:{template:body.template,length:body.text.length,state,sender:body.sender}});
   if(state==='accepted')return NextResponse.json({sent:true},{headers:{'Cache-Control':'private, no-store'}});
   return NextResponse.json({error:state==='unknown'||state==='sending'?'send_uncertain':state==='not_configured'?'not_configured':'send_failed'},{status:502,headers:{'Cache-Control':'private, no-store'}});
  }
  const body=schema.parse(input),db=getSupabaseAdmin();
  const bound=await db.from('moxo_requests').update({google_calendar_id:getCalendarId(),google_event_id:'test'+body.id.replaceAll('-','')}).eq('id',body.id).eq('status','pending').is('google_calendar_id',null);
  if(bound.error)return NextResponse.json({error:'unavailable'},{status:503});
  const approved=await db.rpc('approve_moxo_request',{p_id:body.id,p_start:body.start,p_duration:body.duration,p_staff:staff.id});
  if(approved.error)return NextResponse.json({error:'unavailable'},{status:503});
  if(approved.data!=='approved')return NextResponse.json({error:approved.data},{status:409});
  const stored=await db.from('moxo_requests').select('*').eq('id',body.id).eq('status','approved').single();
  if(stored.error||!stored.data)return NextResponse.json({error:'unavailable'},{status:503});
  const row=stored.data;
  const when=new Intl.DateTimeFormat(row.language==='en'?'en-GB':`${row.language}-IL`,{timeZone:'Asia/Jerusalem',dateStyle:'full',timeStyle:'short'}).format(new Date(row.scheduled_at));
  const text=row.language==='ar'?`مرحبًا ${row.contact_name}، معهد أطفال السحر يؤكد موعد فحص MOXO: ${when} (توقيت إسرائيل). للاستفسار: 0544020043.`:row.language==='en'?`Hello ${row.contact_name}, Magic Kids Institute confirms your MOXO appointment: ${when} (Israel time). Questions: 0544020043.`:`שלום ${row.contact_name}, מכון ילדי הקסם מאשר את מועד מבדק MOXO: ${when} (שעון ישראל). לבירורים: 0544020043.`;
  const calendar=await syncMoxoCalendar(row.id).catch(()=>'unavailable');
  const notification=calendar==='synced'?await notifyOnce(`moxo:${row.id}`,row.phone,text).catch(()=>'unknown'):'not_sent';
  return NextResponse.json({approved:true,notification,calendar},{headers:{'Cache-Control':'no-store'}});
 }catch{return NextResponse.json({error:'invalid_request'},{status:400});}
}
