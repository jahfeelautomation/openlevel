# Phone and text at GoHighLevel parity: plan

Ordered by Bryan, 2026-12-07. Everything ships switched OFF per location. Turning a feature on for a location is the owner's call.
Each location uses its own Twilio account. Credentials resolve by name from the vault layer and are never stored in code, settings or logs.

## What already exists (checked 2026-12-07, live revision 6559020)

- Outbound click-to-call that rings the operator's phone, then bridges: `server/routes/calls.ts`, `server/lib/voice/`.
- Signed Twilio call-status webhook: `server/routes/webhooks-voice.ts` (HMAC-SHA1 over the delivered URL and sorted params).
- Outbound SMS through the location's number for campaigns and automations: `server/lib/sending/`. Texting hours (8am to 9pm in the contact's state), STOP/START keywords and the opt-out table.
- Inbox: Conversations, but every message arrives and leaves through Chatwoot. There is no native Twilio inbound.
- No browser dialer, inbound call handling, voicemail, number buying or porting, 10DLC status, or call and text triggers.

## Switches (all default off, owner only, own key in `locations.settings.phone`)

`texting`, `dialer`, `inbound_calls`, plus `agent_may_text` and `agent_may_call` (the AI agent never texts or calls without an operator action unless a location turns these on).

## PR order

1. Two-way SMS and MMS, native Twilio, with signed webhooks. Signature helper shared with voice, inbound SMS and status webhooks, delivery status, native send path in Conversations, unknown number creates a contact, STOP and START, per-location switch, agent gate. (Parts 3 and 8 first half.)
2. Call and text history on the contact record, plus the call log's inbound rows. (Part 7.)
3. Inbound calls: signed voice webhook returning TwiML, business hours, voicemail with recording and transcription callbacks, missed-call text-back, recording behind a consent setting. (Parts 2 and 8.)
4. Workflow triggers and actions: inbound call, missed call, voicemail, inbound text, delivery failed; actions: send text (existing), place call task, voicemail drop is out of scope. (Part 6.)
5. Numbers: list the account's numbers, assign to users, search and buy (buy and port only build the flow, call Twilio only with a human confirm and a test-credentials guard), port request tracking. (Part 4.)
6. A2P 10DLC status read-out, quiet hours setting per location, HELP handling copy. (Part 5.)
7. Browser and mobile dialer: Twilio Voice SDK access token endpoint, TwiML app voice webhook, mute, hold, transfer, keypad in the web app, "ring my cell" kept. (Part 1.)

## Never done by this work without Bryan

Buying a number, a port order, 10DLC fees, and any live call or text to a real contact. Tests use Twilio's published test credentials shape and mocks.
