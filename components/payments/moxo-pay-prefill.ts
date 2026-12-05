/**
 * Details a family just entered on the MOXO request form, kept in this browser tab only so the payment
 * form on /pay need not be typed again. Never placed in an address, never sent anywhere by itself.
 */
export const MOXO_PAY_PREFILL = 'mk_moxo_pay_prefill';
export type MoxoPayPrefill = { name?: string; childName?: string; phone?: string };

export function saveMoxoPayPrefill(value: Required<MoxoPayPrefill>) {
  try { sessionStorage.setItem(MOXO_PAY_PREFILL, JSON.stringify(value)); } catch { /* The payment form simply opens empty. */ }
}
export function readMoxoPayPrefill(): MoxoPayPrefill {
  try {
    const raw = JSON.parse(sessionStorage.getItem(MOXO_PAY_PREFILL) ?? 'null');
    const text = (v: unknown) => typeof v === 'string' && v.length >= 2 && v.length <= 100 ? v : undefined;
    return raw && typeof raw === 'object' ? { name: text(raw.name), childName: text(raw.childName), phone: text(raw.phone) } : {};
  } catch { return {}; }
}
