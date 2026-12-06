'use client';
// Additions to the therapist's diary: room and price of a new appointment, the state of the
// parent's payment step, "the session is finished", follow-up sessions and room occupancy.
// Everything here is shown only when the server reports the feature as switched on.
import { useState } from 'react';
import { bookingDate, bookingTime } from './booking-ui';

export type Room = { key: string; label: string };
export type Features = { series: boolean; payment_step: boolean; card: boolean };
export type Payment = {
  status: 'awaiting' | 'confirmed' | 'released' | 'void'; method: 'cash' | 'card' | null; share: 'full' | 'deposit' | null;
  price: number; deposit: number; paid: number; balance: number; deadline: string;
  completed: boolean; cash_received: boolean; balance_requested: boolean; review: boolean; manual: boolean;
};
type Call = (body: Record<string, unknown>) => Promise<any>;
type Act = (fn: () => Promise<void>) => Promise<void>;
type Slot = { start: string; end: string; duration: number };
const stamp = (s: string) => `${bookingDate(s)} · ${bookingTime(s)}`;

/** Room (and, when the service has no published price, the price) inside a scheduling form. */
export function BookingFields({ rooms, features, listedPrice, room, busy }: { rooms: Room[]; features: Features; listedPrice: number | null; room?: string | null; busy: boolean }) {
  if (!features.series) return null;
  return <>
    <label>חדר<select name="room" required defaultValue={room ?? ''} disabled={busy}><option value="">בחירת חדר</option>
      {rooms.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}</select></label>
    {features.payment_step && (listedPrice
      ? <p className="rb-small">מחיר המפגש לפי המחירון: <bdi>{listedPrice} ₪</bdi>. ההורים יבחרו אמצעי תשלום בהודעה שתישלח אליהם.</p>
      : <label>מחיר המפגש (₪)<input name="price" inputMode="numeric" pattern="[0-9]{1,4}" required dir="ltr" disabled={busy} placeholder="לדוגמה 300" /></label>)}
  </>;
}
/** What the therapist is told after a time was saved. */
export function scheduledText(first: string, d: { status?: string; whatsapp?: string }, therapistTime: boolean) {
  if (d.status === 'awaiting_payment') return d.whatsapp === 'accepted'
    ? 'המועד נשמר. נשלחה להורים הודעת WhatsApp לבחירת אמצעי תשלום; התור יירשם ביומן לאחר שיבחרו.'
    : 'המועד נשמר, אך הודעת ה-WhatsApp להורים לא אושרה על ידי הספק. אפשר לשלוח אותה שוב מהרשימה או לעדכן את ההורים ידנית.';
  return `הפנייה נקבעה כתור ונרשמה ביומן של ${first}. ` + (d.whatsapp === 'accepted' ? 'נשלחה להורה הודעת WhatsApp עם המועד.'
    : therapistTime ? 'הודעת ה-WhatsApp להורה לא אושרה על ידי הספק — יש לעדכן את ההורה ידנית.' : 'אין צורך בפנייה חדשה.');
}

const messageState: Record<string, string> = { accepted: 'הודעת התשלום נשלחה להורים', failed: 'הודעת התשלום לא נשלחה', unknown: 'לא ידוע אם הודעת התשלום התקבלה',
  none: 'הודעת התשלום טרם נשלחה', pending: 'הודעת התשלום בשליחה', sending: 'הודעת התשלום בשליחה', not_configured: 'שליחת WhatsApp אינה מוגדרת' };

/** One line on the payment state of an appointment. */
export function paymentText(p: Payment) {
  if (p.review) return 'תשלום בכרטיס אשראי נמצא בבדיקת צוות המכון';
  if (p.status === 'awaiting') return `ההורים יכולים לבחור אמצעי תשלום עד ${stamp(p.deadline)}. אם לא יבחרו, התור יבוטל ותישלח אליך הודעה במייל.`;
  if (p.status !== 'confirmed') return '';
  if (p.manual) return `תשלום: סוכם מול צוות המכון · ${p.price} ₪` + (p.cash_received ? ' · התקבל במזומן' : '');
  if (p.method === 'cash') return `תשלום: ${p.price} ₪ במזומן` + (p.cash_received ? ' · התקבל' : p.completed ? ' · טרם סומן שהתקבל' : ' במפגש');
  if (p.cash_received) return `תשלום: מקדמה ${p.paid} ₪ בכרטיס אשראי · היתרה התקבלה במזומן`;
  if (p.balance <= 0) return `תשלום: ${p.paid} ₪ שולמו בכרטיס אשראי`;
  return `תשלום: מקדמה ${p.paid} ₪ בכרטיס אשראי · יתרה ${p.balance} ₪` + (p.balance_requested ? ' · נשלח קישור לתשלום היתרה' : p.completed ? '' : ' לאחר המפגש');
}

