# Therapy and MOXO checks

## Public therapy requests
- Open /therapy/rana, /therapy/maissashakor, /therapy/hala, /therapy/lora,
  /therapy/sewar and /therapy/tagreednassrallahbn.
- Expect a request form, not a parent date or time selector.
- Retain service choices, published VAT-inclusive prices and contact details.
- Submission must remain pending therapist scheduling, not immediately book.
- Existing tracking links and scheduled appointments must remain valid.

## Therapist and staff access
- Unauthenticated admin and therapist data requests must not disclose requests.
- Authenticated scheduling, calendar collision protection and existing slot
  bookings must continue working; test locally with simulated Google.
- No production messages or test staff accounts may be created for QA.

## MOXO requests
- Open /moxo?lang=he, /moxo?lang=ar and /moxo?lang=en.
- Keep institute approval before appointment confirmation.
- Require the child's national ID and clearly ask parents
  to send the MOXO referral recommended by the diagnosing physician.
- Owner approved the additive identity migration on 2026-11-11; no upload
  endpoint or storage bucket is part of this change.
- MOXO through Maccabi (2026-11-24): a family that books an ADHD assessment
  with Maccabi and asks for a MOXO test is told, beside the MOXO choice and
  again on the confirmation screen, to send the referral from the referring
  physician on WhatsApp. The institute uses it to check eligibility for the
  test through Maccabi Sheli, and the referral must still be valid. The same
  requirement is stated in the referral box of /moxo. The calendar event of
  such a booking carries a staff reminder (lib/booking/fund-lines.ts). Text
  only: no upload, no schema change, no message is sent automatically.
  Checked by scripts/test-moxo-referral.mjs.
- Referral upload on /moxo (2026-11-24, owner request): the form has an
  optional file field for the physician's referral (photo or PDF, up to 4 MB;
  photos are reduced in the browser). The file travels with the request to
  /api/moxo/requests, its type is read from the file itself, and it is kept in
  the existing private adhd-payments bucket under moxo/<request id>/. The
  request row records referral_path, referral_type and referral_uploaded_at
  (migration 20261124120000_moxo_referral_upload.sql, additive).
  - The referral stays optional for a request that is not through Maccabi: a
    family that cannot attach a file sends it on WhatsApp as before.
  - A wrong file type or an oversized file is refused before anything is
    saved. If the file cannot be stored, or more than 40 referrals arrived in
    24 hours, the request is still saved and the family is asked to send the
    referral on WhatsApp.
  - Staff see on /admin/moxo whether a referral was attached and open it
    through a five-minute link; each opening is written to audit_log as
    moxo_referral_viewed.
  - Nothing is sent to the family automatically. Checked by
    scripts/test-moxo-referral-upload.mjs.
- Referral mandatory through Maccabi (2026-11-24, owner request): /moxo has no
  health-fund field, so the form asks "requesting the test through Maccabi".
  When it is ticked the referral file is required: the browser does not send
  the form without it and /api/moxo/requests answers 400 referral_required
  before anything is saved. The row is marked via_maccabi (migration
  20261124140000_moxo_via_maccabi.sql, one additive boolean column, default
  false) and /admin/moxo reminds staff to verify that the referral is valid
  and to check eligibility in Maccabi Sheli.
  - If the file of a Maccabi request cannot be stored (storage failure or the
    daily cap), the request is still saved and marked; staff see that the
    file is missing and ask the family for it on WhatsApp.
  - The ADHD booking page (/book/adhd) still asks for the referral on WhatsApp
    only; it has no upload field.

## General treatment requests
- /treatments remains a request-only form with contact and treatment selection.
- Require child's national ID consistently with the
  individual therapist forms, with server-side validation and staff visibility.

## Baseline observed 2026-11-11
- Rana and Maissa profiles use slots; four other enabled profiles use therapist_time.
- Rana public page visibly offers dates and time slots.
- MOXO public page offers contact details and optional date/time preferences,
  but neither a national ID field nor a referral instruction.
- Production schema has no national_id on treatment_requests or moxo_requests.
- Staff UI cannot be visually verified without an authorized staff session.

## Implemented and checked 2026-11-11
- All six enabled profiles now use therapist_time, including Rana and Maissa.
  No calendar events or existing appointments were changed.
- Additive national_id columns and service-role-only atomic submission RPCs
  applied successfully. Counts immediately before/after: 24 treatments and
  15 MOXO requests, all previous identity values remain null.
- Required 9-digit Israeli checksum validation, including Arabic and Persian
  numeral normalization. Identity never appears in parent tracking responses,
  WhatsApp URLs, or calendar notifications.
- Staff and assigned-therapist request views display the submitted ID, with
  an explicit missing-value fallback for older requests.
- MOXO referral instructions and institute WhatsApp button in Hebrew, Arabic
  and English remain visible both before submission and after confirmation.
  Form submission does not claim that the referral has been received.
- Browser QA on six therapist pages and general/MOXO pages in all three
  languages at 1360px and 375px: required identity field, no therapy time
  selectors, no horizontal overflow, no JavaScript page errors.
- Browser submissions use intercepted synthetic responses only. Therapist,
  general and MOXO success states verified; invalid identity prevents submit.
  Arabic-digit therapist submission normalizes to ASCII digits.
- PGlite executes the real SQL migrations: 27 route, scheduling, authorization,
  idempotency and migration-preservation checks pass with Google mocked.
- Existing treatment, therapist scheduling/access, MOXO hours, class email,
  intake and phone-validation checks pass. Dashboard navigation test updated
  from the legacy Rana link to the current all-therapist /admin/therapy link;
  legacy Rana page existence remains explicitly checked.
- No live test requests, notifications, temporary staff accounts or appointment
  writes were created. Staff screen visual QA remains excluded without an
  authorized staff session.

