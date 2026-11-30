# UPAY: institute payment links and renewal requests

Stage 3 is off by default. It adds admin-created institute payment links, a public `/pay` entry for payments started by a parent, and optional card checkout for prescription-renewal requests. Bank transfer and Bit remain available and still require proof. An accepted card payment for a prescription moves the request to the existing doctor-review queue; it never issues a prescription or sends a message.

## Rollout controls

- **`UPAY_PAYMENT_LINKS_ENABLED=1`** allows staff to create and rotate payment links and parents to start these payments.
- **`UPAY_PRESCRIPTION_CARD_ENABLED=1`** offers card at renewal checkout.
- **`UPAY_PARENT_PAY_ENABLED=1`** offers self-service payments on `/pay` in Hebrew, Arabic and English. The server fixes home MOXO at ₪944; therapy, classes, home/telephone consultations, pediatric medical support abroad and other institute services accept explicitly agreed amounts from ₪1–5,000. ADHD booking and prescription renewal link to their existing forms.
- **`UPAY_TREATMENT_CONFIRMATION_LINK_ENABLED=1`** (off by default; enable only after message wording is approved) adds a payment line to the existing Hebrew “meeting scheduled” WhatsApp. It links to `/pay` with therapy preselected but no personal details or amount. Requires `UPAY_PARENT_PAY_ENABLED=1` and UPAY to be configured; it does not start a new send.
- **`UPAY_STAGE3_ACCEPT_NULL_CURRENCY=1`** is an independent, default-off policy gate for both new purposes. The Stage 2 flag does not affect them. With this gate off, an otherwise matching capture with no currency goes to staff review. Enabling it requires the owner’s explicit decision, and does not change already recorded review cases.

Existing UPAY configuration and `BOOKING_HASH_SECRET` are required for new checkouts. Apply the one Stage 3 migration only in an explicitly authorized release. Verify that `UPAY_PUBLIC_BASE_URL` points to the same trusted HTTPS application origin used to start the payment, so the first-party status cookie works after redirect. Disabling features stops new starts without disabling tracking of already issued attempts. The existing authenticated UPAY reconcile endpoint has a separate leased, bounded Stage 3 lane.

## Operational limits and staff handling

- **Hosted checkout** is a browser-submitted form. Server-side verification prevents fulfilling a wrong or ambiguous amount, but cannot physically prevent someone modifying the posted values or replaying an already-issued form and being charged by UPAY. Do not treat verification as a guarantee of one provider charge.
- **Parent-initiated payments** appear in the same admin ledger with their source, payer, child and phone. A declared amount is not proof of a debt, balance or entitlement. Accepted payments are recorded only; they do not schedule anything, open an assessment or approve a prescription. A repeated operation key cannot create a fresh checkout, retrieve the earlier form or authenticate a status lookup. The nonsecret, tab-local attempt marker blocks new submissions on reload or Back for up to 45 days and holds no payer information or hosted form. A verified paid status for the same attempt enables an explicit separate-payment action. If status cannot be authenticated, refer the parent to staff instead of asking them to try again. A different tab, browser or device is not a global duplicate check.
- **Treatment prefill** is available only to admins from the existing treatment-request card. It copies the contact name, phone and the unambiguous server catalog price when found; the admin can change all fields and deliberately create the link. If the price isn't known, the amount stays blank. This creates no settlement binding to the appointment.
- **Review** is explicit for mismatches, additional captures and charges discovered too late for automatic processing. Staff should look up the reference in UPAY to verify captured amounts and cashier IDs. Fixes and refunds remain manual. The post-paid scan is best effort, bounded to 30 days, and does not replace manual review or modify the original credit. Active/expired unsettled attempts are scanned for 45 days, while callbacks can still trigger verification later.
- **Links** expire after 14 days. The admin receives the bearer URL only once per creation or rotation, and can share it manually. Staff can rotate an unused link or revoke it. An already-issued form can still be submitted; a revoked or expired attempt never fulfills automatically after closure. Abandoned links have personal contact fields cleared after 30 days, once a recent lookup has found no transaction or a decline if checkout was opened.
- **Prescription delays** leave the request out of the clinical decision queue until payment settles. After staff handle a payment marked for review externally, they can select “סיום בדיקת תשלום” to let the family submit a new request. Closure is audited; it does not refund, issue, send, or erase the ledger. Do not advise paying again while an attempt is unresolved.
- **Excluded**: Maccabi card-at-visit, online shop, and any change to in-clinic Maccabi MOXO. Pediatric medical support abroad accepts an agreed amount entered manually in ILS; USD quotes are never copied or automatically converted. The admin MOXO-at-home preset is editable; the parent self-service amount is fixed at ₪944. Neither is an in-clinic MOXO price.

Local regression command: `npm run test:upay && npm run test:prescriptions`. These tests use data fixtures and no live UPAY or messaging requests.

## Public-site follow-up, copy only

The public-site repository is unchanged. After the corresponding payment flags are approved, review these texts in the public site's `src/copy.mjs` and rebuild its language variants separately:

- **MOXO at home** (`moxo-home.html`, `hm.step2`, `hm.step3`): say that the ₪944 payment is through the institute via UPAY; distinguish payment from the later delivery of test access.
- **Home visits and phone consultations** (`private-care.html`, `p.help`, `p.note`, `p.draft`): distinguish scheduling/contact from billing. The current WhatsApp draft in `private-care.js` goes to the pediatric clinic for these two categories. Clarify that after the price is agreed, payment goes through the institute via UPAY, and does not book the visit or call.
- **Institute treatments** (`treatments.html`, `u.treatmentFlow`): say that scheduling remains with the therapist and payment goes through the institute. The payment does not validate or change the booking.
- **Pediatric support abroad** (the `abroad-card.js` quote/notice): distinguish the displayed USD proposal from a separately agreed ILS amount to be entered for payment through the institute; do not imply a currency conversion.
