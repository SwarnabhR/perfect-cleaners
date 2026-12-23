# SMS setup (MSG91)

All texts go out through [MSG91](https://msg91.com). The older "91msg.com" integration
this file used to describe was never switched on and has been removed.

| What | Where |
|---|---|
| Sending code | `apps/web/src/lib/msg91-sms.ts` |
| Message wording + history | `apps/web/src/lib/notify-sms.ts` (every send is recorded in `notifications`) |
| Key | `MSG91_AUTH_KEY` in Vercel and `apps/web/.env.local` |
| Sender ID | `PCLNRS` (`SENDER_ID` in `msg91-sms.ts`) |

## Before texts reach real phones

Indian operators block business texts that are not registered (DLT):

1. Register the business on an operator's DLT portal.
2. Get the sender ID `PCLNRS` approved. If a different one is approved, change `SENDER_ID`.
3. Register one template per message in `buildMessage()` (`notify-sms.ts`): approval, car cleaned,
   weekly reminder, payment reminder, cleaning missed. The wording has to match the registered
   template, so change both together.
4. Add the approved templates in the MSG91 dashboard.

An unregistered text can be accepted by MSG91 and still never be delivered, so "sent" in the
admin Notifications page means MSG91 took it, not that the resident received it. Check one
message of each type on a real phone.

Leaving `MSG91_AUTH_KEY` empty turns sending off: each message is recorded as failed and nobody is texted.
