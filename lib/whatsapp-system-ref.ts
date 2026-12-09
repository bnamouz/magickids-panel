import { randomUUID } from 'node:crypto';

/** UltraMsg referenceId prefix for automated system sends (confirmations, reminders, notices). The clinic and personal
 *  WhatsApp bots (lib/line-wa) recognise it and keep answering the chat instead of pausing it as staff typing. */
export const SYSTEM_REF_PREFIX = 'mksys-';
export const systemReferenceId = () => `${SYSTEM_REF_PREFIX}${randomUUID().replace(/-/g, '')}`;
