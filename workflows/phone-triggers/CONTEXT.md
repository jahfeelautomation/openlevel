# Phone triggers: calls and failed texts start automations once

One job: when a call ends or a text cannot be delivered, start the live automations that listen for it, once. Part of
[the phone plan](../../docs/phone/PLAN.md). "Inbound message received" already covers a customer's text
([two-way-sms](../two-way-sms/CONTEXT.md)). Automations never place a call: the existing "Create a task" step is how an
automation asks a person to call.

## Inputs

- This run: one finished call (already saved and on its contact's timeline) or one delivery word for a text we sent
- Every run: the location's live automations for the trigger

Do not load: other locations, draft automations.

To change this workflow, start with [call-triggers.ts](../../server/lib/call-triggers.ts), `recordDelivery` in
[messages-repo.ts](../../server/repos/messages-repo.ts), [webhooks-sms.ts](../../server/routes/webhooks-sms.ts), the
vocabulary in [automation-vocab.ts](../../server/lib/automation-vocab.ts) and its web mirror
[automation-meta.ts](../../src/features/automations/automation-meta.ts). Keys are in
[automation-start](../automation-start/CONTEXT.md).

## Steps

| Trigger | Starts when | Key | Contact |
|---|---|---|---|
| Call answered (`call_received`) | An inbound call finishes completed | `call_received:call:<call id>` | The caller |
| Call missed (`call_missed`) | An inbound call ends no-answer, busy or failed | `call_missed:call:<call id>` | The caller |
| Voicemail left (`voicemail_left`) | A caller leaves a message | `voicemail_left:call:<call id>` | The caller |
| Text not delivered (`text_failed`) | The carrier reports a text we sent undelivered or failed, the first time | `text_failed:message:<message id>` | The person texted |

None needs a setting. Each fires only for a location with the matching phone switch on (the webhooks are 404 otherwise).

## Rules

Code enforces these. Each proof is a test name in [phone-triggers.test.ts](../../server/routes/phone-triggers.test.ts).

| # | Rule | Proof |
|---|---|---|
| 1 | The four triggers are in the vocabulary, with labels | `the four triggers are in the vocabulary` |
| 2 | Only a finished inbound call starts a trigger, and which one follows its final status. Outgoing calls start none | `which finished inbound calls start which trigger` |
| 3 | An answered call starts "Call answered" once, even when its status arrives again | `an answered call starts "Call answered" once` |
| 4 | A voicemail starts "Voicemail left" once, and its transcript arriving later starts nothing | `a left voicemail starts "Voicemail left" once` |
| 5 | A caller who hangs up starts "Call missed", for a contact made from their number if they were new | `a caller who hangs up with no message` |
| 6 | The existing call-status webhook cannot start a second run for a call already recorded | `the status callback of the existing call webhook cannot start a second run` |
| 7 | A text the carrier could not deliver starts "Text not delivered" once, whatever further failure words follow | `a text the carrier could not deliver starts` |
| 8 | Delivered, sent, queued and unknown ids start nothing, and with texting off nothing starts | `delivered, sent and queued words start nothing`, `with texting off nothing starts` |
| 9 | A contact starts at most one "Text not delivered" run a day, so an automation that texts again to a number that cannot receive cannot loop | `a second failed text to the same contact within a day` |
| 10 | An answered call from a number nobody saved makes the contact and starts "Call answered" | `an answered call from a number nobody has saved` |

The trigger is sent again on every delivery of the same call or text. The key (the saved call or message) makes a second
send start nothing, and it lets a later delivery start the run if the first enqueue failed. A failed enqueue never breaks
the answer Twilio is waiting for.
