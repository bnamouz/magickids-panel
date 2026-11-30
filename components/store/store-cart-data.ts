import { LIMITS, type PublicProduct, type StoreLang } from '@/lib/store/shared';

export type CartLine = { productId: string; qty: number };
const CART_KEY = 'mks-cart-v1';
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function storeMobile(raw: unknown) {
  const phone = String(raw ?? '').trim().replace(/[\u0660-\u0669\u06f0-\u06f9]/g, c => String(c.charCodeAt(0) & 15)).replace(/[ ()\-.]/g, '');
  return /^05\d{8}$/.test(phone) ? `+972${phone.slice(1)}` : /^9725\d{8}$/.test(phone) ? `+${phone}` : /^\+9725\d{8}$/.test(phone) ? phone : null;
}

function validCart(input: unknown): CartLine[] {
  if (!Array.isArray(input)) return [];
  const lines: CartLine[] = [], seen = new Set<string>();
  for (const row of input) {
    if (!row || typeof row.productId !== 'string' || !UUID.test(row.productId) ||
      !Number.isInteger(row.qty) || row.qty < 1 || row.qty > LIMITS.maxQty || seen.has(row.productId.toLowerCase())) continue;
    const id = row.productId.toLowerCase();
    seen.add(id);
    lines.push({ productId: id, qty: row.qty });
    if (lines.length === LIMITS.maxLines) break;
  }
  return lines;
}

export function readCart(): CartLine[] | null {
  try { const raw = localStorage.getItem(CART_KEY); return raw && raw.length < 10_000 ? validCart(JSON.parse(raw)) : []; }
  catch { return null; }
}

export function writeCart(cart: CartLine[]) {
  try {
    if (cart.length) localStorage.setItem(CART_KEY, JSON.stringify(validCart(cart)));
    else localStorage.removeItem(CART_KEY);
    return true;
  } catch { return false; }
}

export function watchCart(callback: () => void) {
  const onStorage = (e: StorageEvent) => { if (e.key === CART_KEY || e.key === null) callback(); };
  const onPageShow = (e: PageTransitionEvent) => { if (e.persisted) callback(); };
  window.addEventListener('storage', onStorage);
  window.addEventListener('pageshow', onPageShow);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pageshow', onPageShow);
  };
}

export async function readCartProducts(lang: StoreLang, lines: CartLine[], signal: AbortSignal): Promise<PublicProduct[]> {
  const q = new URLSearchParams({ lang, ids: lines.map(p => p.productId).join(',') });
  const r = await fetch(`/api/store/products?${q}`, { cache: 'no-store', credentials: 'same-origin', signal });
  if (!r.ok) throw new Error('store_products');
  const payload = await r.json();
  if (!Array.isArray(payload?.products)) throw new Error('store_products');
  return payload.products;
}

const ATTEMPT_KEY = 'mks-checkout-attempt-v1';
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export type StoreAttempt = { key: string; number?: string; bookmark?: string };

export function validatedBookmark(path: unknown) {
  if (typeof path !== 'string' || !/^\/store\/order\?lang=(he|ar|en)#[A-Za-z0-9_-]{43}$/.test(path)) return undefined;
  return path;
}

export function readStoreAttempt(): StoreAttempt | 'blocked' | null {
  try {
    const raw = sessionStorage.getItem(ATTEMPT_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!UUID.test(data?.key)) return 'blocked';
    return { key: data.key, number: /^MKS-\d{6}$/.test(data.number) ? data.number : undefined, bookmark: validatedBookmark(data.bookmark) };
  } catch { return 'blocked'; }
}

export function saveStoreAttempt(attempt: StoreAttempt) {
  try { sessionStorage.setItem(ATTEMPT_KEY, JSON.stringify(attempt)); return true; } catch { return false; }
}

export function clearStoreAttempt(key: string) {
  const attempt = readStoreAttempt();
  if (!attempt || attempt === 'blocked' || attempt.key !== key) return false;
  try { sessionStorage.removeItem(ATTEMPT_KEY); return true; } catch { return false; }
}
