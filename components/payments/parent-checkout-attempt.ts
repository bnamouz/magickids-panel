const STORAGE_KEY = 'mk-parent-checkout-v1';
const TTL_MS = 45 * 24 * 60 * 60 * 1_000;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export type ParentAttempt = { key: string; expires: number; handoff: boolean };
type ReadAttempt = ParentAttempt | null | 'unavailable';
const getStorage = () => window.sessionStorage;

// This tab-local marker stores no details, bearer, or hosted form. It grants no server access.
export function readParentAttempt(storage = getStorage, now = Date.now()): ReadAttempt {
  try {
    const raw = storage().getItem(STORAGE_KEY);
    if (raw === null) return null;
    const attempt = JSON.parse(raw) as ParentAttempt;
    if (!attempt || typeof attempt.key !== 'string' || !UUID.test(attempt.key) ||
        !Number.isSafeInteger(attempt.expires) || typeof attempt.handoff !== 'boolean') return 'unavailable';
    if (attempt.expires <= now) {
      storage().removeItem(STORAGE_KEY);
      return null;
    }
    return attempt;
  } catch { return 'unavailable'; }
}

export function startParentAttempt(key: string, storage = getStorage, now = Date.now()): ParentAttempt | null {
  if (!UUID.test(key) || readParentAttempt(storage, now) !== null) return null;
  const attempt = { key, expires: now + TTL_MS, handoff: false };
  try {
    storage().setItem(STORAGE_KEY, JSON.stringify(attempt));
    const saved = readParentAttempt(storage, now);
    return saved && saved !== 'unavailable' && saved.key === key ? attempt : null;
  } catch { return null; }
}

export function markParentHandoff(key: string, storage = getStorage) {
  const attempt = readParentAttempt(storage);
  if (!attempt || attempt === 'unavailable' || attempt.key !== key) return false;
  try { storage().setItem(STORAGE_KEY, JSON.stringify({ ...attempt, handoff: true })); }
  catch { return false; }
  const saved = readParentAttempt(storage);
  return !!saved && saved !== 'unavailable' && saved.key === key && saved.handoff;
}

export function clearParentAttempt(key: string, storage = getStorage) {
  const attempt = readParentAttempt(storage);
  if (!attempt || attempt === 'unavailable' || attempt.key !== key) return false;
  try {
    storage().removeItem(STORAGE_KEY);
    return readParentAttempt(storage) === null;
  } catch { return false; }
}
