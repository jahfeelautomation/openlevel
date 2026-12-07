# Phone compliance: quiet hours, HELP, and 10DLC status

One job: keep a location's texting inside the rules. Quiet hours can only be made stricter than the federal 8am to 9pm
window. A customer who texts HELP gets a reply that names the business and how to stop. The owner can read the A2P
10DLC registration status from their own Twilio account. STOP and START are in [opt-outs](../opt-outs/CONTEXT.md).
Part of [the phone plan](../../docs/phone/PLAN.md).

## Inputs

- This run: a text, an automation or text-back about to send, or an owner's request
- Every run: the location's `settings.phoneCompliance` (quiet hours, HELP words), its name, and for the status read-out its
  own Twilio keys

To change this workflow, start with [phone-compliance.ts](../../server/lib/phone-compliance.ts),
`textingWindow` in [automation-send.ts](../../server/lib/sending/automation-send.ts), the HELP branch in
[webhooks-sms.ts](../../server/routes/webhooks-sms.ts), [twilio-a2p.ts](../../server/lib/twilio-a2p.ts) and the
`/phone-compliance` routes in [settings.ts](../../server/routes/settings.ts).

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Set the rules | Stores quiet hours (from, until, whole hours inside 8 to 21) and optional HELP words. Only an owner changes them | None | An owner narrows the hours and writes the HELP reply |
| 2. Every automated text | Waits for the quiet hours in the contact's state (the business's time zone when it is not known, for a text-back). A contact with no state is skipped for automations | None | None |
| 3. HELP or INFO arrives | Answers in the reply to Twilio with the owner's words, or a default naming the business and STOP. Saves the reply, and does not also wake the assistant | None | Sees the message and our reply |
| 4. Status | Reads brand and campaign registration from Twilio, read-only and free, and says registered, pending, failed or not registered | None | Reads it |

If the number's Twilio Messaging Service has Advanced Opt-Out switched on, Twilio sends its own HELP reply as well as ours: turn one off. Brands live on the primary Twilio account, so a location using a subaccount's keys may see no brands here.

Registering for 10DLC costs a brand fee and a campaign fee. It is not built here: it is Bryan's call when and for whom.

## Rules

Code enforces these. Each proof is a test name in [phone-compliance.test.ts](../../server/routes/phone-compliance.test.ts).

| # | Rule | Proof |
|---|---|---|
| 1 | HELP and INFO count only as the whole message | `HELP and INFO are keywords only on their own` |
| 2 | HELP gets the default or the owner's reply, escaped, saved, and without an assistant draft. An ordinary message gets no automatic reply | `HELP gets the default reply`, `the owner's own HELP words are used and escaped` |
| 3 | STOP still opts out and gets no reply from us. A repeated HELP delivery answers once | `STOP still opts out and gets no reply` |
| 4 | Quiet hours can only be narrowed inside 8am to 9pm. Stored values outside it, or backwards, are ignored | `quiet hours can only be narrowed` |
| 5 | Automation texts and missed-call text-back follow the location's hours | `the texting window follows the location's own hours`, `missed-call text-back respects the location's quiet hours` |
| 6 | Changing the rules is owner-only, refuses widening or backwards hours, and drops forbidden characters | `texting rules are owner-only` |
| 7 | A number that texted STOP gets no HELP reply and none is saved. Changing one end of the hours is checked against the other and refused if it would leave a backwards pair | `a number that texted STOP gets no HELP reply`, `changing one end of the hours is checked` |
| 8 | The 10DLC summary reads registered, pending, failed or not registered. Without keys it says unknown, and a Twilio error never shows the token | `the 10DLC summary reads`, `the 10DLC route reports status` |

## Needs Bryan (never done by this work)

10DLC registration (fees) and the decision to require it before a location may text.
