import type { BusinessField, StoreBusiness } from './shared';

/** The single source for business and pickup details on every store page and the order details document.
 *  TODO-OWNER fields are unknown facts: do not invent them. Do not use the pediatric clinic address for pickup. */
const known = (value: string): BusinessField => ({ value, todo: false });
const todo = (hint: string): BusinessField => ({ value: `TODO-OWNER: ${hint}`, todo: true });

export const STORE_BUSINESS: StoreBusiness = {
  // Script-neutral brand; the localized institute name comes from the UI copy.
  name: known('MKS'),
  // The store belongs to the institute's company (owner decision, 1.12.2026). Registered name is kept in Hebrew.
  legal_name: known('מכון ילדי הקסם בע״מ'),
  business_number: known('516992245'),
  address: { he: known('דאהר עומר אלזידאני 9, שפרעם'), ar: known('شارع ظاهر عمر الزيداني 9، شفاعمرو'), en: known('9 Daher Omar Al-Zaydani St., Shefa-Amr') },
  phone: known('04-376-7285'),
  whatsapp: known('054-402-0043'),
  email: known('magickids@magickidsinstitute.com'),
  pickup: { he: known('דאהר עומר אלזידאני 9, שפרעם'), ar: known('شارع ظاهر عمر الزيداني 9، شفاعمرو'), en: known('9 Daher Omar Al-Zaydani St., Shefa-Amr') },
  // Owner decision, 1.12.2026: Monday to Saturday, two windows a day; independent of the institute's activity days.
  // Hebrew/Arabic spell the ranges with words: a dash between two times flips visually inside right-to-left text.
  pickup_hours: { he: known('09:00 עד 12:00 ו־16:00 עד 20:00, בימים שני עד שבת'), ar: known('من 09:00 إلى 12:00 ومن 16:00 إلى 20:00، من الاثنين إلى السبت'), en: known('09:00–12:00 and 16:00–20:00, Monday to Saturday') },
  // Tax invoices/receipts are issued by the institute's company from its own invoicing account, not by UPAY.
  receipt: { he: known('מופקת על ידי המכון'), ar: known('تصدر عن المعهد'), en: known('issued by the institute') },
  terms_approved: todo('אישור הבעלים לנוסח התקנון ומדיניות הביטול (גרסה/תאריך)'),
};
export const STORE_TERMS_URL = '/store/terms';
export const STORE_CANCEL_URL = '/store/cancel';

const unset = (f: BusinessField) => f.todo || !f.value.trim() || /TODO/i.test(f.value);
export const storeBusinessReady = () => missingBusinessFields().length === 0;
/** Fields still marked TODO-OWNER. The public store cannot be enabled while any remain (see storeEnabled). */
export function missingBusinessFields(b: StoreBusiness = STORE_BUSINESS) {
  const out: string[] = [];
  for (const [k, v] of Object.entries(b)) {
    if ('todo' in v) { if (unset(v as BusinessField)) out.push(k); }
    else for (const [l, f] of Object.entries(v as Record<string, BusinessField>)) if (unset(f)) out.push(`${k}.${l}`);
  }
  return out;
}
