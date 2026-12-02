'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { formatPrice, ORDER_STATUSES, type DeliveryAddress, type OrderPayment, type OrderStatus } from '@/lib/store/shared';
import { AdminField, AdminNotice, AdminStoreHeading, adminButton, adminInput, adminSecondary, adminStoreApi, jsonWrite } from './admin-store-ui';

type ListOrder = {
  id: string; number: string; status: OrderStatus; payment: OrderPayment; total_agorot: number;
  name: string | null; phone: string | null; created_at: string; paid_at: string | null;
  review_reason: string | null; open_cancel_requests: number;
};
type DetailOrder = ListOrder & {
  email: string | null; note: string | null; items_agorot: number; shipping_agorot: number; address: DeliveryAddress | null;
  shipped_at?: string | null; delivered_at?: string | null; reference?: string | null; cashier_id?: string | null; extra_cashiers?: string[];
  items: { product_id: string; name: string; qty: number; unit_agorot: number; line_agorot: number }[];
};
type CancelRequest = {
  id: string; order_number: string; name: string | null; id_number: string | null; phone: string | null; reason: string | null;
  matched_order_id: string | null; created_at: string; resolved_at: string | null; resolved_note: string | null;
};
type Detail = { order: DetailOrder; cancelRequests: CancelRequest[] };
type Action = 'shipped' | 'delivered' | 'cancelled';
const labels: Record<OrderStatus, string> = {
  awaiting_payment: 'ממתינה לתשלום', paid: 'שולמה', review: 'בבדיקה', cancelled: 'בוטלה',
  shipped: 'נשלחה', delivered: 'נמסרה', expired: 'פג תוקף',
};
const paymentLabels = { pending: 'ממתין לאימות', paid: 'אומת', failed: 'לא הושלם', review: 'בבדיקה' };
const actions: Record<Action, string> = { shipped: 'סימון כנשלחה', delivered: 'סימון כנמסרה', cancelled: 'ביטול הזמנה' };
const date = (ts: string | null) => ts ? new Intl.DateTimeFormat('he-IL', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Jerusalem' }).format(new Date(ts)) : 'לא זמין';
const money = (agorot: number) => <><bdi dir="ltr">{formatPrice(agorot)}</bdi> <span className="text-sm text-slate-700">כולל מע״מ</span></>;

function Status({ status }: { status: OrderStatus }) {
  const color = ['paid', 'shipped', 'delivered'].includes(status) ? 'bg-emerald-50 text-emerald-950'
    : ['awaiting_payment', 'review'].includes(status) ? 'bg-amber-50 text-amber-950' : 'bg-slate-200 text-slate-900';
  return <span className={`rounded-full px-2.5 py-1 text-sm font-bold ${color}`}>{labels[status]}</span>;
}

function OrderDetail({ id, changed, revision: listRevision, onClose }: { id: string; changed: () => void; revision: number; onClose: () => void }) {
  const [detail, setDetail] = useState<Detail>();
  const [revision, reload] = useState(0);
  const [error, setError] = useState<string>();
  const [success, setSuccess] = useState<string>();
  const [prompt, setPrompt] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const live = useRef(false);
  const h = useRef<HTMLHeadingElement>(null);
  const dialogHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { h.current?.focus(); live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { if (prompt) dialogHeading.current?.focus(); }, [prompt]);
  useEffect(() => {
    const ctrl = new AbortController();
    adminStoreApi<Detail>(`/orders/${encodeURIComponent(id)}`, { signal: ctrl.signal }).then(v => {
      if (!ctrl.signal.aborted) setDetail(v);
    }).catch(() => { if (!ctrl.signal.aborted) setError('לא ניתן לטעון את פרטי ההזמנה.'); });
    return () => ctrl.abort();
  }, [id, revision, listRevision]);
  async function apply(action: Action | 'recheck') {
    if (lock.current) return;
    lock.current = true; setBusy(true); setSuccess(undefined); setError(undefined);
    try {
      await adminStoreApi('/orders', jsonWrite(action === 'recheck' ? { action, id } : { action: 'set_status', id, status: action }));
      changed();
      if (live.current) {
        setSuccess(action === 'recheck' ? 'בדיקת התשלום הסתיימה. מצב ההזמנה יוצג לפי הנתונים המעודכנים.' : 'מצב ההזמנה עודכן.');
        setPrompt(null);
      }
    } catch (e) {
      const code = e instanceof Error ? e.message : '';
      if (live.current) setError(code === 'bad_transition' ? 'מצב ההזמנה השתנה. רעננו את הפרטים לפני ניסיון נוסף.' : code === 'lookup_failed' ? 'לא ניתן לאמת את מצב התשלום מול UPAY כרגע.' : 'לא ניתן לעדכן את ההזמנה כעת.');
    } finally { lock.current = false; if (live.current) setBusy(false); }
  }
  const order = detail?.order;
  const allowed: Action[] = order ? [
    ...(['paid', 'review'].includes(order.status) ? ['shipped'] as const : []),
    ...(order.status === 'shipped' ? ['delivered'] as const : []),
    ...(['awaiting_payment', 'paid', 'review', 'shipped'].includes(order.status) ? ['cancelled'] as const : []),
  ] : [];
  return <section className="card min-w-0 space-y-4 [overflow-wrap:anywhere]" aria-labelledby="mks-admin-order-detail">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="mks-admin-order-detail" className="text-xl font-bold" ref={h} tabIndex={-1}>פרטי הזמנה {order && <bdi dir="ltr">{order.number}</bdi>}</h2>
      <button type="button" onClick={onClose} disabled={busy} className={adminSecondary}>סגירה</button>
    </div>
    {error && <AdminNotice kind="error">{error}</AdminNotice>}
    {success && <AdminNotice kind="success">{success}</AdminNotice>}
    {!order && !error && <AdminNotice>טוען פרטי הזמנה…</AdminNotice>}
    {!order && error && <button type="button" className={adminSecondary} onClick={() => { setError(undefined); reload(n => n + 1); }}>טעינה מחדש</button>}
    {order && <>
      <div className="flex flex-wrap items-center gap-2"><Status status={order.status} /><span className="text-sm">תשלום: {order.payment ? paymentLabels[order.payment] : 'טרם התקבל'}</span></div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-lg bg-slate-50 p-3 text-sm">
        <div><dt className="font-semibold">שם</dt><dd>{order.name ?? 'לא זמין'}</dd></div>
        <div><dt className="font-semibold">טלפון</dt><dd><bdi dir="ltr">{order.phone ?? 'לא זמין'}</bdi></dd></div>
        <div><dt className="font-semibold">דוא״ל</dt><dd><bdi dir="ltr">{order.email ?? 'לא זמין'}</bdi></dd></div>
        <div><dt className="font-semibold">נוצרה</dt><dd>{date(order.created_at)}</dd></div>
        <div><dt className="font-semibold">מועד תשלום</dt><dd>{date(order.paid_at)}</dd></div>
        {order.reference && <div><dt className="font-semibold">אסמכתת תשלום</dt><dd><bdi>{order.reference}</bdi></dd></div>}
        {order.cashier_id && <div><dt className="font-semibold">מזהה קופה ב־UPAY</dt><dd><bdi dir="ltr">{order.cashier_id}</bdi></dd></div>}
        {!!order.extra_cashiers?.length && <div className="col-span-2"><dt className="font-semibold">מזהי קופה נוספים ב־UPAY לבדיקה</dt>
          <dd><ul className="flex flex-wrap gap-x-3 gap-y-1">{Array.from(new Set(order.extra_cashiers)).map(id => <li key={id}><bdi dir="ltr">{id}</bdi></li>)}</ul></dd>
        </div>}
        <div className="col-span-2"><dt className="font-semibold">כתובת למשלוח</dt><dd>{order.address ? <>
          <bdi>{order.address.street}</bdi>{order.address.unit && <>, <bdi>{order.address.unit}</bdi></>}, <bdi>{order.address.city}</bdi>
          {order.address.zip && <> <bdi dir="ltr">{order.address.zip}</bdi></>}</> : 'לא זמין'}</dd></div>
        {order.shipped_at && <div><dt className="font-semibold">נשלחה</dt><dd>{date(order.shipped_at)}</dd></div>}
        {order.delivered_at && <div><dt className="font-semibold">נמסרה</dt><dd>{date(order.delivered_at)}</dd></div>}
        {order.note && <div className="col-span-2"><dt className="font-semibold">הערה לשליח</dt><dd className="whitespace-pre-line">{order.note}</dd></div>}
        {order.review_reason && <div className="col-span-2"><dt className="font-semibold">סיבת בדיקה</dt><dd><bdi>{order.review_reason}</bdi></dd></div>}
      </dl>
      <div><h3 className="font-bold">פריטים בעת ההזמנה</h3>
        <ul className="divide-y divide-slate-200">{order.items.map((item, i) => <li key={`${item.product_id}-${i}`} className="flex flex-wrap items-center justify-between gap-2 py-2"><span>{item.name} <bdi dir="ltr">×{item.qty}</bdi></span><span>{money(item.line_agorot)}</span></li>)}</ul>
        <p className="flex flex-wrap justify-between gap-2 border-t border-slate-200 pt-2"><span>סכום המוצרים</span><span>{money(order.items_agorot)}</span></p>
        <p className="flex flex-wrap justify-between gap-2"><span>דמי משלוח</span><span>{money(order.shipping_agorot)}</span></p>
        <p className="border-t border-slate-200 pt-2 font-bold">סה״כ: {money(order.total_agorot)}</p>
      </div>
      {!!detail?.cancelRequests.length && <div><h3 className="font-bold">בקשות ביטול להזמנה</h3>
        <ul className="divide-y divide-slate-200 text-sm">{detail.cancelRequests.map(request => <li key={request.id} className="py-2">
          {date(request.created_at)} · {request.resolved_at ? 'טופלה' : 'פתוחה'}{request.reason && <p className="whitespace-pre-line">{request.reason}</p>}
        </li>)}</ul>
      </div>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={adminSecondary} disabled={busy || !!prompt} onClick={() => void apply('recheck')}>בדיקת תשלום מחדש</button>
        {allowed.map(action => <button type="button" key={action} className={adminSecondary} disabled={busy || !!prompt} onClick={() => setPrompt(action)}>{actions[action]}</button>)}
      </div>
      {prompt && <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950" role="group" aria-labelledby="mks-confirm-order">
        <h3 id="mks-confirm-order" className="font-bold" tabIndex={-1} ref={dialogHeading}>אישור: {actions[prompt]}</h3>
        {prompt === 'cancelled' && <p>ביטול ההזמנה לא מזכה את הלקוח. החזר כספי, אם נדרש, מבוצע ידנית ב־UPAY.</p>}
        <div className="flex flex-wrap gap-2"><button className={adminButton} type="button" disabled={busy} onClick={() => void apply(prompt)}>אישור שינוי</button>
          <button className={adminSecondary} type="button" disabled={busy} onClick={() => { setPrompt(null); h.current?.focus(); }}>חזרה</button></div>
      </div>}
    </>}
  </section>;
}

function Requests({ revision, changed, open }: { revision: number; changed: () => void; open: (id: string) => void }) {
  const [rows, setRows] = useState<CancelRequest[]>();
  const [editing, setEditing] = useState<CancelRequest>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    const ctrl = new AbortController();
    adminStoreApi<{ requests: CancelRequest[] }>('/cancel-requests?open=1', { signal: ctrl.signal }).then(v => {
      if (!ctrl.signal.aborted) setRows(v.requests);
    }).catch(() => { if (!ctrl.signal.aborted) setError('לא ניתן לטעון בקשות ביטול כעת.'); });
    return () => ctrl.abort();
  }, [revision]);
  async function resolve(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (lock.current || !editing) return;
    lock.current = true; setBusy(true); setError(undefined);
    try {
      const form = new FormData(e.currentTarget);
      await adminStoreApi('/cancel-requests', jsonWrite({ action: 'resolve', id: editing.id, note: String(form.get('note') ?? '').trim() }));
      setRows(a => a?.filter(r => r.id !== editing.id)); setEditing(undefined); changed();
    } catch { setError('לא ניתן לסמן את הבקשה כטופלה.'); }
    finally { lock.current = false; setBusy(false); }
  }
  return <section className="card min-w-0 space-y-3 [overflow-wrap:anywhere]" aria-labelledby="mks-admin-requests">
    <h2 className="text-xl font-bold" id="mks-admin-requests">בקשות ביטול פתוחות{rows && ` (${rows.length})`}</h2>
    <p className="text-sm text-slate-700">הבקשות אינן מבטלות הזמנה ואינן מבצעות החזר אוטומטי.</p>
    {error && <AdminNotice kind="error">{error}</AdminNotice>}
    {rows ? rows.length ? <ul className="divide-y divide-slate-200">{rows.map(row => <li key={row.id} className="space-y-2 py-2">
      <div className="flex flex-wrap items-center gap-2"><strong><bdi dir="ltr">{row.order_number}</bdi></strong><span className="text-sm"> · <bdi dir="ltr">{row.phone ?? 'לא זמין'}</bdi> · {date(row.created_at)}</span></div>
      {row.name && <p className="text-sm">שם: <bdi>{row.name}</bdi></p>}
      {row.reason && <p className="whitespace-pre-line text-sm">{row.reason}</p>}
      <div className="flex flex-wrap gap-2">
        {row.matched_order_id && <button type="button" className={adminSecondary} onClick={() => open(row.matched_order_id!)}>הצגת הזמנה תואמת</button>}
        <button type="button" className={adminSecondary} disabled={busy} onClick={() => { setError(undefined); setEditing(row); }}>סימון כטופלה</button>
      </div>
      {editing?.id === row.id && <form className="grid gap-2 rounded-lg bg-slate-50 p-3" onSubmit={resolve}>
        {row.id_number && <p className="text-sm">מספר תעודת זהות: <bdi dir="ltr">{row.id_number}</bdi></p>}
        <AdminField label="הערת טיפול (לא חובה)"><textarea className={adminInput} name="note" dir="auto" maxLength={300} rows={2} /></AdminField>
        <div className="flex flex-wrap gap-2"><button type="submit" className={adminButton} disabled={busy}>שמירת טיפול בבקשה</button>
          <button type="button" className={adminSecondary} disabled={busy} onClick={() => setEditing(undefined)}>חזרה</button></div>
      </form>}
    </li>)}</ul> : <p>אין בקשות פתוחות.</p> : !error && <AdminNotice>טוען בקשות…</AdminNotice>}
  </section>;
}