# Staff dashboard home redesign (2026-11-14)

## Existing flows that must keep working
- /admin/dashboard requires an authenticated staff user before any data loads.
- Case search: GET /admin/dashboard?q=…#case-directory opens the case
  directory with results, paging, archive view and restore.
- Every former data panel stays reachable: unified calendar with sync alert
  and sync button, today's institute appointments, calls needing follow-up
  with "טופל", pending treatment requests, cases ready to schedule and cases
  without progress with edit / archive / admin-only permanent delete.
- Intake counters link to /admin/intake by stage; seven quick links unchanged.
- A source that fails to load shows an alert and is never shown as empty.
- All 23 staff destinations stay in the navigation with current-page
  semantics and the mobile "תפריט הצוות" toggle; logout stays available.
- Other admin pages and /admin/login keep rendering.

## Requested change
- Apply the approved mockup (https://magickids-home-mockup.pplx.app):
  five-folder sidebar, breadcrumb top bar, "סקירה יומית" heading with the
  growth illustration, one KPI strip, a single prioritised "דורש טיפול"
  queue with tabs and filter, upcoming appointments, aspiration illustration,
  perspective entrance and a motion on/off control.
- No schema, API, storage or agent changes. Presentation and grouping only.

## Checked 2026-11-14 (local, synthetic data only)
- Type check clean; scripts/test-dashboard.mjs 8/8 including new checks for
  queue order, single highlighted item, preserved links and true totals.
- Browser at 1440, 1280x650, 820 and 375: no horizontal overflow, tabs,
  filter, clear, show-all, per-case actions, delete dialog positioned on the
  viewport, case search, folder toggle and restore, client navigation,
  breadcrumb, mobile menu.
- States: empty data, every source failing, calendar sync mismatch,
  assistant role. Motion: stored preference applied before paint, OS
  reduced-motion disables entrance and tilt.
- /admin/login is outside the new shell and unchanged.
- Not verifiable without an authorised staff session: the production UI
  with real data. Some admin pages cannot render against the local mock
  for reasons unrelated to this change (missing synthetic fields).

# Adult ADHD assessment track (2026-11-21)

## Existing flows that must keep working
- /onboarding/public (child intake), /questionnaire/parent/<token>,
  /questionnaire/teacher/<token> and /onboarding/status/<token> behave as
  before for every child file, including before the migration is applied:
  the child track reads intake_sessions.track on a separate, tolerant query
  and treats an unreadable column as "child".
- A child file is ready to schedule only after both the parent and the
  teacher questionnaire were submitted in full.
- Booking, the voice agent and staff appointment creation keep their gates.
- /admin/intake, /admin/sessions, the dashboard counters and the case
  directory list child files exactly as before.

## Requested change
- /adults (he / ar / en): a person aged 18–80 opens a file for their own
  assessment (name, national ID, birth date, phone, e-mail, consent) and is
  taken to /questionnaire/adult/<token>, the adult self-report.
- Self-report: background, Part A = the WHO ASRS-v1.1 six-question screener
  (official wording, unaltered, with citation and copyright notice), Part B =
  twelve institute-written items for the remaining DSM-5 symptoms, four
  childhood items, six impairment items, free text. Drafts save automatically.
- The person assessed is never shown a score. Staff see the screener result
  (original rule and the 2024 0–24 score), DSM-5 symptom counts with the adult
  threshold of five, childhood and impairment summaries, and every answer.
- An adult file needs no teacher questionnaire: it is ready to schedule once
  the self-report is submitted. The same booking and reminder paths are used.
- A returning adult continues the existing adult file (same link) and never
  receives a second one; another phone never receives the link.
- A person with an earlier child file under the same ID gets a separate adult
  file; the audit trail records the earlier patient record.
- Migration 20261121120000_adult_adhd_track.sql (additive: two enum values,
  intake_sessions.track default 'child', scores scope 'self') must be applied
  with owner approval BEFORE this code is deployed.
- Not in this change: automatic report generation and the Maccabi e-mail for
  adult files (hidden on the adult file page), and any change to the public
  marketing site.

## Checked 2026-11-21 (local, synthetic data only)
- scripts/test-adult-intake.mjs: question set integrity, published screener
  rules, DSM-5 counts, completeness, progress for both tracks, the real
  migration on PGlite (repeatable, existing rows stay 'child'), both public
  APIs end to end including refusal of child links, late drafts and a
  failing track column.
- Existing intake, booking, dashboard, voice and report checks still pass.

# Prescription renewals (2026-11-23)

## What it is
- /prescription (he / ar / en, not indexed): a family of a patient who was
  already assessed asks for a prescription to continue treatment. They fill in
  the details, pay (bank transfer or Bit) and attach the payment proof.
- One month: 300 ILS + 18% VAT = 354 ILS. Three months: 500 ILS + VAT =
  590 ILS. The form shows the base price and the amount to pay.
- /admin/prescriptions (manager only): the manager sees the request, the proof
  and any summary, and issues or rejects. Each decision sends one WhatsApp
  from the institute number and is written to the audit log.
- Paying and submitting never issues a prescription; the doctor decides.

## Rule: "known to the system" (מטופל מוכר למערכת)
Source of truth: lib/prescriptions/match.ts (recognisePatient). Every request
is classified once, on submission, as diagnosed, file_only or unknown.

Step 1 — is there a file for this person? A file counts only if one of these
holds; archived files never count:
- the national ID on the request equals the ID on the file AND a second detail
  also fits: the birth date on the file, or the phone on the request is one of
  the parents' phones on the file; or
- for older files that have no national ID: the birth date fits AND the first
  name on the file opens the name typed in the request AND the phone on the
  request is one of the parents' phones on the file.
Typing an ID alone never confirms that somebody is a patient. Phones are
compared by their last nine digits; names ignore vowel marks, punctuation,
spacing and interchangeable Arabic letter forms.

Step 2 — is an assessment at the institute documented in that file? Any one of
these is enough:
- a file (intake session) whose status is attended, moxo_pending or reported;
- a report or a doctor's clinical assessment saved on a file that was not
  cancelled;
- an appointment in the past that is not a MOXO test and was not cancelled,
  missed (no_show) or rescheduled.

Result:
- diagnosed ("known to the system"): Step 1 and Step 2 both hold. No summary
  is required.
- file_only: a file was found but no assessment is documented in it.
- unknown: no file fits the details.
- file_only and unknown are treated the same way: the request is refused
  until at least one summary of the earlier assessment is attached (image or
  PDF, up to three files). The public form shows one identical message in both
  cases and never says whether a file exists.

Enforced in two places: app/api/prescriptions/route.ts answers 409
summary_required, and the table constraint prescription_summary_required
refuses a row that is not diagnosed and has no summary.

The classification is saved on the request and shown to the manager with a
link to the matched file. It only decides whether a summary is mandatory; it
does not approve anything. Most long-standing patients have no national ID or
documented assessment in the system yet, so they will be asked for a summary.

בעברית, בקצרה: מטופל מוכר למערכת רק אם (1) תעודת הזהות שהוזנה תואמת תיק
לא מאורכב, יחד עם תאריך לידה או טלפון תואמים — ובתיקים ישנים בלי תעודת זהות:
תאריך לידה, שם פרטי וטלפון יחד; וגם (2) מתועד בתיק אבחון במכון: סטטוס תיק
attended, moxo_pending או reported, דוח או הערכת רופא שמורים, או תור עבר
שאינו MOXO ולא בוטל, לא הוחמץ ולא נדחה. כל מי שאינו מוכר חייב לצרף סיכום
אבחון קודם.

## Changing the rule
- Change lib/prescriptions/match.ts and this section together.
- scripts/test-prescriptions.mjs must keep passing, in particular "known to
  the system only with a documented assessment and a second matching detail"
  and "public request: a known patient needs no summary, anyone else must
  attach one".
- Migration 20261123120000_prescription_renewals.sql (two private tables,
  service role only) is applied in production.

# Maccabi imaging approval desk (2026-11-25)

## Existing flows that must keep working
- /admin/secretaries (admin and secretary roles): the commitment desk (Form 17)
  sends one e-mail with the attached documents to the Maccabi branch
  (shfaram@mac.org.il), reminds after 3 business days (up to 3 reminders),
  reads the replies of its own thread only, and tells the family by WhatsApp
  only when staff press the button or the reply clearly says "ready".
- The subject, body, reminder and WhatsApp text of a commitment request are
  unchanged. scripts/test-maccabi-commitments.mjs and
  scripts/test-maccabi-mail.mjs must keep passing untouched.
- The daily cron (app/api/cron/maccabi-commitments) keeps one entry point for
  both kinds of request.

## Requested change (owner, 2026-11-25)
A second desk on the same page: ask Maccabi to approve an imaging test that was
recommended for a patient, attach the recommendation, and send it to the
imaging approval centre.

- One e-mail to both addresses: DimutRequest@mac.org.il and
  ImageConsult@mac.org.il (MACCABI_IMAGING_EMAILS in
  lib/maccabi/commitment-shared.ts). The first is the address Maccabi
  publishes for CT, MRI and nuclear-scan approvals. The second was added on
  the owner's instruction and has no public source.
- The recommendation document is mandatory, in the browser and on the server
  (400 recommendation_required). Nothing is sent without it.
- Fields: imaging type (IMAGING_TYPES) and the examined area or detail.
- Maccabi states up to 5 business days for handling, so the automatic reminder
  goes out on the 6th business day (IMAGING_REMINDER_AFTER_BUSINESS_DAYS), up
  to 3 reminders. Commitment requests stay at 3 days.
- A reply on an imaging thread is never classified by the model and never
  messages the family by itself: the request moves to "reply received, to
  check" and a staff member presses "the test was approved, update the
  family". Maccabi often answers through the doctor or Maccabi Online and not
  by e-mail, so the button also works with no reply.
- Storage: two additive columns on maccabi_commitments, kind ('commitment' by
  default, or 'imaging') and recipient_email (migration
  20261125120000_maccabi_imaging_requests.sql). Without the migration the
  commitment desk works exactly as before and an imaging request is refused
  before any e-mail is sent (503 imaging_not_ready).
- Audit: maccabi_imaging_requested, plus the existing reminder, reply and
  ready actions with the kind in the metadata.
- Small related fix: the long scope address in the amber setup banner wraps
  instead of pushing the page 52px wide on a phone (it did so on main).

## Checked 2026-11-25 (local, synthetic data only, no real e-mail or WhatsApp)
- npm run test:maccabi: 23 of 23, including 12 new checks in
  scripts/test-maccabi-imaging.mjs (recipients, subject, body, reminder day,
  manual-only replies, WhatsApp text in Hebrew and Arabic, refusal on the old
  schema).
- Browser run against a local stand-in for Supabase, Gmail and UltraMsg, 29
  checks: commitment request still goes to the branch with the same subject;
  imaging request without a file is refused; with a file one e-mail goes to
  both addresses with the attachment; reminder goes to the same thread and
  addresses; a reply moves the request to manual review and sends nothing to
  the family; the staff button sends the imaging WhatsApp text; cancel; the
  two lists stay separate; desktop 1280 and phone 375 with no horizontal
  overflow and no console errors.
- Old schema run: commitment request still sent, imaging request refused with
  no e-mail.
- npx tsc --noEmit and next build pass.
- Not checked: a real e-mail to Maccabi and whether ImageConsult@mac.org.il
  accepts mail.

## Changing it
- Addresses and reminder days: lib/maccabi/commitment-shared.ts.
- E-mail and WhatsApp wording: lib/maccabi/commitments.ts (kind 'imaging').
- Keep "imaging replies are manual" unless the owner asks otherwise; the test
  "service: a Maccabi answer on an imaging request never notifies the family by
  itself; the desk confirms it" guards it.

# Maccabi drug approvals and physician appeals (2026-11-27)

## Existing flows that must keep working
- Commitment (Form 17) and imaging requests on /admin/secretaries: same
  recipients, subjects, bodies, reminders and WhatsApp texts.
  npm run test:maccabi covers both (test-maccabi-commitments, -mail, -imaging).

## Requested change (owner, 2026-11-27)
A third desk, "אישורי תרופות", with two kinds:
- drug_approval: e-mail to Drugs-approve@mac.org.il
  (MACCABI_DRUG_APPROVAL_EMAIL, published at
  https://www.maccabi4u.co.il/eligibilites/3865/). The recommending
  specialist's letter is mandatory (400 recommendation_required). The diagnosis
  and medical justification (note, at least 10 characters) are mandatory
  (400 justification_required).
- drug_appeal: a physician appeal against a decision, written in the doctor's
  first person. Reasons are mandatory (justification_required), files are
  optional. Optional appeal_of = id of the drug_approval row; its reference
  number goes into the body. Appeals go to ishurTrufut@mac.org.il
  (MACCABI_DRUG_APPEAL_EMAIL, given by the owner on 27.11.2026). If the
  constant is ever emptied, an appeal is refused with 503
  appeal_address_missing except as a test to our own mailbox, and the desk
  shows the warning and disables sending. No address is ever guessed.
- Both e-mails are signed by ד״ר בסים נמוז, רופא ילדים מומחה, מס' רישיון 108121.
- Reminder on the 6th business day (Maccabi answers within 5 working days),
  up to 3 reminders, same thread.
- Replies are never classified and never sent to the language model: every
  reply moves the row to reply_received and a person decides. "Approved"
  (ready / notify_again) sends the family the drug WhatsApp text.
- Optional family notice (notify_family, drug kinds only, never in test
  mode): one WhatsApp after the e-mail was sent and the row saved. A failure
  never fails the request. The response returns family_notice
  ('sent' | 'failed' | 'not_requested'); it is recorded in the audit
  metadata only (no column).
- Storage: migration 20261127120000_maccabi_drug_approvals.sql widens the kind
  check to four values and adds appeal_of (uuid, on delete set null). Without
  it, drug requests are refused before any e-mail (503 drugs_not_ready);
  commitment and imaging requests are unaffected.
- Audit: maccabi_drug_approval_requested / maccabi_drug_appeal_requested.

## Changing it
- Addresses, reminder days and the family WhatsApp texts (DRUG_FAMILY_TEXTS):
  lib/maccabi/commitment-shared.ts. E-mail and reminder wording:
  lib/maccabi/commitments.ts.
- scripts/test-maccabi-drugs.mjs guards the rules above, including the
  migration on PostgreSQL (PGlite).

# Child development follow-up (2026-11-25)

## Existing flows that must keep working
Measured on main before the change (local, synthetic data):
- /development: the parent registers (child, birth date, parent, mobile,
  setting, consent) and lands on the original Maccabi pages for the age;
  answers can be saved and are there again after a reload.
- Submitting the parent questionnaire opens a separate educator link (or goes
  straight to the doctor when the child is in no setting). The educator fills
  her pages; the case moves to "review" with a generated summary.
- /admin/development: list, case page, new links, document upload (referral,
  signed consent), physician approval, choice of recipient, one e-mail with
  the four files (summary, both questionnaires, referral), status "accepted",
  audit development_packet_emailed, re-open after a send to the institute
  inbox. No horizontal overflow at 375 on the registration form and the
  manager page.
- Cases from the earlier pilot (no form_version) stay readable.
- scripts/test-development.mjs, test-development-mail.mjs and
  test-development-original.mjs keep passing untouched.

## Requested change (owner, 2026-11-25)
Make the track work like the ADHD assessments: a family that registered and did
not finish can come back to the same link; the manager can send the parent a
reminder; the parent passes a link to the educator; the manager can remind the
educator; when both questionnaires are in, the referral is attached and the
packet goes to Maccabi so that the child is invited to a developmental
evaluation; the manager can edit the case page.

## What changed
- Same link, always: the personal link is kept next to its hash
  (parent_token, education_token; service role only), so the staff can show
  and resend the link a family already has. Links issued before the change
  keep working; "show link" on such a case adds a second working link and
  does not cancel the first.
- Coming back: answers are saved by themselves a moment after typing and when
  the page is hidden or closed. The device remembers the parent link
  ("המשך מילוי השאלון"). Registering again with the same mobile, birth date
  and first name continues the open case (and renews an expired link) instead
  of opening a second one. The rate limits are checked before that lookup, so
  the form cannot be used to probe for cases.
- After the parent submits: the educator link stays visible whenever the
  parent returns, with a WhatsApp share button and optional name and mobile
  of the educator (used for the staff reminder).
- Manager page: filters with counts and search; a six-step bar (registration,
  parent, educator, referral, approval, sent) with the next action in words;
  "קישורים ותזכורות" (show, copy, open, replace with confirmation; WhatsApp
  reminder in Hebrew or Arabic to the parent or the educator, sent from the
  institute number after the staff confirm the number, held for 12 hours
  after the previous one unless the staff insist); "עריכת פרטי התיק" (child,
  birth date, parent, mobile, setting, educator contact); the staff can fill
  or correct a questionnaire on the original pages and mark it completed.
  A correction never overwrites a summary the doctor edited by hand; it can
  be rebuilt on request.
- Consent wording at registration now says the questionnaires and the
  referral are passed to Maccabi after the doctor's review
  (lib/development/consent.ts, version development-consent-20261125-v2).
  Cases that agreed to the earlier wording, or were opened by the staff, show
  a notice to verify consent before sending.
- The e-mail to Maccabi (not the one to the institute inbox) adds "נבקש לזמן
  את הילד/ה להערכה התפתחותית." and the parent's name and phone for scheduling.
- Nothing is sent automatically: reminders go out only when the staff press
  and confirm, one message at a time.
- Audit: development_reminder_sent (role, language, ok; no link),
  development_case_updated, development_answers_edited,
  development_link_replaced.
- Migration 20261125150000_development_followup.sql is additive (four nullable
  columns, one check, two partial unique indexes). The code also runs without
  it: registration, questionnaires and sending work as before; the manager
  sees a note that showing the same link and reminders start after the
  database update.

## Checked 2026-11-25 (local, synthetic data only, no real e-mail or WhatsApp)
- npm run test:development: 20 of 20 plus the original-pages check, including
  15 new checks in scripts/test-development-followup.mjs.
- Browser run against a local stand-in for Supabase, Gmail and UltraMsg:
  public side 27 checks (autosave, restore, repeated registration, sibling
  with the same phone, expired link, older link, educator link and contact,
  educator flow, locked after completion, limits before lookup, foreign
  origin, phone 375); manager side 41 checks (filters, search, stage bar,
  show link, reminders he/ar with confirmation, 12-hour hold, provider down,
  missing educator mobile, replace link, editing, staff fill and completion,
  hand-edited summary kept, referral, approval, e-mail to Maccabi with the
  two new lines and four files, audit without link codes, phone 375).
- Old schema run, 15 checks: the whole existing flow to the e-mail works and
  the manager page degrades as described.
- The CI test list, npx tsc --noEmit and next build pass.
- Found and fixed on the way: the original pages pushed the questionnaire
  page 565px wider than a 375 phone screen (fieldset min-width). The markup
  on main is the same, so main most likely has it too; the baseline run only
  measured the registration form at 375, not the questionnaire.
- Not checked: a real WhatsApp reminder, a real e-mail to Maccabi, and the
  migration on the production database.

## Changing it
- Reminder wording: reminderMessage in lib/development/followup.ts (pure,
  covered by tests). Hold time: REMINDER_COOLDOWN_MS in the same file.
- Stage bar and next-action wording: caseSteps in lib/development/followup.ts.
- Consent wording: lib/development/consent.ts; bump the version with the text.
- What may be edited and when: editPlan in lib/development/followup.ts.
- Keep "no automatic messages" and "show link never cancels a link" unless
  the owner asks otherwise.

# Patient files by case state (2026-12-05)

## Existing flows that must keep working
- /admin/sessions ("תיקי מטופלים", staff only): search by child, parent or
  phone; "רק תקועים (3+ ימים)"; a row opens /admin/sessions/<id>; the
  WhatsApp button opens the staff-to-parent dialog; "תיק חדש" and
  "תיק מבוגר/ת" stay in the header.
- /admin/sessions?status=profile_ready still redirects to
  /admin/intake?stage=ready; the dashboard link
  /admin/sessions?filter=stuck still lists the stuck files.
- /admin/intake keeps its own stages and counts; "waiting" and "ready" mean
  the same thing on both pages (both use intakeProgress).
- Nothing is written: the page only reads intake_sessions, questionnaires,
  appointments and the adult track.

## Requested change (owner, 2026-12-05)
- Opening the patient files shows them divided by case state, with every
  state the process has: ממתין לשאלון הורים, ממתין לשאלון מורה, ממתין לשאלון
  הערכה עצמית (adult track), מוכן לזימון, פגישה נקבעה (a visit still ahead),
  אחרי הפגישה, ממתין לדוח (visit date passed, no report yet), התהליך הסתיים
  (report produced or file closed), בוטל.
- A card per state with its count, plus "כל התיקים"; a card opens that state
  alone (?stage=<id>). The full list is grouped under a heading per state in
  process order; finished and cancelled files are folded by default.
- Counts cover every file (the old page read only the latest 100) and follow
  the search and the "stuck" filter, so a number always equals the rows
  under it. The adult and cancelled cards appear only when such files exist.
- Old ?status=<raw status> links open the matching state.
- On a phone each file is a stacked card; there is no sideways scrolling.
- Rule: lib/intake/case-categories.ts (caseCategory); data:
  lib/intake/case-list.ts. No schema change.

## Checked 2026-12-05 (local, synthetic data only)
- node --test scripts/test-intake.mjs (category rule: every state, a past
  versus an upcoming visit, a cancelled visit returns the file to ready, a
  legacy "ready" status without two full questionnaires stays waiting).
- Browser, desktop 1440 and phone 390: counts equal rows in every section
  and sum to the total; a card filters to one state; search by name and by
  a phone typed with dashes; stuck excludes finished files; old ?status=
  link; unknown ?stage= falls back to the full list; empty result message;
  folded "finished" section opens; row link and WhatsApp dialog (nothing
  sent); no horizontal overflow, RTL.
- Not verifiable without an authorised staff session: the production page
  with real files.

# Staff booking: a year-long calendar (2026-12-05)

## Existing flows that must keep working
- "קבע פגישה" on /admin/intake and /admin/sessions/<id> (staff only): type
  (assessment 60 min when both questionnaires are in, follow-up 15 min),
  day, hour, quarter for a follow-up, location, notes, optional e-mail and
  WhatsApp confirmation with the consent check, then
  POST /api/admin/appointments/create.
- The server rules do not change: Wednesday only, 16:00/17:00/18:00/19:00
  for an assessment, quarter hours 16:00–20:00 for a follow-up, a future
  time, the questionnaire gate, the database guard against double booking
  and the Google Calendar sync.
- GET /api/admin/appointments/day-slots?date= keeps its response shape.
- Parents' public booking keeps its own 28-day horizon (HORIZON_DAYS).

## Requested change (owner, 2026-12-05)
- When booking, the owner sees the diary for the whole year and picks the
  date himself. The date list of the next four Wednesdays is replaced by a
  calendar of twelve months (the current month and the eleven after it). Every clinic Wednesday shows how many hours (assessment) or
  quarter hours (follow-up) are still free: all free, partly free, full,
  or closed by a staff override. Picking a day folds the calendar and shows
  what is already booked that day, as before.
- GET /api/admin/appointments/year-slots (staff only, read only) returns
  the summary per Wednesday, from the same sources as the day lookup
  (v_calendar_reservations, both Google calendars, clinic_day_overrides).
- If the yearly summary cannot be loaded the calendar still lets staff pick
  a Wednesday; the per-day lookup and the server remain the gate.
- Hours that already started today are shown as taken.
- No schema change; nothing new is written.
- Small fixes on the way: the confirmation box no longer overflows the
  dialog on a phone, and the hour field is full width on a phone.

## Checked 2026-12-05 (local, synthetic data only)
- tsc; test-day-availability (yearly calendar cases added), test-intake,
  test-booking, test-calendar-consistency, test-moxo-calendar,
  test-appointment-confirmations, test-confirmation-text, test-dashboard,
  test-case-actions.
- Fixture page in a browser, desktop 1440 and phone 390: twelve months,
  only Wednesdays can be picked, full/partly free/free/closed states,
  "nearest free day" shortcut, the chosen day folds the calendar and lists
  what is booked, taken hours are disabled, the chosen hour is kept when
  free on the new day, a full day cannot be booked, follow-up counts
  quarter hours, the create request is sent once, no horizontal overflow.
- Not checked: the live page with a staff session and real data.

# MOXO: Maccabi Sheli question, full payment, staff updates on WhatsApp (2026-12-05)

## Existing flows that must keep working
- Public /moxo (he/ar/en): contact details, the child's ID, optional
  preferred day and hour, consent, the physician's referral (required when
  the test is asked through Maccabi), POST /api/moxo/requests (multipart or
  JSON). The request is saved as pending; nothing is booked or sent.
- /admin/moxo (staff): pending and approved requests, the referral file
  behind a short-lived link, approval with day and hour, WhatsApp
  confirmation only after the Google Calendar sync, the sync button.
- Public /pay (he/ar/en): a closed list of payment types, home MOXO fixed
  at ₪944, an agreed amount for the others, hosted UPAY checkout, the
  status page. A payment is recorded only; it books nothing.
- /admin/payment-links: staff links and the parents' payments ledger.

## Requested change (owner, 2026-12-05)
- /moxo asks whether the patient has Maccabi Sheli and explains why: the
  test is done through Maccabi only for Maccabi Sheli members with a valid
  referral; without Maccabi Sheli the test is at full price, ₪944
  (₪800 + VAT, the price already published on the booking page).
  - "Yes": as "through Maccabi" before: the referral is required and staff
    check eligibility (via_maccabi = true).
  - "No": the form says the full price applies; after the request is saved
    the family is taken to /pay with "MOXO test at the institute"
    preselected and the amount fixed at ₪944. The payment is recorded only;
    the date is still approved by staff.
- /pay gets the fixed-price type clinic_moxo ("MOXO test at the institute").
  Needs one migration (payment_links category and the fixed amount in the
  check and in stage3_parent_checkout). No other schema change.
- /admin/moxo: each request shows the Maccabi Sheli answer and, for a
  full-price request, whether a ₪944 clinic MOXO payment from the same
  phone was received. A new "עדכון בוואטסאפ" button sends the requester an
  update from the institute number (054-402-0043) with ready answers the
  staff member can edit before sending, among them "not eligible through
  Maccabi (no Maccabi Sheli), full price". One message per click; each send
  is claimed once and audited.

## Checked (2026-12-05)
- tsc; test:upay (the migration on a real Postgres: clinic_moxo fixed at
  94400 in the function and in the check, the old unnamed rule replaced,
  the parent endpoint refuses a stated amount); test:moxo-update (ready
  replies in three languages, the message endpoint: staff and origin only,
  one send per request id, unclear sends reported and never repeated,
  audit without the text); test:moxo-referral, test:moxo-referral-upload,
  test:sarah-moxo, test:prescriptions, test:intake, test:booking,
  test:treatment-payment, test:store.
- Disconnected fixture with invented data (phone and desktop): /moxo in
  Hebrew and Arabic ("no" shows the full price and leads to /pay with the
  details filled in from this tab only; "yes" makes the referral
  mandatory), /pay with clinic_moxo in three languages (no amount field),
  /admin/moxo list and the update dialog (suggested reply per request,
  language switch, Hebrew reference text, one send), no horizontal overflow.
- Not checked: the live pages with a staff session, a real WhatsApp send,
  a real ₪944 payment. The migration must be applied before the deploy.

# MOXO: two stages, ₪472 for the first stage alone (2026-12-06)

## Existing flows that must keep working
- Everything listed under "MOXO: Maccabi Sheli question, full payment, staff
  updates on WhatsApp" above: /moxo with the Maccabi Sheli question (yes:
  referral required, no: paid test and /pay), /pay with home MOXO and clinic
  MOXO fixed at ₪944, /admin/moxo with the payment line and the WhatsApp
  update button, /admin/payment-links.

