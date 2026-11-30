import type { BusinessField, StoreBusiness } from './shared';

/** The single source for business and pickup details on every store page and the order details document.
 *  TODO-OWNER fields are unknown facts: do not invent them. Do not use the pediatric clinic address for pickup.
 *  (lib/therapists/therapist-time.ts has INSTITUTE_ADDRESS; the owner must confirm whether it is the pickup point.) */
const known = (value: string): BusinessField => ({ value, todo: false });
const todo = (hint: string): BusinessField => ({ value: `TODO-OWNER: ${hint}`, todo: true });

export const STORE_BUSINESS: StoreBusiness = {
  name: known('MAGIC KIDS STORE · מכון ילדי הקסם'),
  legal_name: todo('שם העוסק הרשום'),
  business_number: todo('מספר עוסק / ח.פ.'),
  address: todo('כתובת העסק'),
  phone: known('04-376-7285'),
  whatsapp: known('054-402-0043'),
  email: todo('כתובת מייל לפניות החנות'),
  pickup: { he: todo('כתובת איסוף עצמי במכון בשפרעם'), ar: todo('عنوان الاستلام الذاتي في المعهد في شفاعمرو'), en: todo("Pickup address at the institute in Shefa-'Amr") },
  pickup_hours: todo('שעות איסוף'),
};
export const STORE_TERMS_URL = '/store/terms';
export const STORE_CANCEL_URL = '/store/cancel';
