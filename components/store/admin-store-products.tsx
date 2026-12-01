'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { formatPrice, STORE_COLLECTIONS, type StoreCollection } from '@/lib/store/shared';
import { storeBrandCopy } from './store-copy';
import { AdminField, AdminNotice, AdminStoreError, AdminStoreHeading, adminButton, adminInput, adminSecondary, adminStoreApi, jsonWrite } from './admin-store-ui';

type ImageItem = { path: string; url: string | null };
type Product = {
  id: string; slug: string; name_he: string; name_ar?: string | null; name_en?: string | null;
  description_he?: string | null; description_ar?: string | null; description_en?: string | null;
  age_label_he?: string | null; age_label_ar?: string | null; age_label_en?: string | null;
  price_agorot: number | null; category: string | null; collection: StoreCollection; small_parts_warning: boolean; active: boolean; in_stock: boolean; sort: number;
  legacy_id: string | null; suggested_price_agorot: number | null; ref_cost_agorot: number | null;
  ref_shop: string | null; ref_url: string | null; ref_checked_at: string | null;
  brand: string | null; model: string | null; players: string | null; pieces: number | null; age_months: number | null;
  manufacturer: string | null; country_of_origin: string | null; warranty_he: string | null;
  images: ImageItem[]; demo: boolean;
};
type Listing = { products: Product[]; storeEnabled: boolean; storage: { configured: boolean } };
const languageFields = [{ code: 'he', title: 'עברית', dir: 'rtl' }, { code: 'ar', title: 'ערבית', dir: 'rtl' }, { code: 'en', title: 'אנגלית', dir: 'ltr' }] as const;
const collections = storeBrandCopy.he.collections;
const metadata = { brand: 'מותג', model: 'דגם', players: 'מספר שחקנים', manufacturer: 'יצרן', country_of_origin: 'ארץ ייצור', warranty_he: 'אחריות' } as const;
const metadataLengths = { brand: 100, model: 60, players: 40, manufacturer: 100, country_of_origin: 60, warranty_he: 300 } as const;
const activationMessage = 'כדי להפעיל מוצר למכירה צריך לקבוע גיל מינימלי ומחיר, ולסמן ״מלאי אומת״.';
const ageRequiredMessage = 'כדי להפעיל את המוצר למכירה, הזינו גיל מינימלי בחודשים.';
const checkboxClass = 'h-4 w-4 accent-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800';
const activationFields = { age: 'גיל מינימלי בחודשים', price: 'מחיר מכירה', stock: 'סימון ״מלאי אומת״' } as const;
function activationError(err: AdminStoreError) {
  const missing = (err.details as { missing?: unknown } | null)?.missing;
  if (!Array.isArray(missing)) return activationMessage;
  const labels = (Object.keys(activationFields) as (keyof typeof activationFields)[]).filter(key => missing.includes(key)).map(key => activationFields[key]);
  return labels.length ? `לא ניתן להפעיל את המוצר למכירה. להשלמה: ${labels.join(', ')}.` : activationMessage;
}
function money(v: string) {
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(v)) return null;
  const [whole, fraction = ''] = v.replace(',', '.').split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
function displayMoney(v: number | null) { return v == null ? 'לא נקבע' : formatPrice(v); }