/** Payment line and actions of one request row. */
export function PaymentPanel({ row, features, staff, busy, act, call, load, setMessage }: {
  row: any; features: Features; staff: boolean; busy: boolean; act: Act; call: Call; load: () => Promise<void>; setMessage: (s: string) => void }) {
  const [finishing, setFinishing] = useState(false), [cash, setCash] = useState(false);
  const p: Payment | null = row.payment ?? null;
  if (!features.series) return null;
  const room = row.room_label as string | undefined;
  const awaiting = p?.status === 'awaiting' && row.status === 'scheduled';
  const started = row.status === 'scheduled' && row.scheduled_at && Date.parse(row.scheduled_at) <= Date.now();
  const openBalance = !!p && p.status === 'confirmed' && !p.cash_received && p.balance > 0;
  const text = p ? paymentText(p) : '';
  return <div className="rb-payment">
    {room && row.status === 'scheduled' && <p className="rb-small">חדר: {room}</p>}
    {text && <p className={'rb-pay-line' + (awaiting || p?.review ? ' waiting' : '')}>{text}</p>}
    {awaiting && row.payment_message && <p className="rb-small">{messageState[row.payment_message] ?? messageState.unknown}.</p>}
    <div className="rb-actions">
      {awaiting && ['failed', 'none'].includes(row.payment_message) && <button disabled={busy} onClick={() => void act(async () => {
        const d = await call({ action: 'resend_payment_step', requestId: row.id }); await load();
        setMessage(d.whatsapp === 'accepted' ? 'הודעת התשלום נשלחה להורים.' : 'הודעת התשלום לא אושרה על ידי הספק. יש לעדכן את ההורים ידנית.');
      })}>שליחת הודעת התשלום שוב</button>}
      {awaiting && staff && <button disabled={busy} onClick={() => { if (!confirm('לאשר את התור בלי בחירת ההורים? התור יירשם ביומן ותישלח להורים הודעת אישור.')) return; void act(async () => {
        await call({ action: 'confirm_plan', requestId: row.id }); await load(); setMessage('התור אושר על ידי הצוות ונרשם ביומן.');
      }); }}>אישור התור על ידי הצוות</button>}
      {started && !awaiting && !finishing && <button className="rb-primary" disabled={busy} onClick={() => { setCash(false); setFinishing(true); }}>הטיפול הסתיים</button>}
    </div>
    {finishing && <div className="rb-confirm"><p>לסמן שהמפגש של {row.patient_name} הסתיים? {openBalance && p!.method === 'card' && features.card
      ? `אם לא יסומן תשלום במזומן, יישלח להורים קישור לתשלום היתרה (${p!.balance} ₪) בכרטיס אשראי.` : ''}</p>
      {openBalance && <label className="rb-check"><input type="checkbox" checked={cash} disabled={busy} onChange={e => setCash(e.target.checked)} />
        {p!.method === 'card' ? `היתרה (${p!.balance} ₪) שולמה במזומן` : `התשלום (${p!.price} ₪) התקבל במזומן`}</label>}
      <button className="rb-primary" disabled={busy} onClick={() => void act(async () => {
        const d = await call({ action: 'complete_session', requestId: row.id, cash: openBalance && cash }); setFinishing(false); await load();
        setMessage('המפגש סומן כהסתיים' + (d.calendar === 'updated' ? ' ועודכן ביומן המכון. ' : '. ') + (d.balance === 'accepted' ? 'נשלח להורים קישור לתשלום היתרה.'
          : d.balance && d.balance !== 'none' ? 'הודעת היתרה לא אושרה על ידי הספק; יש לעדכן את ההורים ידנית.' : ''));
      })}>כן, המפגש הסתיים</button><button disabled={busy} onClick={() => setFinishing(false)}>חזרה</button></div>}
  </div>;
}

