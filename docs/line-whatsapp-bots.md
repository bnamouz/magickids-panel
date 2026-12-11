# Clinic and personal WhatsApp bots (054-349-6656, 050-995-5137)

Two more auto-reply bots on the institute bot's engine (`docs/institute-whatsapp-bot.md`). Code: `lib/line-wa/*`,
webhooks `app/api/whatsapp/clinic/webhook` and `app/api/whatsapp/personal/webhook`, inbox `/admin/whatsapp-inbox?line=clinic|personal`.
The institute bot is unchanged.

| Line | Number | UltraMsg creds | Webhook secret | Mode |
|---|---|---|---|---|
| clinic | 054-349-6656 | `CLINIC_ULTRAMSG_INSTANCE_ID` / `CLINIC_ULTRAMSG_TOKEN` | `CLINIC_WA_WEBHOOK_SECRET` | `CLINIC_WA_AUTOREPLY` |
| personal | 050-995-5137 | `ULTRAMSG_INSTANCE_ID` / `ULTRAMSG_TOKEN` | `PERSONAL_WA_WEBHOOK_SECRET` | `PERSONAL_WA_AUTOREPLY` |

Modes: `off` (log only), `shadow` (default: drafts stored, nothing sent, owner tasks only recorded), `on`.
Optional per line (prefix `CLINIC_WA_` / `PERSONAL_WA_`): `CHAT_CAP` (5 / 2), `CHAT_WINDOW_MINUTES` (60), `GLOBAL_CAP` (60 / 20 per hour),
`TAKEOVER_HOURS` (12), `IGNORE` (extra numbers). `LINE_WA_MODEL` (default `INSTITUTE_WA_MODEL` or `gpt-4o-mini`).

## Safety model (same as the institute bot)

- Never forwards. The only outbound action is a reply to the 1:1 chat that wrote, from that line's own verified sender
  (`sendFromSender` checks the provider identity). Hand-offs = tell the sender the right number + flag for staff.
- Ignored: groups, status/broadcast, newsletters, `@lid`, all three own numbers (972544020043, 972509955137, 972543496656) and
  the 163969486553100 alias, `*_IGNORE`, internal names, bot envelopes/marker, and events whose own side is not this line.
- Dedupe by provider id (unique per line), `mkbot-` referenceId + invisible marker for echo detection, atomic caps,
  30-minute identical-reply burst guard and per-chat stop in SQL `line_wa_reserve_reply`.
- Takeover: a human message typed on the phone pauses the bot in that chat for 12h.
  Automated system sends (`notifyOnce` for clinic/doctor/shared senders, `sendClinicPreferred`: confirmations, reminders,
  voice bookings, Maccabi notices, Nour summaries) now carry an `mksys-` referenceId and do NOT pause the chat, so the bot
  still answers patients who reply to them. Other sends without a reference (e.g. doctor-request replies by staff) count as human.
- Fail closed: model failure → nothing sent + flag. Send timeout → `uncertain`, never resent.

## Distress / self-harm (both lines)

`lib/line-wa/distress.ts`, checked before every other route on both lines (before urgent, privacy and the model), Hebrew and
Arabic incl. colloquial forms (להתאבד, אני רוצה למות, פגיעה עצמית, انتحر، بنتحر، بدي أموت، بدي أقتل حالي, …; Arabic letter
variants folded). Figures of speech ("تلفوني على وشك الإنهيار عم بنتحر") are treated as distress on purpose (safe side), so the
reply is a calm, gentle template: ERAN 1201 (24/7, anonymous) and MDA 101, "the message was passed on". Flag `distress`
(needs_staff, shown first in the inbox with a high-priority badge), a `wa_calendar_tasks` row with reason `distress` and
`priority = 'high'` (migration `20261211180000_line_wa_distress.sql`; in mode `on` also a Google Task for the owner), no model
call. It re-flags a chat already flagged for something else. Personal line: applies to anyone, including friends, family and
unknown senders (overrides the silence). In a paused/stopped chat (a human is on it) the bot does not reply, but the flag and the
task are still recorded.

## Clinic bot

Deterministic routing first (`lib/line-wa/clinic.ts`), model only for general questions:
urgent → call the clinic 04-871-7911 / 101 + flag; MOXO/ADHD/institute → institute WhatsApp 054-402-0043 + `institute_handoff`;
blood tests → only "Wednesday 07:30–09:00" (fasting/referral/price/results → "the team will reply" + `blood_test_question`);
Wednesday evening: pediatrics is Wed 10:00–13:30 only (+ blood tests 07:30–09:00). Wed 16:00–20:00 the doctor is at the institute (ADHD clinic), even though the public site lists it under the pediatrics address; the bot says so and gives 054-402-0043. Tuesday 16:00–20:00 stays pediatrics.
prescriptions/letters/referrals/forms → acknowledge + booking-page link + `doctor_request: <kind>` + owner task;
existing appointment changes → `appointment_change` (cancel via the personal link, no self-reschedule);
call-back requests → `callback`; medical questions → no advice + `medical_question`;
booking → up to 3 real free slots from `getSlots('pediatrics')` + link (never books in chat); hours → from
`lib/booking/schedule.ts` + `clinic_day_overrides`, address from `lib/addresses.ts`. Never mentions prices or HMO rules
except those published on the site, verbatim, from the knowledge base below.

