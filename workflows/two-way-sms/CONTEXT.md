# Two-way text: customers text a location's own Twilio number, and the team answers from the inbox

One job: take a text (or picture message) a customer sends to a location's own Twilio number, put it in
Conversations, and send a person's reply back out of that same number. This contract ends when the message is saved
or Twilio has the reply. Calls are a separate workflow. Part of [the phone plan](../../docs/phone/PLAN.md).

## Inputs

- This run: one Twilio delivery (a customer's text, or the carrier's delivery word on a text we sent), or one reply
  a person or the assistant wants to send
- Every run: the location's phone switches (`settings.phone`), its Twilio account (`<slug>:twilio:account_sid` and
  `auth_token` from the vault layer) and its number (Settings, Sending)

Do not load: other locations, other contacts' messages, any other Twilio account.

Live state stays in Postgres. The location's own Twilio keys are read by name and used only to check a signature or
to send; they are never saved, logged or returned.

To change this workflow, start with these files:

- Webhooks: [webhooks-sms.ts](../../server/routes/webhooks-sms.ts), signature in
  [twilio-signature.ts](../../server/lib/twilio-signature.ts)
- Switches: [phone-settings.ts](../../server/lib/phone-settings.ts) and `/phone` in
  [settings.ts](../../server/routes/settings.ts)
- Sending: `findTwilioTarget` in [outbound.ts](../../server/lib/outbound.ts) and
  [twilio-adapter.ts](../../server/lib/sending/twilio-adapter.ts)
- Delivery word: `recordDelivery` in [messages-repo.ts](../../server/repos/messages-repo.ts)
- STOP and START: [opt-outs](../opt-outs/CONTEXT.md)

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Turn on | Every phone switch starts off. Only an owner changes one | None. The agents login and the assistant have no way to | An owner switches Texting on for the location, after pointing Twilio's "a message comes in" and status callbacks at the two URLs below |
| 2. A text arrives | Checks the switch, then the signature over the exact URL and raw body with the location's own token, then that the Twilio account is the location's. Saves the contact (new numbers make one), the conversation and the message once | None | None |
| 3. Tell the inbox | A new contact starts "New contact" automations. A text starts the assistant draft and "Inbound message" automations, the same as a Chatwoot message | The assistant may draft a reply for a person to approve | A person reads it and replies |
| 4. Reply | Refuses unless Texting is on, the number has not texted STOP, and the sender is a person (or the assistant on a location that turned "assistant may text" on). Sends from the location's number to the customer's, saves `sending` first and the result after | Only where the location allows it | A person writes and sends, or approves a draft |
| 5. Delivery word | The carrier's status callback is kept on the message as `delivery_status`. It only moves forward and never changes the send status | None | Sees delivered or failed on the message |

URLs: `POST /api/public/sms/twilio/<location id>` (incoming text) and `POST /api/public/sms/twilio/<location id>/status`.

## Rules

Code enforces these. Each proof is a test name in [two-way-sms.test.ts](../../server/routes/two-way-sms.test.ts).

| # | Rule | Proof |
|---|---|---|
| 1 | With Texting off, both webhooks are a 404 and save nothing, even when signed | `with texting off the inbound webhook is a 404 and saves nothing` |
| 2 | A missing signature, the wrong token, a signature made for another URL or a changed body is a 401 and saves nothing | `a missing, wrong-token or wrong-url signature is a 401` |
| 3 | A delivery signed by another Twilio account is a 403 and saves nothing | `a signed delivery from a different Twilio account is a 403` |
| 4 | A text from an unknown number makes one contact, one conversation and one message, and the same MessageSid again saves nothing new and wakes nothing again | `a text from an unknown number makes a contact`, `the same MessageSid delivered twice` |
| 5 | A picture message keeps only addresses on Twilio's own https hosts | `an MMS keeps its Twilio picture links` |
| 6 | STOP opts the number out and START opts it in, with no assistant draft and no automation | `STOP opts the number out` |
| 7 | A reply goes out of the location's number with a status callback, and a refusal from Twilio saves it as failed without the token in the answer | `a person reply is sent from the location number`, `a Twilio refusal saves the message as failed` |
| 8 | With Texting off, or after STOP, a reply is refused and Twilio is not called | `with texting off, a reply is refused`, `nothing is texted to a number that texted STOP` |
| 9 | The assistant cannot text unless the location turned "assistant may text" on. A person still can | `the AI agent cannot text unless the location lets it` |
| 10 | A delivery word only moves a text forward, never changes its send status, and cannot touch another location's message with the same id | `delivery callbacks move a text forward only`, `a delivery callback cannot touch another location's message` |
| 11 | Every phone switch starts off and only an owner turns one on | `every phone switch starts off` |
| 12 | Texting someone new opens the same thread their reply would land in | `texting someone new opens the same thread` in [start-text.test.ts](../../server/routes/start-text.test.ts) |
| 13 | Texted pictures are fetched with the business's own Twilio login and shown only to signed-in staff | [twilio-files.test.ts](../../server/routes/twilio-files.test.ts) |
| 14 | A photo goes out by text only: one real JPEG, PNG or GIF up to 5 MB. Twilio reads it from an unguessable link that stops after a day. It needs `PUBLIC_APP_URL` | [send-photo.test.ts](../../server/routes/send-photo.test.ts) |
| 15 | A photo follows every texting rule above. Nothing goes out after STOP, and a repeat sends once | `no photo after STOP`, `a repeat sends once` in the same file |

## Needs Bryan (never done by this work)

Pointing a real number's Twilio webhooks here, turning Texting on for a location, and any text to a real customer.
Buying a number or registering 10DLC costs money and is his.