function ProductEditor({ product, storage, onSaved, onClose }: { product: Product | null; storage: boolean; onSaved: (row: Product) => void; onClose: () => void }) {
  const [images, setImages] = useState<ImageItem[]>(product?.images ?? []);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [feedback, setFeedback] = useState<string>();
  const [error, setError] = useState<string>();
  const [price, setPrice] = useState(product?.price_agorot == null ? '' : String(product.price_agorot / 100));
  const [selling, setSelling] = useState(product?.active ?? false);
  const buttonLock = useRef(false);
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const ageInput = useRef<HTMLInputElement>(null);
  useEffect(() => { editorHeading.current?.focus(); }, []);
  async function upload(file: File | undefined) {
    if (!file || !storage || images.length >= 6 || buttonLock.current) return;
    setError(undefined); setFeedback(undefined);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 3 * 1024 * 1024) {
      setError('יש לבחור תמונת JPEG, PNG או WebP בגודל של עד 3 MB.'); return;
    }
    buttonLock.current = true; setUploading(true);
    const form = new FormData(); form.set('file', file);
    if (product) form.set('productId', product.id);
    try {
      const image = await adminStoreApi<ImageItem>('/products/image', { method: 'POST', body: form });
      if (!image.path || !image.url) throw new Error('upload_failed');
      setImages(v => [...v, image]);
      setFeedback('התמונה הועלתה. שמרו את המוצר כדי לשייך אותה אליו.');
    } catch (e) { setError(e instanceof Error && e.message === 'storage_unavailable' ? 'העלאת תמונות תופעל לאחר אישור.' : 'לא ניתן להעלות את התמונה כעת.'); }
    finally { buttonLock.current = false; setUploading(false); }
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (buttonLock.current) return;
    const selection = new FormData(e.currentTarget);
    const value = (key: string) => String(selection.get(key) ?? '').trim();
    const parsed = money(value('price'));
    const active = selection.get('active') === 'on', inStock = selection.get('in_stock') === 'on';
    const ageMonths = value('age_months') === '' ? null : Number(value('age_months'));
    if (active && ageMonths == null) { setError(ageRequiredMessage); ageInput.current?.focus(); return; }
    if (price && (parsed == null || parsed < 100 || parsed > 500000)) { setError('יש להזין מחיר תקין בשקלים.'); return; }
    if (active && (parsed == null || (!product?.active && !inStock))) { setError(activationMessage); return; }
    const data = {
      slug: value('slug'), collection: value('collection'), category: value('category') || null, price_agorot: parsed,
      sort: Number(value('sort')), active, in_stock: inStock,
      age_months: ageMonths, pieces: value('pieces') === '' ? null : Number(value('pieces')),
      small_parts_warning: selection.get('small_parts_warning') === 'on', demo: product?.demo ?? false,
      image_paths: images.map(image => image.path),
      ...Object.fromEntries(Object.keys(metadata).map(k => [k, value(k) || null])),
      ...Object.fromEntries(languageFields.flatMap(({ code }) => ['name', 'description', 'age_label'].map(field => [`${field}_${code}`, value(`${field}_${code}`)]))),
    };
    buttonLock.current = true; setBusy(true); setError(undefined); setFeedback(undefined);
    try {
      const result = await adminStoreApi<{ product: Product }>('/products', jsonWrite({ ...(product ? { id: product.id } : {}), product: data }));
      onSaved(result.product);
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      setError(code === 'slug_taken' ? 'הכתובת כבר בשימוש. בחרו כתובת אחרת.' : code === 'activation_blocked' && err instanceof AdminStoreError ? activationError(err) : code === 'invalid' ? 'בדקו את הערכים לפני השמירה.' : 'לא ניתן לשמור את המוצר כעת.');
    } finally { buttonLock.current = false; setBusy(false); }
  }
  return <section className="card min-w-0 space-y-4" aria-labelledby="mks-admin-editor">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="mks-admin-editor" className="text-xl font-bold" ref={editorHeading} tabIndex={-1}>{product ? `עריכת מוצר: ${product.name_he}` : 'מוצר חדש'}</h2>
      <button type="button" className={adminSecondary} disabled={busy || uploading} onClick={onClose}>סגירה</button>
    </div>
    <form className="grid gap-4" onSubmit={save}>
      <div className="grid gap-3 sm:grid-cols-2">
        <AdminField label="כתובת מוצר (slug)"><input name="slug" className={adminInput} dir="ltr" defaultValue={product?.slug} required minLength={2} maxLength={60} pattern="[a-z0-9\\-]{2,60}" /></AdminField>
        <div className="space-y-1">
          <AdminField label="מחיר בש״ח, כולל מע״מ"><input name="price" className={adminInput} type="number" dir="ltr" inputMode="decimal" min="1" max="5000" step=".01" value={price} onChange={e => setPrice(e.target.value)} /></AdminField>
          {product?.suggested_price_agorot != null && <p className="text-sm">מחיר מוצע מהייבוא (לא מאומת): <bdi>{displayMoney(product.suggested_price_agorot)}</bdi></p>}
          {product?.ref_cost_agorot != null && <ReferencePrice product={product} price={money(price)} />}
        </div>
        <AdminField label="אוסף"><select name="collection" className={adminInput} defaultValue={product?.collection ?? 'games'}>{STORE_COLLECTIONS.map(c => <option key={c} value={c}>{collections[c]}</option>)}</select></AdminField>
        <AdminField label="קטגוריה"><input name="category" className={adminInput} defaultValue={product?.category ?? ''} maxLength={60} /></AdminField>
        <AdminField label="סדר תצוגה"><input name="sort" className={adminInput} type="number" min={-100000} max={100000} step={1} defaultValue={product?.sort ?? 0} required /></AdminField>
      </div>
      <fieldset className="grid min-w-0 gap-3 rounded-lg border border-slate-300 p-3 sm:grid-cols-2">
        <legend className="px-1 font-bold">פרטי המוצר</legend>
        {(Object.keys(metadata) as (keyof typeof metadata)[]).map(k => <AdminField label={metadata[k]} key={k}><input className={adminInput} name={k} dir="auto" maxLength={metadataLengths[k]} defaultValue={product?.[k] ?? ''} /></AdminField>)}
        <div className="space-y-1">
          <AdminField label="גיל מינימלי בחודשים"><input className={adminInput} name="age_months" type="number" min={0} max={216} step={1}
            defaultValue={product?.age_months ?? ''} ref={ageInput} required={selling} aria-describedby="mks-age-help"
            onInvalid={e => { if (e.currentTarget.validity.valueMissing) setError(ageRequiredMessage); }} /></AdminField>
          <p id="mks-age-help" className="text-sm text-slate-700">חובה לפני הפעלה למכירה. מגיל 36 חודשים תוצג אזהרה אוטומטית: לא מיועד לילדים מתחת לגיל 3.</p>
        </div>
        <AdminField label="מספר חלקים"><input className={adminInput} name="pieces" type="number" min={1} max={100000} step={1} defaultValue={product?.pieces ?? ''} /></AdminField>
      </fieldset>
      {languageFields.map(({ code, title, dir }) => <fieldset key={code} className="grid min-w-0 gap-3 rounded-lg border border-slate-300 p-3">
        <legend className="px-1 font-bold">{title}{code !== 'he' ? ' (רשות)' : ''}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <AdminField label={`שם מוצר (${title})`}><input className={adminInput} name={`name_${code}`} dir={dir} required={code === 'he'} minLength={code === 'he' ? 2 : undefined} maxLength={100} defaultValue={product?.[`name_${code}`] ?? ''} /></AdminField>
          <AdminField label={`גיל מומלץ (${title})`}><input className={adminInput} dir={dir} name={`age_label_${code}`} maxLength={40} defaultValue={product?.[`age_label_${code}`] ?? ''} /></AdminField>
        </div>
        <AdminField label={`תיאור (${title})`}><textarea className={adminInput} dir={dir} name={`description_${code}`} rows={2} maxLength={3000} defaultValue={product?.[`description_${code}`] ?? ''} /></AdminField>
      </fieldset>)}
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
        <legend className="font-bold">מצב המוצר</legend>
        <label className="inline-flex min-h-11 items-center gap-2"><input className={checkboxClass} type="checkbox" name="active" checked={selling} onChange={e => setSelling(e.target.checked)} />פעיל למכירה</label>
        <label className="inline-flex min-h-11 items-center gap-2"><input className={checkboxClass} type="checkbox" name="in_stock" defaultChecked={product?.in_stock ?? false} />מלאי אומת</label>
      </fieldset>
      <fieldset>
        <legend className="font-bold">אזהרות בטיחות</legend>
        <label className="inline-flex min-h-11 items-center gap-2"><input className={checkboxClass} type="checkbox" name="small_parts_warning" defaultChecked={product?.small_parts_warning === true} aria-describedby="mks-small-parts-help" />מכיל חלקים קטנים (סכנת חנק)</label>
        <p id="mks-small-parts-help" className="text-sm text-slate-700">סמנו רק אם אזהרת החלקים הקטנים חלה על המוצר הזה. האזהרה נפרדת מאזהרת הגיל.</p>
      </fieldset>
      <fieldset className="min-w-0 space-y-2 rounded-lg border border-slate-300 p-3">
        <legend className="px-1 font-bold">תמונות</legend>
        {images.length > 0 && <ul className="grid grid-cols-2 gap-2 lg:grid-cols-3">
          {images.map((image, i) => <li key={image.path} className="rounded border border-slate-200 p-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {image.url ? <img src={image.url} alt={`תמונת מוצר ${i + 1}`} className="aspect-[4/3] w-full object-contain" /> : <p>תצוגת תמונה אינה זמינה</p>}
            <button type="button" className={adminSecondary} disabled={busy || uploading} aria-label={`הסרת תמונה ${i + 1}`} onClick={() => setImages(v => v.filter(p => p.path !== image.path))}>הסרה</button>
          </li>)}
        </ul>}
        {!storage ? <AdminNotice>העלאת תמונות תופעל לאחר אישור.</AdminNotice> : !product ? <AdminNotice>שמרו את המוצר לפני העלאת תמונה.</AdminNotice> : images.length < 6 &&
          <AdminField label="העלאת תמונה (JPEG, PNG או WebP, עד 3 MB)"><input type="file" className={adminInput} accept="image/jpeg,image/png,image/webp" disabled={busy || uploading} onChange={e => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; void upload(file); }} /></AdminField>}
        {uploading && <AdminNotice>מעלה תמונה…</AdminNotice>}
      </fieldset>
      {error && <AdminNotice kind="error">{error}</AdminNotice>}
      {feedback && <AdminNotice kind="success">{feedback}</AdminNotice>}
      <button type="submit" className={adminButton} disabled={busy || uploading}>{busy ? 'שומר…' : 'שמירת מוצר'}</button>
    </form>
  </section>;
}

