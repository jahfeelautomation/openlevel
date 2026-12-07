# Call history: a finished call appears once on its contact

One job: link each call the provider reports to the contact who owns that number, and put the finished call on that
contact's timeline exactly once. Texts already reach the timeline through [two-way-sms](../two-way-sms/CONTEXT.md).
Part of [the phone plan](../../docs/phone/PLAN.md).

## Inputs

- This run: one call event already verified by [webhooks-voice.ts](../../server/routes/webhooks-voice.ts)
- Every run: the location's contacts' phone numbers (normalized the way contacts store them)

Do not load: other locations' contacts or calls.

To change this workflow, start with `upsertExternal` and `recordHistory` in
[calls-repo.ts](../../server/repos/calls-repo.ts), the `timeline_one_call_event` index in
[schema.sql](../../db/schema.sql), and the row text in [contact-workspace.ts](../../src/features/contacts/contact-workspace.ts).

## Rules

Code enforces these. Each proof is a test name in [call-history.test.ts](../../server/routes/call-history.test.ts) or
[call-history.test.ts](../../src/features/contacts/call-history.test.ts).

| # | Rule | Proof |
|---|---|---|
| 1 | A call is linked to the oldest unarchived contact in this location with the customer's number: the caller on an inbound call, the dialled number on an outbound one. A number nobody has links to no one | `an inbound call from a known number is linked`, `an outbound call is linked by the number it dialled`, `a call from an unknown number has no contact` |
| 2 | Nothing is added to the timeline while a call is ringing or in progress | `nothing is added while a call is still ringing` |
| 3 | A finished call (completed, failed, busy, no answer) with a contact adds one row. A repeated or racing delivery adds none, and a later delivery with the length, summary or recording (Vapi) refreshes that one row | `a finished call adds one timeline row`, `a call that ends before its length and summary arrive` |
| 4 | A late delivery cannot undo a finished call or change what its row says | `a late ringing delivery cannot undo a finished call` |
| 5 | Another location with the same number never links to or shows this location's call | `the second location with the same number never gets the call` |
| 6 | The row reads in words: answered with its length, missed, or not answered | the web test `call rows read in words` |