## Requested change (owner, 2026-12-06)
- The MOXO test at the institute is done in two stages: the first without
  medication, the second with medication. Both stages cost ₪944
  (₪800 + VAT); the first stage alone costs half, ₪472 (₪400 + VAT).
- The ready reply "not eligible through Maccabi" explains the two stages,
  states both prices and carries two payment links, one per choice
  (he/ar/en).
- /moxo: a family that answers "no" to Maccabi Sheli is asked which stages
  it wants (required). The answer is kept with the request
  (moxo_requests.stages, null through Maccabi and for earlier requests) and
  decides which payment type /pay opens with.
- /pay: clinic_moxo is now labelled "both stages" and stays at ₪944; a new
  fixed-price type clinic_moxo_first is ₪472. The amount is set by the
  server and by the database, never by the page.
- /admin/moxo: a paid request shows the stages that were asked for and,
  when a payment from the same phone is found, which of the two it was.
- /admin/payment-links: staff can create a link of the new type; the amount
  is filled in and fixed at ₪472.
- Two additive migrations: 20261206120000_clinic_moxo_first_stage.sql
  (payment_links category, the fixed amount in the parent rule and in
  stage3_parent_checkout) and 20261206120100_moxo_request_stages.sql (one
  nullable column). Both must be applied before the deploy: without the
  column a paid request with a stages answer is refused with 503.
