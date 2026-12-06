/** Numbers a staff member may send a doctor-request update from. The doctor's own number stays first and is the default. */
export const REQUEST_SENDERS = ['doctor', 'clinic', 'institute'] as const;
export type RequestSender = typeof REQUEST_SENDERS[number];
export const REQUEST_SENDER_INFO: Record<RequestSender, { option: string; local: string }> = {
  doctor: { option: 'מהמספר שלי', local: '050-995-5137' },
  clinic: { option: 'ממספר המרפאה', local: '054-349-6656' },
  institute: { option: 'ממספר המכון', local: '054-402-0043' },
};
