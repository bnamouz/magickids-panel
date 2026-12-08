/**
 * Photographed pages (JPEG) → one PDF, for staff replies that carry a document (lib/institute-wa/panel-reply.ts).
 *
 * Pure and dependency-free (Uint8Array only): the reply box builds the same file for the staff preview, and the
 * server builds it again from the pages it validated, so only a PDF produced here is ever sent.
 *  - Each JPEG is embedded as is (DCTDecode), one per A4 page, fitted inside a margin and centred.
 *  - Metadata segments are dropped first: EXIF (incl. GPS position and the embedded thumbnail), XMP, comments.
 *  - No dates or random ids are written, so the same pages always give the same bytes.
 */
export const PDF_MAX_PAGES = 6;
export const PDF_MAX_PAGE_BYTES = 1_000_000;
/** Keeps the JSON request (base64) under the 4.5 MB platform limit and the PDF far under the provider's. */
export const PDF_MAX_TOTAL_BYTES = 3_000_000;
const MIN_SIDE = 50, MAX_SIDE = 8000;
const A4_SHORT = 595.28, A4_LONG = 841.89, MARGIN = 20;

export type JpegPage = { width: number; height: number; components: 1 | 3; data: Uint8Array };
export type PdfError = 'no_pages' | 'too_many_pages' | 'page_too_large' | 'too_large' | 'not_jpeg';
export type PdfResult = { ok: true; pdf: Uint8Array; pages: number } | { ok: false; error: PdfError };

const startsWith = (bytes: Uint8Array, at: number, ascii: string) => {
  for (let i = 0; i < ascii.length; i++) if (bytes[at + i] !== ascii.charCodeAt(i)) return false;
  return true;
};
function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** Reads a baseline or progressive 8-bit JPEG (grey or colour) and returns it without metadata, or null. */
export function readJpeg(bytes: Uint8Array): JpegPage | null {
  if (bytes.length < 200 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let frame: { width: number; height: number; components: number } | null = null;
  let at = 2;
  for (;;) {
    if (at + 4 > bytes.length || bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) { at++; continue; }                        // fill byte
    if (marker === 0xda) break;                                      // start of scan: image data follows
    if (marker < 0xc0 || marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) return null;
    const length = (bytes[at + 2] << 8) | bytes[at + 3], end = at + 2 + length;
    if (length < 2 || end > bytes.length) return null;
    const segment = bytes.subarray(at, end);
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (frame || length < 8 || bytes[at + 4] !== 8) return null;
      frame = { height: (bytes[at + 5] << 8) | bytes[at + 6], width: (bytes[at + 7] << 8) | bytes[at + 8], components: bytes[at + 9] };
      kept.push(segment);
    } else if (marker === 0xc4 || marker === 0xdb || marker === 0xdd) kept.push(segment);   // Huffman, quantisation, restart interval
    else if (marker >= 0xc3 && marker <= 0xcf) return null;                                  // lossless / arithmetic coding
    else if (marker === 0xe0 && startsWith(bytes, at + 4, 'JFIF\0')) kept.push(segment);
    else if (marker === 0xee && startsWith(bytes, at + 4, 'Adobe')) kept.push(segment);      // colour transform flag
    // Every other APPn and COM segment is metadata and is left out.
    at = end;
  }
  if (!frame || (frame.components !== 1 && frame.components !== 3)) return null;
  if (frame.width < MIN_SIDE || frame.height < MIN_SIDE || frame.width > MAX_SIDE || frame.height > MAX_SIDE) return null;
  let end = bytes.length;
  while (end > at + 2 && !(bytes[end - 2] === 0xff && bytes[end - 1] === 0xd9)) end--;   // drop anything after end-of-image
  if (end <= at + 2) return null;
  kept.push(bytes.subarray(at, end));
  return { width: frame.width, height: frame.height, components: frame.components, data: concat(kept) };
}

const num = (n: number) => String(Math.round(n * 100) / 100);

/** One PDF with a page per photo, in the given order. */
export function photosToPdf(photos: Uint8Array[]): PdfResult {
  if (!photos.length) return { ok: false, error: 'no_pages' };
  if (photos.length > PDF_MAX_PAGES) return { ok: false, error: 'too_many_pages' };
  if (photos.some(p => p.length > PDF_MAX_PAGE_BYTES)) return { ok: false, error: 'page_too_large' };
  if (photos.reduce((n, p) => n + p.length, 0) > PDF_MAX_TOTAL_BYTES) return { ok: false, error: 'too_large' };
  const pages: JpegPage[] = [];
  for (const photo of photos) {
    const page = readJpeg(photo);
    if (!page) return { ok: false, error: 'not_jpeg' };
    pages.push(page);
  }

  const chunks: Uint8Array[] = [], offsets: number[] = [];
  let size = 0;
  const push = (part: Uint8Array) => { chunks.push(part); size += part.length; };
  const ascii = (text: string) => { const out = new Uint8Array(text.length); for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0x7f; push(out); };
  const object = (id: number, head: string, stream?: Uint8Array) => {
    offsets[id] = size;
    ascii(`${id} 0 obj\n${head}\n`);
    if (stream) { ascii('stream\n'); push(stream); ascii('\nendstream\n'); }
    ascii('endobj\n');
  };
  const text = (value: string) => { const out = new Uint8Array(value.length); for (let i = 0; i < value.length; i++) out[i] = value.charCodeAt(i) & 0x7f; return out; };

  ascii('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));   // marks the file as binary
  // 1 catalog, 2 page tree, 3 info; then page / content / image for every photo.
  const pageId = (i: number) => 4 + i * 3;
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`);
  object(3, '<< /Producer (Magic Kids Institute) >>');
  pages.forEach((page, i) => {
    const landscape = page.width > page.height;
    const pw = landscape ? A4_LONG : A4_SHORT, ph = landscape ? A4_SHORT : A4_LONG;
    const scale = Math.min((pw - 2 * MARGIN) / page.width, (ph - 2 * MARGIN) / page.height);
    const w = page.width * scale, h = page.height * scale;
    const content = text(`q ${num(w)} 0 0 ${num(h)} ${num((pw - w) / 2)} ${num((ph - h) / 2)} cm /Im0 Do Q`);
    const id = pageId(i);
    object(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(pw)} ${num(ph)}] /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`);
    object(id + 1, `<< /Length ${content.length} >>`, content);
    object(id + 2, `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /${page.components === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.data.length} >>`, page.data);
  });
  const count = 4 + pages.length * 3, xref = size;
  ascii(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) ascii(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  ascii(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return { ok: true, pdf: concat(chunks), pages: pages.length };
}

/** A safe display name for the file: no path, control or direction characters, always ending in .pdf. */
export function pdfFilename(raw: unknown): string {
  const base = String(raw ?? '').normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/\.pdf$/i, '').replace(/^[.\s]+|[.\s]+$/g, '');
  return `${Array.from(base).slice(0, 80).join('').trim() || 'מסמך'}.pdf`;
}
