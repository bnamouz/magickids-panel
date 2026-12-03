import { DELIVERY_FEE_AGOROT, formatPrice, type BusinessField, type StoreBusiness } from './shared';

/** The single source for business and delivery details on every store page and the order details document.
 *  TODO-OWNER fields are unknown facts: do not invent them. The store is delivery only. */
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
  // Owner decision (3.12.2026): delivery only, flat fee per order incl. VAT, no free-shipping threshold.
  delivery_fee: known(formatPrice(DELIVERY_FEE_AGOROT)),
  // Required by s.14ג(א)(4) (time and manner of supply). Owner decision (3.12.2026): courier to the door,
  // up to 7 business days, northern Israel only.
  delivery_method: { he: known('שליח עד הבית'), ar: known('مندوب توصيل حتى البيت'), en: known('Courier to your door') },
  delivery_time: { he: known('עד 7 ימי עסקים מיום התשלום'), ar: known('حتى 7 أيام عمل من يوم الدفع'), en: known('Up to 7 business days from the payment date') },
  delivery_area: { he: known('צפון הארץ בלבד (חיפה, הגליל והעמקים)'), ar: known('شمال البلاد فقط (حيفا، الجليل ومنطقة المروج)'), en: known('Northern Israel only (Haifa, the Galilee and the valleys)') },
  // Tax invoices/receipts are issued by the institute's company from its own invoicing account, not by UPAY.
  receipt: { he: known('מופקת על ידי המכון'), ar: known('تصدر عن المعهد'), en: known('issued by the institute') },
  // Owner instruction to open the store with the terms as shown to him (delivery version of 3.12.2026).
  terms_approved: known('3.12.2026'),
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