export function AdminStoreOrders() {
  const [orders, setOrders] = useState<ListOrder[]>();
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [revision, reload] = useState(0);
  const [selected, select] = useState<string>();
  const [error, setError] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>();
  const changed = () => reload(v => v + 1);
  useEffect(() => {
    const ctrl = new AbortController();
    const q = new URLSearchParams({ ...(status ? { status } : {}), ...(search ? { q: search } : {}) });
    adminStoreApi<{ orders: ListOrder[] }>(`/orders?${q}`, { signal: ctrl.signal }).then(v => {
      if (!ctrl.signal.aborted) { setOrders(v.orders); setError(false); }
    }).catch(() => { if (!ctrl.signal.aborted) setError(true); });
    return () => ctrl.abort();
  }, [status, search, revision]);
  function filters(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setError(false);
    const nextStatus = String(form.get('status') ?? ''), nextSearch = String(form.get('q') ?? '').trim();
    if (nextStatus === status && nextSearch === search) changed();
    else { setOrders(undefined); setStatus(nextStatus); setSearch(nextSearch); }
  }
  return <div className="grid min-w-0 gap-4">
    <AdminStoreHeading section="orders" />
    <form className="card grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]" onSubmit={filters}>
      <AdminField label="חיפוש לפי מספר הזמנה או טלפון"><input type="search" className={adminInput} name="q" dir="auto" maxLength={40} /></AdminField>
      <AdminField label="מצב הזמנה"><select className={adminInput} name="status"><option value="">כל המצבים</option>
        {ORDER_STATUSES.map(s => <option key={s} value={s}>{labels[s]}</option>)}</select></AdminField>
      <button className={adminButton} type="submit">סינון</button>
    </form>
    <div className={`grid min-w-0 items-start gap-4 ${selected ? 'xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]' : ''}`}>
      <section className="card min-w-0 space-y-2" aria-labelledby="mks-admin-orders">
        <h2 id="mks-admin-orders" className="text-xl font-bold" ref={heading} tabIndex={-1}>הזמנות{orders && ` (${orders.length})`}</h2>
        {error ? <div className="grid gap-2"><AdminNotice kind="error">לא ניתן לטעון את ההזמנות.</AdminNotice><button className={`${adminSecondary} w-fit`} onClick={changed}>טעינה מחדש</button></div> :
          orders ? !orders.length ? <AdminNotice>לא נמצאו הזמנות.</AdminNotice> :
            <ul className="divide-y divide-slate-200">{orders.map(row => <li key={row.id} className="flex min-w-0 flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1 basis-36 [overflow-wrap:anywhere]">
                <p className="font-bold"><bdi dir="ltr">{row.number}</bdi> {row.name && <span>· {row.name}</span>}</p>
                <p className="text-sm text-slate-700">{date(row.created_at)} · {money(row.total_agorot)}</p>
                {!!row.open_cancel_requests && <p className="text-sm font-semibold text-amber-900">בקשות ביטול פתוחות: {row.open_cancel_requests}</p>}
              </div>
              <Status status={row.status} />
              <button type="button" className={adminSecondary} aria-label={`פרטי הזמנה ${row.number}`} aria-expanded={selected === row.id} onClick={e => { opener.current = e.currentTarget; select(row.id); }}>פרטים</button>
            </li>)}</ul> : <AdminNotice>טוען הזמנות…</AdminNotice>}
      </section>
      {selected && <OrderDetail key={selected} id={selected} revision={revision} changed={changed}
        onClose={() => { select(undefined); (opener.current?.isConnected ? opener.current : heading.current)?.focus(); }} />}
    </div>
    <Requests revision={revision} changed={changed} open={id => { opener.current = undefined; select(id); }} />
  </div>;
}