- Unchanged: the home MOXO test (₪944), the Maccabi route (the stages are
  not asked there), Sarah's phone answers and the public website.

## Checked (2026-12-06)
- tsc; test:upay (both migrations on a real Postgres: clinic_moxo_first is
  47200 whatever amount is sent, a direct insert with another amount is
  refused, the parent endpoint refuses a stated amount);
  test:moxo-update (the reply in three languages: both stages, both prices,
  two links each on its own line, the prices equal to what /pay charges;
  the form asks the stages only of a paying family);
  test:moxo-referral-upload (the stages are kept for a paid request and not
  through Maccabi, any other value is refused before saving);
  test:moxo-referral, test:sarah-moxo.

# MOXO: Sarah's answers for the two stages, and the sender number in the staff update (2026-12-06)

## Existing flows that must keep working
- Everything listed under "MOXO: two stages, ₪472 for the first stage alone"
  above.
- /admin/moxo "update on WhatsApp": one message per click, the same
  request_id never sends twice, an unclear send is locked, the audit record
  keeps the reply key and length and never the text.
- Sarah on the phone (agents/sarah/prompt.md, pushed to ElevenLabs only by
  `npm run agents:push` after a merge) and the institute WhatsApp bot
  (lib/institute-wa/reply.ts): no medical advice, no confirmed appointments,
  no eligibility decisions.

