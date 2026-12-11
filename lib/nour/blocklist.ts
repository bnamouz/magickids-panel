/**
 * Nour inbound blocklist helpers (used by /api/nour/twiml-gate).
 *
 * Two sources, either is enough to block:
 *   - table public.nour_block_list (staff-managed, optional expires_at)
 *   - env NOUR_BLOCKED_NUMBERS: comma/space separated numbers, any local or
 *     E.164 format (e.g. "0521234567, +972501234567") — an emergency switch
 *     that works before the migration is applied.
 */
import { normalisePhone } from '@/lib/nour-auth';

export function parseBlockedNumbers(raw: string | undefined | null): Set<string> {
  const out = new Set<string>();
  for (const part of String(raw || '').split(/[\s,;]+/)) {
    const p = normalisePhone(part);
    if (p) out.add(p);
  }
  return out;
}

export type BlockRow = { phone_e164: string; expires_at?: string | null; reason?: string | null };

/** A table row blocks only while it has no expiry or the expiry is in the future. */
export function rowBlocks(row: BlockRow | null | undefined, now = new Date()): boolean {
  if (!row) return false;
  if (!row.expires_at) return true;
  const t = Date.parse(row.expires_at);
  return Number.isNaN(t) || t > now.getTime();
}
