// Pure copy for the personal cancellation link (safe for client bundles: no secret, no node APIs).
export type CancelLang = 'he' | 'ar' | 'en';
/** Copy approved by the trilingual copy editor (cancel-links-strings.ts.txt). {link} on its own line. */
export const CANCEL_LINK_BLOCK: Record<CancelLang, string> = {
  he: 'אם לא תוכלו להגיע, בטלו בבקשה כאן כדי שהשעה תשוחרר:\n{link}\nהקישור אישי, אין להעביר אותו לאחרים.',
  ar: 'إذا ما بتقدروا تيجوا، الرجاء إلغاء الموعد من هون حتى ينفتح الوقت لغيركم:\n{link}\nهاد الرابط شخصي، لا تشاركوه مع غيركم.',
  en: 'If you cannot come, please cancel here so the slot is released:\n{link}\nThis link is personal; do not share it.',
};
export const CANCEL_LINK_BLOCK_NEW_TIME: Record<CancelLang, string> = {
  he: 'אם לא תוכלו להגיע במועד החדש, בטלו בבקשה כאן כדי שהשעה תשוחרר:\n{link}\nהקישור אישי, אין להעביר אותו לאחרים.',
  ar: 'إذا ما بتقدروا تيجوا بالموعد الجديد، الرجاء إلغاء الموعد من هون حتى ينفتح الوقت لغيركم:\n{link}\nهاد الرابط شخصي، لا تشاركوه مع غيركم.',
  en: 'If you cannot come at the new time, please cancel here so the slot is released:\n{link}\nThis link is personal; do not share it.',
};
export const cancelBlock = (link: string, lang: CancelLang, newTime = false) => (newTime ? CANCEL_LINK_BLOCK_NEW_TIME : CANCEL_LINK_BLOCK)[lang].replace('{link}', link);