## Requested change (owner, 2026-12-06)
- Sarah's answers about the MOXO test at the institute now say: two stages
  (first without medication, second with medication); free through Maccabi
  only for Maccabi Sheli members with a valid referral, checked by the staff;
  otherwise ₪944 for both stages or ₪472 for the first stage alone; payment
  does not book an appointment; no instruction to start, stop or change
  medication. The same facts are in the WhatsApp bot's knowledge.
- /admin/moxo update dialog: a "sender number" list in the same row as the
  send button, so the one dialog holds the reply, the text and the number it
  leaves from. The institute number
  054-402-0043 is first and is chosen every time the dialog opens; the
  doctor's number 050-995-5137 and the pediatric clinic number 054-349-6656
  can be picked instead. The chosen number is verified before sending and is
  never swapped for another; a number that is not connected is reported and
  the staff member may choose again. The audit record keeps the sender.
- No database change. The endpoint accepts `sender` (institute by default),
  so a page loaded before the deploy keeps sending from the institute number.
- Unchanged: the ADHD booking page copy (still ₪944 only), the home MOXO
  test, the doctor-requests WhatsApp dialog (doctor/clinic/institute numbers).

## Checked (2026-12-06)
- tsc; test:moxo-update (sender order and numbers, each listed sender reaches
  the send unchanged, an unlisted sender is refused before sending, a
  disconnected number is reported and nothing leaves from another number);
  test:sarah-moxo, test:institute-wa, test:institute-wa-panel,
  test:moxo-referral, test:moxo-referral-upload.