function ReferencePrice({ product, price }: { product: Product; price: number | null }) {
  const raw = product.ref_url;
  let href: string | undefined;
  if (raw) { try { const url = new URL(raw); if (url.protocol === 'https:') href = url.href; } catch { /* display shop name without a link */ } }
  const checkedAt = product.ref_checked_at && Number.isFinite(Date.parse(product.ref_checked_at)) ? new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem' }).format(new Date(product.ref_checked_at)) : null;
  return <div className="text-sm text-slate-700">
    <p>מחיר ייחוס: <bdi>{displayMoney(product.ref_cost_agorot)}</bdi>{product.ref_shop && <> · {href ? <a href={href} className="underline" rel="noreferrer" target="_blank">{product.ref_shop}</a> : product.ref_shop}</>}{checkedAt && ` · ${checkedAt}`}</p>
    <p>רווח משוער לפני הוצאות: <bdi>{price == null || product.ref_cost_agorot == null ? 'טרם נקבע מחיר' : formatPrice(price - product.ref_cost_agorot)}</bdi></p>
  </div>;
}

export function AdminStoreProducts() {
  const [listing, setListing] = useState<Listing>();
  const [editing, setEditing] = useState<Product | null | undefined>(undefined);
  const [revision, reload] = useState(0);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [query, setQuery] = useState('');
  const [collection, setCollection] = useState('');
  const [status, setStatus] = useState('');
  const create = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  function close() { setEditing(undefined); (opener.current?.isConnected ? opener.current : create.current)?.focus(); }
  useEffect(() => {
    const ctrl = new AbortController();
    adminStoreApi<Listing>('/products', { signal: ctrl.signal }).then(v => { setListing(v); setError(false); }).catch(() => {
      if (!ctrl.signal.aborted) setError(true);
    });
    return () => ctrl.abort();
  }, [revision]);
  const rows = listing?.products.filter(row =>
    (!collection || row.collection === collection) && (!status || (status === 'active' ? row.active : !row.active)) &&
    `${row.name_he} ${row.name_en ?? ''} ${row.name_ar ?? ''} ${row.slug} ${row.brand ?? ''} ${row.category ?? ''} ${row.model ?? ''}`.toLocaleLowerCase('he').includes(query.trim().toLocaleLowerCase('he')));
  return <div className="grid min-w-0 gap-4">
    <AdminStoreHeading section="products" />
    {listing && !listing.storeEnabled && <AdminNotice>החנות הציבורית כבויה. אפשר להכין מוצרים כאן לפני ההפעלה.</AdminNotice>}
    {saved && <AdminNotice kind="success">המוצר נשמר.</AdminNotice>}
    {error ? <div className="grid gap-2"><AdminNotice kind="error">לא ניתן לטעון את המוצרים.</AdminNotice><button className={`${adminSecondary} w-fit`} onClick={() => reload(n => n + 1)}>טעינה מחדש</button></div>
      : !listing && <AdminNotice>טוען מוצרים…</AdminNotice>}
    {listing && <div className={`grid min-w-0 gap-4 ${editing !== undefined ? 'xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]' : ''}`}>
      <section className="card min-w-0 space-y-3" aria-labelledby="mks-admin-products">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="mks-admin-products" className="text-xl font-bold">מוצרים ({rows?.length} מתוך {listing.products.length})</h2>
          <button ref={create} type="button" className={adminButton} onClick={e => { opener.current = e.currentTarget; setSaved(false); setEditing(null); }}>מוצר חדש</button>
        </div>
        {!listing.storage.configured && <p className="text-sm text-slate-700">העלאת תמונות תופעל לאחר אישור.</p>}
        <div className="grid gap-2 sm:grid-cols-3">
          <AdminField label="חיפוש מוצרים"><input type="search" className={adminInput} dir="auto" value={query} onChange={e => setQuery(e.target.value)} /></AdminField>
          <AdminField label="אוסף"><select className={adminInput} value={collection} onChange={e => setCollection(e.target.value)}><option value="">כל האוספים</option>{STORE_COLLECTIONS.map(c => <option key={c} value={c}>{collections[c]}</option>)}</select></AdminField>
          <AdminField label="סטטוס"><select className={adminInput} value={status} onChange={e => setStatus(e.target.value)}><option value="">כל המצבים</option><option value="draft">טיוטה – לא למכירה</option><option value="active">פעיל למכירה</option></select></AdminField>
        </div>
        {!rows?.length ? <AdminNotice>לא נמצאו מוצרים.</AdminNotice> : <ul className="divide-y divide-slate-200">
          {rows.map(row => <li key={row.id} className="flex min-w-0 flex-wrap items-center gap-3 py-3">
            {row.images[0]?.url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={row.images[0].url} alt="" loading="lazy" className="h-14 w-16 rounded-md bg-slate-50 object-contain" />
            )}
            <div className="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">
              <p className="font-bold">{row.name_he} {row.demo && <span className="rounded bg-amber-50 px-1 text-xs text-amber-950">נתוני דמה</span>}</p>
              <p className="text-sm text-slate-700">{collections[row.collection]}{row.category && ` · ${row.category}`} · מחיר מכירה: <bdi>{displayMoney(row.price_agorot)}</bdi>{row.price_agorot != null && ' כולל מע״מ'}</p>
              {row.ref_cost_agorot != null && <ReferencePrice product={row} price={row.price_agorot} />}
              <p className="text-sm text-slate-700">{row.active ? 'פעיל למכירה' : 'טיוטה – לא למכירה'} · {row.in_stock ? 'מלאי אומת' : row.active ? 'אזל מהמלאי' : 'מלאי לא אומת'}</p>
            </div>
            <button type="button" className={adminSecondary} aria-label={`עריכה: ${row.name_he}`} onClick={e => { opener.current = e.currentTarget; setSaved(false); setEditing(row); }}>עריכה</button>
          </li>)}
        </ul>}
      </section>
      {editing !== undefined && <ProductEditor key={editing?.id ?? 'new'} product={editing} storage={listing.storage.configured}
        onClose={close} onSaved={row => { setListing(v => v && { ...v, products: [...v.products.filter(p => p.id !== row.id), row].sort((a, b) => a.sort - b.sort || a.name_he.localeCompare(b.name_he, 'he')) }); setSaved(true); close(); }} />}
    </div>}
  </div>;
}
