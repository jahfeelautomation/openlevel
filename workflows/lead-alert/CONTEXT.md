# Lead alert: text the owner about each new website lead

One job: when a public form comes in, text the owner's own cell from the location's own Twilio number so they can
call the lead back fast. It never texts the lead.

## Inputs

- This run: one public form submission (its values, the form name, the new contact)
- Every run: the location's `settings.sending.leadAlertTo` (owner's cell, E.164), `smsProvider`, `smsFrom`, and its own
  Twilio keys from the vault by name (`<slug>:twilio:account_sid`, `<slug>:twilio:auth_token`)

To change this workflow, start with [lead-alert.ts](../../server/lib/sending/lead-alert.ts) and the submit route in
[public-forms.ts](../../server/routes/public-forms.ts). The owner sets the number on the Sending settings page.

## Rules

Each proof is a test name in [lead-alert.test.ts](../../server/lib/sending/lead-alert.test.ts) or public-forms.test.ts.

| # | Rule | Proof |
|---|---|---|
| 1 | Off unless the owner saved a number | `no saved owner number sends nothing` |
| 2 | A submission whose `test` value starts with "yes" never texts | `a submission marked as a test never texts` |
| 3 | Missing keys or a provider error are reported, never thrown | `missing Twilio keys report the reason instead of throwing`, `a provider error is reported, not thrown` |
| 4 | An alert failure never breaks the lead's submit | `a submit asks for the owner lead text, and a failing alert never breaks the submit` |
| 5 | The text is short: name, phone, place, job, photos, red flags, link | `a saved owner number gets one text with the lead details and a link`, `the body stays short` |

The texts go only to the owner, but carriers still want the sending number registered (A2P 10DLC). Registering and its
fees are the owner's and Bryan's call.
