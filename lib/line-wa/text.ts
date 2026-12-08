/** Small text helpers shared by the clinic and personal classifiers (pure). */

/** Hebrew one-letter prefixes (ו ה ב ל מ ש כ) and Arabic (و ف ب ل ال) that may precede a keyword. */
const PREFIX = '(?:[והבלמשכ]{0,3}|(?:و|ف|ب|ل)?(?:ال)?)';

/** Regex matching any of the words as whole words (letters on neither side), allowing common prefixes. */
export function words(list: string[]): RegExp {
  const alt = list.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/["״]/g, '["״]').replace(/\s+/g, '\\s+')).join('|');
  return new RegExp(`(?<![\\p{L}])${PREFIX}(?:${alt})(?![\\p{L}])`, 'iu');
}

/** Strips the bot marker / zero-width characters and collapses whitespace. */
export function normalize(text: string) {
  return String(text ?? '').replace(/[\u200b\u2063\u200e\u200f]/g, '').replace(/\s+/g, ' ').trim();
}