/** "Schedule a follow-up session" for a patient who already has an appointment or a finished session. */
export function FollowupBooking({ row, rooms, features, pricing, busy, act, call, load, setMessage, first }: {
  row: any; rooms: Room[]; features: Features; pricing: { key: string; label: string; price: number | null; duration: number | null }[];
  busy: boolean; act: Act; call: Call; load: () => Promise<void>; setMessage: (s: string) => void; first: string }) {
  const [open, setOpen] = useState(false), [slots, setSlots] = useState<Slot[] | null>(null), [service, setService] = useState('');
  if (!features.series) return null;
  const listed = pricing.filter(p => p.key);
  const chosen = listed.find(p => p.key === service);
  const price = chosen ? chosen.price : (row.listed_price as number | null);
  const fetchSlots = (key: string) => act(async () => { const d = await call({ action: 'referral_slots', requestId: row.id, followup: true, service: key || undefined }); setSlots(d.slots); });
  if (!open) return <button disabled={busy} onClick={() => { setOpen(true); setService(''); void fetchSlots(''); }}>קביעת פגישת המשך</button>;
  return <form className="rb-referral-booking rb-followup" onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget); void act(async () => {
    const d = await call({ action: 'followup', requestId: row.id, start: f.get('start'), room: f.get('room'), price: f.get('price') ?? undefined,
      service: service || undefined, confirmed: f.get('confirmed') === 'on' });
    setOpen(false); setSlots(null); await load(); setMessage('פגישת המשך: ' + scheduledText(first, d, true));
  }); }}>
    <h4>פגישת המשך ל{row.patient_name}</h4>
    {listed.length > 1 && <label>סוג המפגש<select value={service} disabled={busy} onChange={e => { setService(e.target.value); void fetchSlots(e.target.value); }}>
      <option value="">כמו במפגש הקודם</option>{listed.map(p => <option key={p.key} value={p.key}>{p.label}{p.price ? ` — ${p.price} ₪` : ''}</option>)}</select></label>}
    <label>מועד המפגש<select required name="start" defaultValue="" disabled={busy || !slots}><option value="">{slots ? 'בחירת שעה פנויה' : 'טוען שעות פנויות…'}</option>
      {(slots ?? []).map(s => <option key={s.start} value={s.start}>{bookingDate(s.start)} · {bookingTime(s.start)}–{bookingTime(s.end)} · {s.duration} דקות</option>)}</select></label>
    {slots && !slots.length && <p className="rb-small">אין שעות פנויות כעת. ניתן לבדוק זמינות מאוחר יותר.</p>}
    <BookingFields rooms={rooms} features={features} listedPrice={price ?? null} room={row.room} busy={busy} />
    <label className="rb-check"><input name="confirmed" type="checkbox" required disabled={busy} />המועד מתאים לי ותואם את רצף הטיפול</label>
    <div className="rb-actions"><button className="rb-primary" disabled={busy || !slots?.length}>קביעת פגישת ההמשך</button>
      <button type="button" disabled={busy} onClick={() => { setOpen(false); setSlots(null); }}>ביטול</button></div>
  </form>;
}

/** Room occupancy of the coming four weeks: time and room of every treatment, never a name. */
export function RoomOccupancy({ call, act, busy }: { call: Call; act: Act; busy: boolean }) {
  const [data, setData] = useState<{ rooms: Room[]; busy: { start: string; end: string; room: string | null; mine: boolean }[] } | null>(null);
  const [room, setRoom] = useState('');
  const load = () => act(async () => setData(await call({ action: 'occupancy' })));
  if (!data) return <section className="rb-card"><h2>תפוסת חדרים</h2>
    <p className="rb-small">התצוגה מראה מתי כל חדר תפוס בארבעת השבועות הקרובים. לא מוצגים שמות של מטופלים או של מטפלים אחרים.</p>
    <button className="rb-primary" disabled={busy} onClick={() => void load()}>הצגת תפוסת החדרים</button></section>;
  const label = (key: string | null) => data.rooms.find(r => r.key === key)?.label ?? 'חדר לא צוין';
  const rows = data.busy.filter(b => Date.parse(b.end) > Date.now() && (!room || b.room === room));
  const days = new Map<string, typeof rows>();
  for (const b of rows) { const d = bookingDate(b.start); days.set(d, [...(days.get(d) ?? []), b]); }
  return <section className="rb-card"><h2>תפוסת חדרים</h2>
    <p className="rb-small">טיפולים שנקבעו בארבעת השבועות הקרובים, לפי שעה וחדר. לא מוצגים שמות של מטופלים או של מטפלים אחרים. תורי הרופא אינם כלולים בתצוגה.</p>
    <div className="rb-actions"><label>חדר<select value={room} onChange={e => setRoom(e.target.value)}><option value="">כל החדרים</option>
      {data.rooms.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}</select></label>
      <button disabled={busy} onClick={() => void load()}>רענון התפוסה</button></div>
    {!rows.length && <p className="rb-empty">אין טיפולים שנקבעו בתקופה זו{room ? ' בחדר שנבחר' : ''}.</p>}
    {[...days.entries()].map(([day, list]) => <div className="rb-occupancy-day" key={day}><h3>{day}</h3><ul>
      {list.map((b, i) => <li key={i} className={b.mine ? 'mine' : ''}><bdi>{bookingTime(b.start)}–{bookingTime(b.end)}</bdi><span>{label(b.room)}</span>
        <span className="rb-occupancy-who">{b.mine ? 'תור שלי' : 'תפוס'}</span></li>)}</ul></div>)}
  </section>;
}
