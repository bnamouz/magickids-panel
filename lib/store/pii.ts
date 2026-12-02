import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { storeSecret } from './flags';

/** Israeli ID (ת"ז): 5-9 digits, padded to 9, Luhn-style checksum. */
export function israeliId(raw: string) {
  const d = raw.trim().replace(/[\s-]/g, '');
  if (!/^\d{5,9}$/.test(d)) return null;
  const id = d.padStart(9, '0');
  let sum = 0;
  for (let i = 0; i < 9; i++) { let x = Number(id[i]) * (i % 2 + 1); if (x > 9) x -= 9; sum += x; }
  return sum % 10 === 0 && id !== '000000000' ? id : null;
}
const key = () => {
  const s = storeSecret();
  if (!s) throw Error('unavailable');
  return createHmac('sha256', s).update('mk-store-id-number-v1').digest();
};
/** AES-256-GCM: `v1.<iv>.<ciphertext>.<tag>` (base64url). Only staff detail views decrypt. */
export function sealIdNumber(id: string) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(id, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${ct.toString('base64url')}.${c.getAuthTag().toString('base64url')}`;
}
export function openIdNumber(sealed: string | null) {
  if (!sealed) return null;
  const m = /^v1\.([\w-]{16})\.([\w-]{8,64})\.([\w-]{22})$/.exec(sealed);
  if (!m) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(m[1], 'base64url'));
    d.setAuthTag(Buffer.from(m[3], 'base64url'));
    return Buffer.concat([d.update(Buffer.from(m[2], 'base64url')), d.final()]).toString('utf8');
  } catch { return null; }
}
/** Order columns that are personal data. All of them are cleared together by store_redact_orders (abandoned orders
 *  after 30 days, see supabase/migrations/20261203090000_mks_store_delivery.sql); the delivery address is shown only to
 *  the order owner (token/session) and admins. scripts/test-store.mjs checks the SQL clears every one of them. */
export const ORDER_PII_COLUMNS = ['name', 'phone', 'email', 'note', 'ship_city', 'ship_street', 'ship_unit', 'ship_zip'] as const;
