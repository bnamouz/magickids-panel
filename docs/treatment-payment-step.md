# Treatment appointments: payment step, rooms and follow-up sessions

Everything here is off by default. With the flags off, the therapist diary, the parent pages, the messages and the calendar behave exactly as before, and the code also runs without the migration.

## What it does

1. **The therapist sets a time and a room.** The time is kept in the database as a held appointment (`status='scheduled'`, `calendar_sync='held'`). It blocks the therapist's hours and the room, but nothing is written to Google Calendar yet.
2. **The institute sends one WhatsApp** to the parents with the session price and a personal link (`/treatment-payment?lang=he#id=…&token=…`).
3. **The parents choose** on that page: cash at the session, full payment by card, or a 20% deposit by card. Bit is not offered.
   - Cash confirms the appointment at once.
   - Card opens a UPAY hosted checkout for the chosen amount; the appointment is confirmed when the capture is verified.
4. **Confirmation** writes the event to Google Calendar and sends the confirmation WhatsApp (with the address, map and the existing parent cancellation link).
5. **"The session is finished"** in the therapist's diary closes the session. If a card balance is open and the therapist did not tick "received in cash", the parents get a WhatsApp with a link for the balance. The calendar event stays and is retitled "הסתיים · טיפול במכון · <therapist>" with a payment note.
6. **Follow-up session**: from a confirmed or finished session the therapist sets the next one for the same child (new request row with `followup_of`), going through the same payment step.
7. **Room occupancy**: therapists see when each room is taken in the next four weeks. Other therapists' sessions show only time and room ("תפוס"); no names of patients or therapists.

UPAY has no API for charging a stored card, so the balance is never charged silently. "Automatic" here means the balance link is sent automatically when the session is marked finished.

## Rollout controls

- **`TREATMENT_SERIES_ENABLED=1`**: rooms, room occupancy, follow-up sessions and "the session is finished". No payment step.
- **`TREATMENT_PAYMENT_STEP_ENABLED=1`**: the payment step. Implies the series features.
- **`UPAY_PARENT_PAY_ENABLED=1`** (existing): card is offered only when this is on and UPAY is configured. Otherwise the page offers cash only.

Requires `BOOKING_HASH_SECRET` (personal links) and the migration `20261202150000_treatment_payment_step.sql`. Apply the migration only in an explicitly authorized release. The parent page keeps working for already issued links when the flags are turned off again.

## Rules

- **Hold**: 48 hours from the moment the therapist set the time, never later than one hour before the session. A session that starts in under three hours is confirmed at once, without a payment step.
- **Expired hold**: released when a staff or parent page next touches the data (there is no frequent scheduler). The appointment is cancelled, the request returns to the therapist's list and the therapist gets an email saying the parents did not complete the booking (no patient details beyond the time); the parents get no message.
- **Parents are told too**: when a hold expires the parents get one WhatsApp from the institute number saying the appointment was cancelled because no payment method was chosen in time, and how to arrange a new time. It carries no link. It is not sent when the parents themselves marked the time as unsuitable. Like the release itself, it goes out when a page next touches the data, so it can arrive some time after the deadline.
- **Parent declines the time** on the page: same release, with the reason "payment_declined".
- **Price**: the catalogue price is binding. The therapist types a price (whole shekels, ₪1–5,000) only when the catalogue has none.
- **Deposit**: 20% rounded to a whole shekel.
- **Card attempts**: a `payment_links` row (category `therapy`, source `parent`) valid for 30 minutes, tied to the plan through `treatment_plan_links` (`full` / `deposit` / `balance`). Earlier unpaid attempts are revoked. A capture that arrives after its attempt was revoked or expired goes to staff review and never confirms an appointment by itself.
- **Balance by card** is possible only after the session was marked finished, and never once cash was recorded for it.
- **One decision closes the others**: choosing cash, a staff confirmation, a decline, a cancellation or "received in cash" closes every hosted checkout that has no result yet, in the same database transaction. A capture that still arrives on a closed checkout is not counted and goes to staff review.
- **Verified money wins**: the database refuses to release a hold, or to confirm it as cash, once a verified card payment exists for the current cycle; the appointment is confirmed by card instead. It also refuses a card confirmation without verified money.
- **Cycles**: every card attempt carries the plan version it was opened for. When an appointment is cancelled and the therapist later sets a new time for the same request, the new plan starts at zero. Money of the earlier cycle is listed on the admin page for a refund or credit decision and never confirms the new appointment.
- **Staff-made appointments** from the admin page are confirmed at once, without a payment step.
- **Manual confirmation** of a waiting appointment: staff only, from the therapist's diary ("payment agreed with the staff").
- **Rooms**: five rows in `institute_rooms` (doctor, treatment, psychologist, workshop area, and one shared classroom used for lessons, music and art therapy). A database guard refuses two scheduled sessions in the same room at overlapping times. Occupancy covers treatment sessions only; the doctor's appointments are not included.
- **Cancellation after a deposit**: no automatic refund. The admin page lists the case as "refund decision needed".

## Where staff see it

`/admin/treatment-payments` (admin only): waiting choices, cases that need handling (open balance, paid but inactive, payment of an earlier cancelled time, card payment on top of cash, late capture) and history. Refund cases stay listed; there is no "handled" mark yet. "Received in cash" for a finished session is recorded there.

## Messages

Idempotency keys: `therapy-pay-step:<request>:<token_version>`, `therapy-pay-confirmed:…`, `therapy-pay-balance:…`; therapist email `treatment-hold-released:<changeId>`. Wording lives in `lib/therapists/payment-step-core.ts`; the parent page copy (he / ar / en) in `components/therapists/treatment-payment-copy.ts`.

This change also removes a doubled word in the existing "meeting scheduled" WhatsApp ("יום יום שני" → "יום שני").

## Not covered

- A first real UPAY payment by a parent and the null-currency policy are still unverified in production.
- No reminder is sent before a hold expires.
- Refunds remain manual in UPAY.

Local regression: `npm run test:treatment-payment` (PGlite with the real migration; WhatsApp, email, calendar and UPAY are mocked), plus the existing `test:*` suites.
