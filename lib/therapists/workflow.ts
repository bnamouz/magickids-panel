import { getSupabaseAdmin } from '@/lib/supabase';
import { emailOnce } from './mail';
import { matchingTherapists, portalLink } from './server';
import { syncTreatment } from './calendar';
import { notifyOnce } from '@/lib/moxo/notification';
import { cancelUrlOrNull } from '@/lib/booking/cancel-tokens';
import { cancelBlock } from '@/lib/booking/cancel-copy';
import type { Therapist } from './schema';
import { therapistPortalLink } from './portal-link';
import { recoverParentCancelEmails } from './parent-cancel';
export { therapistPortalLink };
export async function notifyAssignment(id:string,t:Therapist){
 if(!t.active||Date.parse(t.token_expires_at)<=Date.now())return 'expired';
 // Therapists with a personal booking page get the link to that portal.
 const link=await therapistPortalLink(t);
 return emailOnce(`treatment-assigned:${id}:${t.id}:${t.token_version}`,t.email,'פנייה לטיפול ממתינה לתיאום — ילדי הקסם',`שלום ${t.name},\nפנייה הוקצתה לך במכון ילדי הקסם. בקישור האישי ניתן לצפות בפרטי הקשר, לעדכן שעות עבודה ולבחור מועד לאחר תיאום עם ההורים.\n${link}\nהקישור אישי, אין להעבירו לאחרים.`);
}
export async function autoAssign(id:string){
 const db=getSupabaseAdmin(),r=await db.from('treatment_requests').select('id,treatment,therapist_id,status').eq('id',id).maybeSingle();
 if(r.error||!r.data||!['pending','contacted'].includes(r.data.status))return 'unchanged';
 if(r.data.therapist_id)return 'assigned';
 const matches=await matchingTherapists(r.data.treatment);if(matches.length!==1)return 'needs_staff';
 const t=matches[0].profile;
 const saved=await db.from('treatment_requests').update({therapist_id:t.id,therapist:t.name,updated_at:new Date().toISOString()}).eq('id',id).is('therapist_id',null).in('status',['pending','contacted']).select('id').maybeSingle();
 if(saved.error||!saved.data)return 'unchanged';
 return notifyAssignment(id,t);
}
export async function scheduleTreatment(id:string,therapistId:string,start:string,staffId:string|null){
 const db=getSupabaseAdmin();
 const r=await db.rpc('schedule_assigned_treatment',{p_id:id,p_therapist:therapistId,p_start:start,p_staff:staffId});
 if(r.error)throw new Error('unavailable');if(r.data!=='scheduled')throw new Error(r.data);
 return {saved:true,calendar:await syncTreatment(id)};
}
export async function closeTreatment(id:string,therapistId?:string){
 let q=getSupabaseAdmin().from('treatment_requests').update({status:'closed',calendar_sync:'pending',updated_at:new Date().toISOString()}).eq('id',id).neq('calendar_sync','syncing');
 if(therapistId)q=q.eq('therapist_id',therapistId);
 const r=await q.select('id').maybeSingle();if(r.error||!r.data)throw new Error('syncing');
 return {saved:true,calendar:await syncTreatment(id)};
}
export async function runTreatmentWorker(){
 const db=getSupabaseAdmin();const pending=await db.from('treatment_requests').select('id,therapist_id').in('status',['pending','contacted']).order('updated_at').limit(5);if(pending.error)throw new Error('unavailable');
 for(const r of pending.data??[]){if(!r.therapist_id){await autoAssign(r.id).catch(()=>null);}else{const t=await db.from('therapists').select('*').eq('id',r.therapist_id).maybeSingle();if(t.data)await notifyAssignment(r.id,t.data);}await db.from('treatment_requests').update({updated_at:new Date().toISOString()}).eq('id',r.id);}
 await db.from('treatment_requests').update({calendar_sync:'failed'}).eq('calendar_sync','syncing').lt('calendar_sync_started_at',new Date(Date.now()-10*60000).toISOString());
 const sync=await db.from('treatment_requests').select('id').in('calendar_sync',['pending','failed']).limit(5);for(const r of sync.data??[])await syncTreatment(r.id);
 // Payment step: release held times whose deadline passed (dynamic import: payment-step depends on this module's siblings).
 if(process.env.TREATMENT_PAYMENT_STEP_ENABLED==='1')await import('./payment-step').then(m=>m.expireHolds()).catch(()=>0);
 const now=Date.now(),due=await db.from('treatment_requests').select('*').eq('status','scheduled').not('therapist_id','is',null).gt('scheduled_at',new Date(now+60*60000).toISOString()).lte('scheduled_at',new Date(now+120*60000).toISOString()).limit(200);
 let accepted=0;
 for(const r of due.data??[]){
  const current=await db.from('treatment_requests').select('status,scheduled_at,therapist_id,calendar_sync').eq('id',r.id).single();if(current.data?.status!=='scheduled'||current.data.scheduled_at!==r.scheduled_at||current.data.therapist_id!==r.therapist_id)continue;
  // A time that still waits for the parent's payment choice is not a confirmed appointment: no reminder.
  if(current.data.calendar_sync==='held')continue;
  const when=new Intl.DateTimeFormat('he-IL',{timeZone:'Asia/Jerusalem',dateStyle:'short',timeStyle:'short'}).format(new Date(r.scheduled_at));
  if(r.reminder_consent){const message=r.language==='ar'?`تذكير بموعدكم في معهد أطفال السحر بتاريخ ${when} (توقيت إسرائيل). للتغيير اتصلوا بالمعهد.`:r.language==='en'?`Reminder: your Magic Kids Institute appointment is on ${when} (Israel time). Contact the institute for changes.`:`תזכורת: נקבע לכם טיפול במכון ילדי הקסם בתאריך ${when} (שעון ישראל). לשינויים פנו למכון.`;
   // Personal cancellation link (same text as the time-set message), only for an assigned therapist.
   const lang=r.language==='ar'||r.language==='en'?r.language:'he',link=r.therapist_id?cancelUrlOrNull('treatment',r.id,lang):null;
   const text=link?message+'\n'+cancelBlock(link,lang):message;
   if(await notifyOnce(`treatment-parent:${r.id}:${r.scheduled_at}`,r.phone,text)==='accepted')accepted++;}
  const t=await db.from('therapists').select('*').eq('id',r.therapist_id).maybeSingle();if(t.data){if(await emailOnce(`treatment-reminder:${r.id}:${r.scheduled_at}:${r.therapist_id}`,t.data.email,'תזכורת לטיפול במכון ילדי הקסם',`תזכורת לטיפול בתאריך ${when} (שעון ישראל). פרטי הטיפול בקישור האישי שלך: ${portalLink(t.data)}`)==='accepted')accepted++;}
 }
 // Therapist emails for parent cancellations whose send never started (crash or provider/database outage).
 await recoverParentCancelEmails().catch(()=>null);
 await db.from('treatment_worker_state').upsert({id:true,last_run:new Date().toISOString()});return {processed:pending.data?.length??0,accepted};
}
