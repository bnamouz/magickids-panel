'use client';
import {useEffect,useRef,useState} from 'react';
import {bookingDate,bookingTime,bookingMessages,statusLabel} from './booking-ui';
import {validateRequestAvailability,RANA_REQUEST_AVAILABILITY,type RequestAvailability} from '@/lib/therapists/request-slots';
import AppointmentEditor,{appointmentErrors,appointmentResultText,type AppointmentResult} from './AppointmentEditor';
import TreatmentChangeHistory, {isParentCancellation} from './TreatmentChangeHistory';
import {staffCancelLabels} from '@/lib/booking/cancellation-copy';
import './booking.css';
const fmt=(v:number)=>`${String(Math.floor(v/60)).padStart(2,'0')}:${String(v%60).padStart(2,'0')}`;
const min=(s:string)=>/^([01]\d|2[0-3]):[0-5]\d$/.test(s)?Number(s.slice(0,2))*60+Number(s.slice(3)):NaN;
export default function RanaBookingManager({admin=false,slug='rana',therapistLink=''}:{admin?:boolean;slug?:string;therapistLink?:string}){
 const proof=useRef({id:'',token:''}),lock=useRef(false),hoursForm=useRef<HTMLFormElement>(null),resultLine=useRef<HTMLParagraphElement>(null);
 const [data,setData]=useState<any>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('טוען…'),[tab,setTab]=useState('requests'),[availability,setAvailability]=useState<RequestAvailability>(RANA_REQUEST_AVAILABILITY),[closed,setClosed]=useState(''),[confirmation,setConfirmation]=useState<{id:string;action:string}|null>(null);
 const first=(data?.name||'המטפל/ת').split(' ')[0];
 const therapistTime=data?.booking_mode==='therapist_time';
 const [referralSlots,setReferralSlots]=useState<{id:string;slots:{start:string;end:string;duration:number}[]}|null>(null);
 async function call(body:any,editor=false){
  const r=await fetch(`/api/therapist/${encodeURIComponent(slug)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...(!admin?proof.current:{}),...body})})
   .catch(()=>{throw new Error('אין חיבור למערכת. רענני את הרשימה לפני ניסיון נוסף.');});
  const d=await r.json().catch(()=>null);
  if(!r.ok||!d)throw new Error((editor&&appointmentErrors[d?.error])||bookingMessages[d?.error]||'לא ניתן להשלים כרגע. רענני את הרשימה לפני ניסיון נוסף.');return d;
 }
 async function load(){const d=await call({action:'read'});setData(d);setAvailability(d.availability);setReferralSlots(null);}
 useEffect(()=>{const p=new URLSearchParams(location.hash.slice(1));proof.current={id:p.get('id')||'',token:p.get('token')||''};void load().then(()=>setMessage('')).catch(e=>setMessage(e.message));},[]);
 async function act(fn:()=>Promise<void>){if(lock.current)return;lock.current=true;setBusy(true);setMessage('');try{await fn();}catch(e){setMessage(e instanceof Error?e.message:'לא ניתן להשלים');}finally{lock.current=false;setBusy(false);}}
 async function decide(id:string,action:string){setConfirmation(null);const r=await call({action,requestId:id});await load();setMessage(statusLabel[r.status]||'הפעולה הושלמה.');}
 async function changeDone(requestId:string,result:AppointmentResult,start?:string){
  const outcome=appointmentResultText(result);
  setData((prev:any)=>({
   ...prev,
   referrals:prev.referrals.flatMap((row:any)=>{
    if(row.id!==requestId)return [row];
    if(result.status==='removed')return [];
    return [{...row,status:result.status==='cancelled'?'contacted':'scheduled',scheduled_at:start??null,calendar_sync:result.calendar}];
   }),
  }));
  setMessage(outcome);
  requestAnimationFrame(()=>resultLine.current?.focus());
  if(lock.current)return;
  lock.current=true;
  setBusy(true);
  try{await load();}catch{setMessage(`${outcome} הרשימה לא התרעננה. רענני אותה לפני פעולה נוספת.`);}finally{lock.current=false;setBusy(false);}
 }
 function changeRows(remove?:number){
  if(!hoursForm.current)return;
  const f=new FormData(hoursForm.current);
  const windows=availability.windows.map((_,i)=>({day:Number(f.get(`day${i}`)),start:min(String(f.get(`start${i}`))),end:min(String(f.get(`end${i}`))),duration:Number(f.get(`duration${i}`))})).filter((_,i)=>i!==remove);
  if(windows.some(w=>!Number.isFinite(w.start)||!Number.isFinite(w.end))){setMessage(bookingMessages.invalid_availability);return;}
  if(remove===undefined)windows.push({day:5,start:510,end:810,duration:60});
  setAvailability({...availability,windows});
 }
 const rows=data?.requests||[];
 const referrals=(data?.referrals||[]).filter((r:any)=>r.status!=='closed');
 const pendingReferral=(r:any)=>['pending','contacted'].includes(r.status)||(r.status==='scheduled'&&r.calendar_sync!=='synced');
 function referralRow(r:any){return <article className="rb-request" key={'referral-'+r.id} data-referral={r.id}><div><p className="rb-eyebrow">{r.from_parent_page?`בקשה מעמוד ההורים של ${first} · המועד נקבע על ידך`:'פנייה מהטופס הכללי'}</p><h3>{r.patient_name}</h3><p>ת.ז. הילד/ה: <bdi>{r.national_id??"לא נמסרה"}</bdi></p><p>איש קשר: {r.contact_name} · <a dir="ltr" href={'tel:'+r.phone}>{r.phone}</a></p>
 {r.status==='scheduled'?<p>{bookingDate(r.scheduled_at)} · <bdi>{bookingTime(r.scheduled_at)}</bdi> · {r.duration_minutes} דקות</p>:<p>העדפות המשפחה: {r.availability||'לא צוינו'}</p>}
 <span className={'rb-badge '+(pendingReferral(r)?'pending':'')}>{r.status==='closed'?'הפנייה נסגרה':r.status==='scheduled'?(r.calendar_sync==='synced'?'התור אושר ונרשם ביומן':'ממתינה להשלמת הרישום ביומן'):(therapistTime?`ממתינה לקביעת מועד על ידי ${first}`:`ממתינה לתיאום ולאישור ${first} · טרם נבחר מועד`)}</span></div>
 {r.status!=='scheduled'&&isParentCancellation(r.changes?.[0])&&<span className="rb-badge cancelled">{staffCancelLabels.cancelledByParent}</span>}
 {['pending','contacted'].includes(r.status)&&<div className="rb-referral-booking"><p className="rb-small">{therapistTime?'ההורה השאיר פרטים והעדפות בלבד. בחרי מועד מהשעות הפנויות שלך; לאחר הרישום ביומן תישלח להורה הודעת WhatsApp אוטומטית מהמספר של המכון עם המועד, המחיר והכתובת.':'ההורה שלח פנייה ללא בחירת שעה. יש לתאם איתו מועד ורק אז לאשר כאן.'}</p>{referralSlots?.id!==r.id?<button disabled={busy} onClick={()=>void act(async()=>{const d=await call({action:'referral_slots',requestId:r.id});setReferralSlots({id:r.id,slots:d.slots});})}>הצגת שעות פנויות לתיאום{r.duration_minutes?` (${r.duration_minutes} דקות)`:''}</button>:<form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void act(async()=>{const d=await call({action:'schedule_referral',requestId:r.id,start:f.get('start'),confirmed:f.get('confirmed')==='on'});await load();setMessage(`הפנייה נקבעה כתור ונרשמה ביומן של ${first}. `+(d.whatsapp==='accepted'?'נשלחה להורה הודעת WhatsApp עם המועד.':therapistTime?'הודעת ה-WhatsApp להורה לא אושרה על ידי הספק — יש לעדכן את ההורה ידנית.':'אין צורך בפנייה חדשה.'));});}}><label>{therapistTime?'המועד שנקבע למפגש':'מועד שתואם עם ההורה'}<select required name="start" defaultValue="" disabled={busy}><option value="">בחירת שעה פנויה</option>{referralSlots!.slots.map(s=><option key={s.start} value={s.start}>{bookingDate(s.start)} · {bookingTime(s.start)}–{bookingTime(s.end)} · {s.duration} דקות</option>)}</select></label>{!referralSlots!.slots.length&&<p className="rb-small">אין שעות פנויות כעת. ניתן לבדוק זמינות מאוחר יותר.</p>}<label className="rb-check"><input name="confirmed" type="checkbox" required disabled={busy}/>{therapistTime?'בדקתי את ההעדפות של המשפחה והמועד מתאים לי':'תיאמתי את המועד עם ההורה'}</label><button className="rb-primary" disabled={busy||!referralSlots!.slots.length}>אישור הפנייה ורישום ביומן</button></form>}</div>}
 {r.status==='scheduled'&&r.calendar_sync!=='synced'&&<button disabled={busy} onClick={()=>void act(async()=>{await call({action:'schedule_referral',requestId:r.id,start:r.scheduled_at,confirmed:true});await load();setMessage(`התור נרשם ביומן של ${first}.`);})}>השלמת רישום הפנייה ביומן</button>}
 <AppointmentEditor variant="diary" requestId={r.id} patientName={r.patient_name} scheduledAt={r.scheduled_at}
  scheduled={r.status==='scheduled'} disabled={busy} call={body=>call(body,true)}
  loadSlots={async()=>{const d=await call({action:'referral_slots',requestId:r.id},true);return d.slots;}}
  onDone={(result,action)=>void changeDone(r.id,result,action.action==='reschedule'?action.start:undefined)}/>
 <TreatmentChangeHistory variant="diary" changes={r.changes}/>
 </article>;}
 function row(r:any){return <article className="rb-request" key={r.id}><div><h3>{r.patient_name}</h3><p>ת.ז. הילד/ה: <bdi>{r.national_id??"לא נמסרה"}</bdi></p><p>איש קשר: {r.contact_name} · <a dir="ltr" href={'tel:'+r.phone}>{r.phone}</a></p><p>{bookingDate(r.starts_at)} · <bdi>{bookingTime(r.starts_at)}–{bookingTime(r.ends_at)}</bdi> · {r.duration} דקות</p><span className={'rb-badge '+r.status}>{r.status==='cancelled'&&r.cancelled_by==='parent'?staffCancelLabels.cancelledByParent:statusLabel[r.status]}</span>{r.last_error&&<p className="rb-small">נדרש טיפול: הרישום או הביטול ביומן לא הושלמו.</p>}</div><div className="rb-actions">
  {['pending','syncing'].includes(r.status)&&<button className="rb-primary" disabled={busy} onClick={()=>void act(()=>decide(r.id,'approve'))}>{r.status==='syncing'?'השלמת אישור ביומן':'אישור ורישום ביומן'}</button>}
  {r.status==='pending'&&<button disabled={busy} onClick={()=>setConfirmation({id:r.id,action:'reject'})}>דחיית הבקשה</button>}
  {['confirmed','syncing','cancelling'].includes(r.status)&&<button disabled={busy} onClick={()=>setConfirmation({id:r.id,action:'cancel'})}>{r.status==='cancelling'?'השלמת ביטול':'ביטול התור'}</button>}
 </div>{confirmation?.id===r.id&&<div className="rb-confirm"><p>{confirmation?.action==='reject'?'לדחות את הבקשה ולשחרר את השעה?':`לבטל את התור ולהסיר את האירוע מהיומן של ${first}?`} {bookingDate(r.starts_at)} · {bookingTime(r.starts_at)}. לא תישלח הודעה אוטומטית להורה.</p><button disabled={busy} onClick={()=>{const action=confirmation?.action;if(action)void act(()=>decide(r.id,action));}}>כן, לבצע</button><button disabled={busy} onClick={()=>setConfirmation(null)}>חזרה</button></div>}</article>;}
 return <main className="rana-booking" dir="rtl"><header className="rb-brand"><strong>ילדי הקסם · היומן של {first}</strong><a href={`/therapy/${slug}`} target="_blank" rel="noreferrer">עמוד ההורים</a></header><section className="rb-intro"><p className="rb-eyebrow">{admin?'ניהול צוות מורשה':'פורטל אישי למטפלת'}</p><h1>בקשות תור ל{first}</h1><p>{therapistTime?`ההורים משאירים פרטים בלבד; את המועד קובעת ${first} כאן. ההורה מקבל הודעת WhatsApp אוטומטית לאחר הרישום ביומן Google.`:'הבקשות נשמרות במערכת. אישור סופי ניתן רק אחרי יצירת האירוע ביומן Google.'}{therapistTime&&data?.pricing?.length?` מחיר מפורסם: ${data.pricing.map((p:any)=>`${p.label} — ${p.price} ₪ ${p.note??''}`).join('; ')}.`:''}</p></section>
 <p ref={resultLine} role="status" tabIndex={-1} className={message?'rb-notice':'sr-only'}>{message}</p><div className="rb-actions"><button disabled={busy||!data} aria-pressed={tab==='requests'} onClick={()=>setTab('requests')}>בקשות ותורים</button><button disabled={busy||!data} aria-pressed={tab==='hours'} onClick={()=>setTab('hours')}>זמינות וחופשות</button><button disabled={busy} onClick={()=>void act(load)}>רענון</button></div>
 {data&&tab==='requests'&&<><section className="rb-card"><h2>ממתינות לטיפול ({rows.filter((r:any)=>['pending','syncing','cancelling'].includes(r.status)).length+referrals.filter(pendingReferral).length})</h2>{referrals.filter(pendingReferral).map(referralRow)}{rows.filter((r:any)=>['pending','syncing','cancelling'].includes(r.status)).map(row)}{!rows.some((r:any)=>['pending','syncing','cancelling'].includes(r.status))&&!referrals.some(pendingReferral)&&<p className="rb-empty">אין בקשות שממתינות לטיפול כעת.</p>}</section><section className="rb-card"><h2>תורים מאושרים והיסטוריה</h2>{rows.filter((r:any)=>!['pending','syncing','cancelling'].includes(r.status)).map(row)}{referrals.filter((r:any)=>!pendingReferral(r)).map(referralRow)}{!rows.length&&!referrals.length&&<p className="rb-small">תורים שטופלו יופיעו כאן.</p>}</section></>}
 {data&&tab==='hours'&&<section className="rb-card"><h2>שעות קבלת קהל</h2><p className="rb-small">כל טווח מחולק למפגשים רצופים. שינוי שעות אינו מבטל תור מאושר; בקשות ממתינות נבדקות שוב לפני אישור.</p>
 <form ref={hoursForm} onSubmit={e=>{e.preventDefault();const form=e.currentTarget;void act(async()=>{const f=new FormData(form);const windows=availability.windows.map((_,i)=>({day:Number(f.get(`day${i}`)),start:min(String(f.get(`start${i}`))),end:min(String(f.get(`end${i}`))),duration:Number(f.get(`duration${i}`))}));let value;try{value=validateRequestAvailability({windows,closedDates:availability.closedDates});}catch{throw new Error(bookingMessages.invalid_availability);}await call({action:'hours',version:data.version,availability:value});await load();setMessage('הזמינות נשמרה. תורים שכבר אושרו לא השתנו.');});}}>
 <div key={data.version+':'+availability.windows.length}>{availability.windows.map((w,i)=><div className="rb-window" key={i}><label>יום<select disabled={busy} name={'day'+i} defaultValue={w.day}>{['ראשון','שני','שלישי','רביעי','חמישי','שישי','שבת'].map((d,n)=><option key={n} value={n}>{d}</option>)}</select></label><label>משעה<input disabled={busy} name={'start'+i} dir="ltr" defaultValue={fmt(w.start)} placeholder="08:30" pattern="([01][0-9]|2[0-3]):[0-5][0-9]" required/></label><label>עד שעה<input disabled={busy} name={'end'+i} dir="ltr" defaultValue={fmt(w.end)} placeholder="15:00" pattern="([01][0-9]|2[0-3]):[0-5][0-9]" required/></label><label>משך<select name={'duration'+i} defaultValue={w.duration} disabled={busy}>{[30,45,60,90].map(n=><option key={n} value={n}>{n} דקות</option>)}</select></label><button type="button" disabled={busy} onClick={()=>changeRows(i)}>הסרה</button></div>)}</div>
 <button type="button" disabled={busy||availability.windows.length>=28} onClick={()=>changeRows()}>הוספת טווח</button>
 <h3 className="rb-space">ימים ללא קבלת קהל</h3><div className="rb-actions"><label>תאריך<input type="date" value={closed} onChange={e=>setClosed(e.target.value)} disabled={busy}/></label><button type="button" disabled={busy||!closed} onClick={()=>{setAvailability({...availability,closedDates:[...new Set([...availability.closedDates,closed])]});setClosed('');}}>הוספת יום לחסימה</button></div><div className="rb-actions">{availability.closedDates.map(d=><button key={d} type="button" disabled={busy} onClick={()=>setAvailability({...availability,closedDates:availability.closedDates.filter(x=>x!==d)})}><bdi>{d}</bdi> · הסרת חסימה</button>)}</div>
 <button className="rb-primary rb-space" disabled={busy}>שמירת הזמינות</button></form></section>}
 {admin&&therapistLink&&<details className="rb-card"><summary>קישור אישי ל{first}</summary><p className="rb-small">הקישור מאפשר גישה לפרטי מטופלים ולניהול התורים של {first}. יש להעביר אותו ל{first} בלבד, בערוץ פרטי.</p><input readOnly dir="ltr" value={therapistLink} onFocus={e=>e.currentTarget.select()}/><a className="rb-button" href={therapistLink} target="_blank" rel="noreferrer">פתיחת הפורטל של {first}</a></details>}
 <footer className="rb-footer">{therapistTime?'ההורים עוקבים אחרי הבקשה בקישור האישי שלהם ומקבלים הודעת WhatsApp כשנקבע מועד. ':'בקשות שנשלחו עם בחירת שעה ניתנות למעקב בקישור האישי. '}{'בשינוי או בביטול תור של פנייה אפשר לבחור אם לשלוח הודעת WhatsApp. הסרה מרשימת הפניות אינה שולחת הודעה.'}</footer></main>;
}
