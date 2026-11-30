/** Reads at most `max` bytes from the request stream (never trusts Content-Length); null when larger, unreadable
 *  or not valid UTF-8. */
export async function readBoundedBody(req: Request, max: number): Promise<string | null> {
  if (!req.body) return null;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      size += value.length;
      if (size > max) return null;
      chunks.push(value);
    }
  } catch { return null; } finally { reader.cancel().catch(() => {}); }
  const all = new Uint8Array(size); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(all); } catch { return null; }
}