- Disconnected preview with synthetic data: the dialog opens on the institute
  number, a send from the institute and from the doctor's number carries the
  matching `sender`, a disconnected number shows the message and leaves the
  dialog usable, phone width has no horizontal overflow.
- Not checked: the live page with a staff session, a real WhatsApp send from
  each number, a live phone call with Sarah after the push to ElevenLabs.

# ADHD booking page: choosing the MOXO stages (2026-12-06)

## Existing flows that must keep working
- /book/adhd: Maccabi families book without paying in advance; Clalit,
  Meuhedet, Leumit and private families pay first (card through UPAY, or bank
  transfer / Bit with a proof the staff verify) and then get a personal link
  to choose a time. The owner asked to leave the way of paying and the order
  of the steps as they are.
- Card payment: the amount is set by the server, a verified payment approves
  the request exactly once, a wrong amount goes to manual review.
- /admin/adhd-payments, the calendar event of a booking (fund, MOXO, payment
  lines) and the referral reminder for MOXO through Maccabi.

## Requested change (owner, 2026-12-06)
- Add only the choice of MOXO stages to the booking page.
- Paying families: the MOXO tick in the price table became three choices:
  no MOXO test (chosen at first, as before), both stages (+₪944) or the first
  stage alone (+₪472). The total follows the choice: ₪1,416, ₪2,360 or
  ₪1,888. The choice is sent with the card request and with the proof, the
  server sets the amount from it, and it is kept with the request
  (adhd_payment_requests.moxo_stages; null without MOXO and for earlier
  requests, which paid for both stages).