## Personal bot

- Doctors and professional colleagues (self-identification such as "אני ד״ר…", "انا الدكتور…", "معك د.…", "אני רופאה",
  hospital/department staff writing from their workplace, "مكتوب من دكتور", or a signature line "ד״ר / د. / Dr. + name" at the end;
  not patients addressing the doctor such as "שלום דוקטור" or "תודה ד״ר נמוז") → silence like friends, no flag, logged only
  as skip reason `professional` (`isProfessional` in `lib/line-wa/personal.ts`). Distress still comes first.
- Patient = phone in `clinic_patients` (phone1/phone2) or `parents`. Friends, family, unknown non-clinical senders and any
  doubt → silence, stored only, no flag, no model call, no transcription.
- Clearly clinical text (or a known patient whose message a strict classifier calls clinic/institute) → one polite redirect to
  054-349-6656 (MOXO/institute → 054-402-0043).
- Explicit insistence on the doctor, or writing again about a clinical matter after a redirect → `owner_requested`, bot stopped
  in that chat (`bot_stopped_at`), owner task. "Resume" in the inbox clears the stop.
- A patient asking for results/diagnoses/appointments → privacy note + redirect to 054-349-6656, flagged
  `private_data_request: <kind>`. A patient asking hours or how to book → the redirect plus the weekly hours/address or the
  booking link (public info only).
- The personal tab is admin-only and lists only chats where the bot acted or that were flagged.

## Knowledge base and privacy

The model answers in the name of Dr. Baseem Namouz's clinic, only from public information:

- Site knowledge — `lib/line-wa/knowledge/site.ts`: curated Hebrew/Arabic facts from magickidsinstitute.com and
  drbaseem.com (address, contact, booking, doctor requests, services, the doctor, ADHD/MOXO, private care, child
  development, emergency), each with its source URL. Hours are not copied: they come from `lib/booking/schedule.ts`
  (the test checks them against the published hours). Prices/HMO rules only where the site publishes them
  (`published_price`). Excluded: the owner's personal number, medical articles, outdated third-party listings.
- Approved FAQ — table `line_wa_knowledge` (migration `20261210120000_line_wa_knowledge.sql`). Candidates were extracted
  read-only from past staff/owner answers in both lines' chat history, anonymised (no names, phones, IDs, visit dates,
  diagnoses or results) and inserted with `approved = false`. Only `approved = true` rows (line = this line or `both`)
  reach the prompt (`loadApprovedFaq`, cached 5 minutes), scrubbed again for numbers/e-mails. The table rejects any entry
  with a 7+ digit run. To approve, edit if needed and run
  `update public.line_wa_knowledge set approved = true where slug = '<slug>';` (`approved_at` is set automatically).
  Approved FAQ answers are used only for the model's general route; deterministic routes (urgent, blood details, doctor
  requests…) are unchanged.
- Own request status — `ownRequestStatus` in `lib/line-wa/privacy.ts`: a sender asking about their OWN request (visit
  confirmation, letter, referral, prescription, form: "ביקשתי הפניה, מה קורה?", "طلبت אישור ביקור") gets "the staff is checking
  your request and will get back to you" (he/ar), flag `doctor_request_status: <kind>`, no privacy note, no model call. Results,
  diagnoses and anything about another person (or their details) are still blocked by the guard below.
- Privacy guard — `lib/line-wa/privacy.ts`. Input: requests for results, diagnoses, someone's appointment/visit, or contact
  / ID details of any person → fixed polite template (he/ar), flag `private_data_request: <results|other_person|personal_details>`,
  no model call (checked right after urgent). Output: a model reply with a phone/ID-like number or e-mail that is not a public
  clinic contact (04-871-7911, 054-349-6656, 054-402-0043, *3555, 101, magickids@magickidsinstitute.com) is never sent;
  the staff template goes out and the chat is flagged `model_needs_staff: privacy_blocked: …`. The bot never asks for an ID.

## Owner tasks (`wa_calendar_tasks`)

Flags `doctor_request`, `owner_requested`, `callback`, `distress` insert one open row per chat and reason: line, chat, first name, last 4 digits,
reason, summary (request type only, no message text). In mode `on`, `doctor_request` / `owner_requested` / `distress` are also created
right away as a Google Task for the owner (`createNourTask`, same as `POST /api/nour/create-task`) and marked `synced_at`.
Rows with `mode='on'` and `synced_at is null` are for an external calendar process; `mode='shadow'` rows are records only.
