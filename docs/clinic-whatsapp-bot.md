# Pediatric clinic WhatsApp bot — "עמית המרפאה" (054-349-6656)

Inbound handling for the clinic number (UltraMsg `instance194403`). It is a separate copy of the
institute bot (`docs/institute-whatsapp-bot.md`) with its own tables, secret, caps and knowledge, so a
problem in one never touches the other. The same safety model applies: no forwarding, one reply to the
same 1:1 chat, every provider message id claimed once, own envelopes and internal numbers ignored,
atomic per-chat/global caps, human takeover pause, fail closed.

## What it answers

Only clinic information: reception hours (from `lib/booking/schedule.ts`), blood tests on Wednesday
07:30–09:00, the pediatrics booking link, the secretary phone 04-871-7911. Never prices, insurance
details, medical advice, or confirmation of appointments. MOXO / ADHD / treatments are pointed to the
institute (054-402-0043). Wednesday 16:00–20:00 the doctor is at the ADHD clinic, so no pediatric
appointment is offered then. Anything needing the doctor (prescriptions, referrals, documents, results,
existing appointment, complaint, urgent, human request) is flagged for staff with a polite holding reply.

## Environment variables (Vercel project `magickids-panel`)

| Variable | Required | Notes |
|---|---|---|
| `CLINIC_WA_WEBHOOK_SECRET` | yes | Long random string, used as `?key=`. Missing → every call is 401. |
| `CLINIC_WA_AUTOREPLY` | no | `off` \| `shadow` \| `on`. Default `shadow` (drafts only, nothing sent). |
| `CLINIC_ULTRAMSG_INSTANCE_ID` / `CLINIC_ULTRAMSG_TOKEN` | existing | Payload `instanceId` must match; sender identity (054-349-6656) is verified on every send. |
| `OPENAI_API_KEY` | existing | |
| `CLINIC_WA_IGNORE`, `CLINIC_WA_CHAT_CAP` (5), `CLINIC_WA_CHAT_WINDOW_MINUTES` (60), `CLINIC_WA_GLOBAL_CAP` (60), `CLINIC_WA_TAKEOVER_HOURS` (12), `CLINIC_WA_MODEL` | no | Same meaning as the institute variables. |

## Database

Apply `supabase/migrations/20261209120000_clinic_whatsapp_bot.sql` (tables `clinic_wa_chats`,
`clinic_wa_messages`, function `clinic_wa_reserve_reply`; service role only).

## UltraMsg setup (instance194403)

Webhook URL:

```
https://app.magickidsinstitute.com/api/whatsapp/clinic/webhook?key=<CLINIC_WA_WEBHOOK_SECRET>
```

Enable `webhook_message_received` and `webhook_message_create`; leave `message_ack` and `download_media` off.

## Rollout

1. Apply the migration; set `CLINIC_WA_WEBHOOK_SECRET` and `CLINIC_WA_AUTOREPLY=shadow`; deploy.
2. Set the webhook URL and the two events in UltraMsg.
3. Shadow: drafts are stored as `direction='bot', status='shadow'` in `clinic_wa_messages` and replies are not sent.
   Review them (there is no inbox page for the clinic yet).
4. Switch to `CLINIC_WA_AUTOREPLY=on` and redeploy.

## Kill switch

`CLINIC_WA_AUTOREPLY=off` (or `shadow`) and redeploy; or clear the webhook URL in UltraMsg; or remove
`CLINIC_WA_WEBHOOK_SECRET`. Typing in a chat from the phone pauses the bot in that chat for 12 hours.