- Maccabi families without Maccabi Sheli who ask for MOXO: the note explains
  the two stages and the family may mark which it wants (optional, nothing is
  charged on the page; the secretary arranges payment as before). The choice
  is written in the calendar event for the staff.
- /admin/adhd-payments and the calendar event state the stages.
- One additive migration, 20261206160000_adhd_payment_moxo_stages.sql (one
  nullable column with two allowed values, only together with MOXO). It must
  be applied before the deploy: the page, the card flow and the admin page
  read and write the column.
- A page loaded before the deploy sends no stages and is priced for both, as
  before.
- Unchanged: the price of the assessment and of the follow-up visit, the
  payment methods, the Maccabi route, /moxo and /pay.

## Checked (2026-12-06)
- tsc; test:upay (the migration on a real Postgres: first stage ₪1,888 and
  its description at UPAY, switching the stages retires the earlier attempt,
  a verified ₪1,888 approves a first-stage request and never a request for
  both stages, an earlier request without stages is approved at ₪2,360, the
  column refuses other values and stages without MOXO); test:moxo-referral
  (calendar lines per fund and choice); test:booking, test:sarah-moxo.
- Disconnected preview with synthetic data, phone width, he/ar/en: three
  choices with no MOXO chosen at first, the MOXO line and the total follow
  the choice, arrow keys move inside the group, the card request and the
  proof carry the choice, the Maccabi box shows the two optional choices, no
  horizontal overflow.
