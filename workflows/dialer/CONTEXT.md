# Dialer: a team member places a call from the browser or phone app

One job: let a team member call a contact from inside OpenLevel. The member's browser or app gets a short-lived
Twilio Voice token, dials through the location's own Twilio app, and Twilio rings the customer from the member's
number into a conference room the member joins. The server can then hold the customer or bring a third person in.
The finished call reaches the contact through [call-history](../call-history/CONTEXT.md). "Ring my cell" in
[calls.ts](../../server/routes/calls.ts) is a separate path and is untouched. Part of
[the phone plan](../../docs/phone/PLAN.md).

## Inputs

- This run: one request (a token, a hold, a transfer) or one signed Twilio delivery for a dial
- Every run: the location's `dialer` switch (`settings.phone`), the member's team membership, and the location's own
  Twilio keys, including a Voice API key and a TwiML app (vault names `<slug>:twilio:api_key_sid`, `api_key_secret`,
  `twiml_app_sid`)

Do not load: other locations, other members' calls.

To change this workflow, start with these files:

- Who may dial, keys, identity: [dialer.ts](../../server/lib/dialer.ts)
- Token: [twilio-voice-token.ts](../../server/lib/twilio-voice-token.ts)
- Rooms, hold, transfer: [twilio-conference.ts](../../server/lib/twilio-conference.ts)
- Routes: [dialer.ts](../../server/routes/dialer.ts), the Twilio voice URL
  [webhooks-voice-dialer.ts](../../server/routes/webhooks-voice-dialer.ts)

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Set up | Every switch starts off. Only an owner turns on Dialer. The Voice keys and TwiML app go in the vault | None | An owner points the TwiML app's voice URL at the one below, then turns it on |
| 2. Token | Checks the switch and team membership (the agents login also needs "AI agent may call"). Returns a one-hour token for that member only, and their caller id | None | The member opens the dialer |
| 3. Dial | Checks the signature, the member, the number and the reference. Saves the call under the browser's reference, rings the customer into a room, joins the member | None | The member talks |
| 4. Answered? | Asks Twilio about the customer's side of a call this member placed | None | The member waits |
| 5. Hold, transfer | Only the member who placed a live call, and only while the switch is on | None | The member |

URL: `POST /api/public/voice/dialer/twilio/<location id>`.

## Rules

Code enforces these. Each proof is a test name in [dialer.test.ts](../../server/routes/dialer.test.ts).

- Off means 404 for Twilio and 403 for members, nothing saved or rung
- A bad signature, an outsider, the agents login without permission, a bad number or reference ring nobody
- The same reference twice rings the customer once
- Nobody but the placer holds, transfers or checks on a call, not even an owner
- No secret appears in a token response or an error
- How the call ended comes to `/status` under the same URL, so no other phone setting is needed
  (`a call from the app is reported over to the dialer itself` in [call-words.test.ts](../../server/routes/call-words.test.ts))
- With "Turn calls into text" on, the customer hears the notice first ([call-words](../call-words/CONTEXT.md))
- A phone app may be rung only while Answer calls is on and that kind of phone has a Twilio push credential in the vault
  (`<slug>:twilio:push_credential_ios`, `push_credential_android`)
- Each person decides whether calls ring their own app (`GET, PUT /dialer/ringing`). Never the agents login. Turning it
  off always works

## Needs Bryan

Setting the Voice keys, the two push credentials in Twilio, pointing a real TwiML app at the URL, turning the switch on, and a real test call.