- Not checked: the live page, a real card payment of ₪1,888, a real booking
  that writes the stages to the calendar.

# MOXO through Maccabi is not free: ₪27.10 for Maccabi Sheli members (2026-12-06)

## Existing flows that must keep working
- Everything listed under "MOXO: two stages, ₪472 for the first stage alone"
  and "MOXO: Sarah's answers for the two stages" above.

## Requested change (owner, 2026-12-06)
- Correction by the owner: through Maccabi the MOXO test is not free. A
  Maccabi Sheli member with a valid referral pays ₪27.10 for the test, at the
  institute or by credit card through a link received at the time of the
  test. Without Maccabi Sheli the test stays at full price (₪944 both stages,
  ₪472 the first stage alone).
- Every text that called the test free now states the ₪27.10: the "why we
  ask" line on /moxo and the label of the "no" answer ("full price"), the
  Maccabi box on /book/adhd (the price is now shown with and without Maccabi
  Sheli), the WhatsApp bot's knowledge and Sarah's prompt (pushed to
  ElevenLabs only by `npm run agents:push` after a merge).
- Text only: no database change, nothing is charged by the pages, no new
  payment type. The staff send the card link as they do today.
- Decided 2026-12-06 (Dr. Namouz): the ₪27.10 applies only to Maccabi Sheli
  members and covers both stages together; the texts now say so.

## Checked (2026-12-06)
- tsc; test:moxo-referral (no surface calls the test free, each states
  ₪27.10 and the full prices), test:sarah-moxo, test:moxo-update,
  test:moxo-referral-upload, test:institute-wa, test:booking.
- Not checked: the live pages, a live call with Sarah, a live bot answer.

# UPAY: WhatsApp answer to the payer, with the MOXO time link (2026-12-11)

## Existing flows that must keep working
- /pay and staff payment links: checkout, IPN and browser return, settlement,
  review states, the admin ledger, redaction after 30 days.
- Treatment payment step (its own confirmation), prescription renewal by card,
  ADHD booking payment, shop orders: unchanged, no new message.
- /moxo without `paid=1`: the Maccabi Sheli question, the stages question,
  the mandatory referral, the move to /pay after a paid request.
- /admin/moxo: matching a payment to a request by the mobile number.

## Requested change (owner, 2026-12-11)
- When a payment arrives through UPAY the system identifies the payer and
  sends a WhatsApp message according to the payment's status, and a link to
  choose the service's time when the time that was asked for has passed.
  Trigger: a parent paid ₪472 for the first MOXO stage on /pay and received
  nothing until staff wrote by hand four hours later; the first time he had
  asked for had passed while he was abroad.
- New `lib/payments/payer-receipt.ts`, called after settlement (IPN, return,
  reconcile) and from the reconcile run for declined charges and retries.
  Flag `UPAY_PAYER_WHATSAPP_ENABLED` (off). Outbox key
  `pay-receipt:<payment>:<paid|declined|review>` in clinic_notifications.
- /moxo accepts `paid=1&stages=first|both`: the family only chooses a day and
  hour; no health-fund question, no move to /pay, a note that the payment was
  already received. The request is saved as a paid request with the stages.
  The day and hour are mandatory there (optional in the ordinary form).
- No database change. No change to the public site.

## Checked (2026-12-11)
- tsc; test:upay (with test-payer-receipt: outcomes and time windows, the
  three languages, the appointment states, one send per outcome, flag off),
  test:moxo-update, test:moxo-referral-upload, test:treatment-payment.
- Not checked: a real payment, a real WhatsApp send, the live /moxo page.

# MOXO: days without tests are not offered (2026-12-11)

## Existing flows that must keep working
- Everything under "UPAY: WhatsApp answer to the payer" above.
- /moxo and /admin/moxo: Tuesdays and Thursdays 09:00-13:00 for every other
  day; approval, calendar sync and the confirmation message unchanged.
- ADHD assessment appointments are not touched.

## Requested change (owner, 2026-12-11)
- No MOXO times on 24-25.12.2026 and 30-31.12.2026; families may choose any
  other day and hour.
- One list in `lib/moxo/closed-dates.ts`. The days are left out of the day
  list on /moxo and in the staff approval form, the request API refuses them,
  and the payer message does not quote a requested time on such a day: it
  says no tests are held then and links to the form to choose another.
- No database change. Requests already saved for these days are not changed.

## Checked (2026-12-11)
- tsc; test:upay (closed days: list, form days, server refusal, message),
  test:moxo-update, test:moxo-referral-upload.
- test-parent-booking fails on main as well (a date-dependent count at line
  72), unrelated to this change.
- Not checked: the live pages, a real send.
