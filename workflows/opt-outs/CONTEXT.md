# Opt-outs: a number or email that said no gets no marketing messages

One job: save who must not get marketing messages, from a customer's STOP text or a person's choice, and check it
before every campaign message.

## Inputs

- This run: a customer text and the number it came from, or the contact a person is changing, or a campaign's
  recipients
- Every run: this location's saved opt-outs

Do not load: another location's opt-outs, the AI, message history, or anything about the customer beyond the number
or email being checked.

To change this workflow, start with these files:

- [db/schema.sql](../../db/schema.sql): only `opt_outs`
- [server/lib/opt-out-keywords.ts](../../server/lib/opt-out-keywords.ts): which texts count as STOP or START
- [server/repos/opt-outs-repo.ts](../../server/repos/opt-outs-repo.ts): saving, undoing and reading opt-outs
- [server/routes/webhooks-chatwoot.ts](../../server/routes/webhooks-chatwoot.ts): only the STOP and START check
- [server/routes/contacts.ts](../../server/routes/contacts.ts): `GET /:id` (`opt_outs`), `POST /:id/opt-outs` and
  `DELETE /:id/opt-outs/:channel`
- [server/lib/sending/campaign-send.ts](../../server/lib/sending/campaign-send.ts) and
  [server/routes/campaigns.ts](../../server/routes/campaigns.ts): only the opt-out checks
- [src/features/contacts/ContactOptOuts.tsx](../../src/features/contacts/ContactOptOuts.tsx) and `optOutText` and the
  opt-out rows in [contact-workspace.ts](../../src/features/contacts/contact-workspace.ts)

## Steps

No AI takes part. The assistant and the MCP have no tool that opts anyone in or out, and the assistant never answers
a STOP or START text.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. A customer texts STOP or START | If the whole message is one of the keywords, saves or removes the opt-out for that number and adds one activity row by the customer. The text itself is kept. Nothing answers it: no assistant reply, no "incoming message" automation, no phone alert | None | None |
| 2. A person changes it | Opts out the contact's main phone or main email, or undoes an opt-out a person made, with one activity row by that person. Refuses to undo a customer's STOP | None | Clicks Opt out or Undo opt-out under Marketing messages |
| 3. A campaign starts | Skips every recipient whose number or email is opted out, saved as "opted out" | None | Starts the campaign |
| 4. A campaign reaches each recipient | Checks again just before the message, so an opt-out that arrived after the start still counts | None | None |
| 5. The contact page | Shows whether texts and email can get marketing messages, and why not | None | Reads it |

STOP words: STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, REVOKE, OPTOUT, OPT OUT. START words: START, UNSTOP. Any
letter case, with spaces and trailing punctuation ignored. A longer message that contains one of them is a normal
message.

## Rules

Rules 1 to 11 are tested against the real SQL, routes and provider adapters in a test database (PGlite), in
`server/routes/opt-outs.test.ts`. Rules 12 and 13 are tested in `src/features/contacts/contact-workspace.test.ts`.
"App" means it was checked in the web app with sample data, in a browser (`ui-proof/opt-outs` in the private project
notes).

| # | Rule | Proof |
|---|---|---|
| 1 | A text that is only a STOP word opts out that number, and the text is kept | `a customer who texts STOP is opted out...`. App |
| 2 | A longer message with "stop" in it opts nobody out | `STOP inside a longer message does not opt anyone out` |
| 3 | The opt-out adds one activity row by the customer, however many times they text STOP | `the opt-out shows in the activity as from the customer, once...` |
| 4 | START or UNSTOP opts the number back in, with an activity row by the customer | `texting START or UNSTOP opts them back in...` |
| 5 | The assistant neither drafts nor sends a reply to a STOP or START text, in either reply mode | `the assistant does not draft or send a reply to a STOP or START text`. App |
| 6 | A campaign skips an opted-out number, saved as "opted out", and still sends to everyone else | `an SMS campaign skips a number that texted STOP...`. App |
| 7 | An opt-out follows the number, not the contact. A contact whose main number changes gets messages at the new number | `an opt-out follows the number...` |
| 8 | Another location's opt-outs never count here, and are never shown here | `another location's opt-out does not count here...` |
| 9 | Someone who opts out after a campaign starts, before their turn, is skipped | `someone who opts out after a campaign starts, before their turn, is skipped` |
| 10 | A person can opt out a contact's main phone or main email, and the activity names that person | `a person can opt a contact out of texts or email...`. App |
| 11 | A person can undo an opt-out a person made, never a customer's STOP, even one sent after the person's. A contact with no phone or email, or in another location, cannot be changed | `a person can undo an opt-out a person made...`, `a customer's STOP takes over an opt-out a person made...`, `a contact with no phone or email cannot be opted out...`. App |
| 12 | The activity says it in words: "Opted out of marketing texts", "Texted STOP from (555) 010-0111", "By Riley" | `an opt-out or opt-in shows in the activity in words...`. App |
| 13 | Contact details say "Can get marketing texts", "Opted out: texted STOP" or "Opted out by the team" | `the contact details say whether each channel can get marketing messages...`. App |

## Outputs

- One `opt_outs` row per opted-out number or email in this location, with whether the customer or a person made it.
  Opting back in deletes the row
- One `timeline_events` row of type `opted_out` or `opted_in` on the contact, with the channel, address and source,
  made by the customer or the person (see [who-made-it](../who-made-it/CONTEXT.md))
- Campaign recipients saved as skipped, "opted out"
- The contact page gets `opt_outs` for the contact's numbers and emails, only in this location

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| A customer texts STOP in a sentence ("stop texting me") | Nothing: it is a normal message | Reads it and clicks Opt out |
| A customer texts STOP right as their campaign message goes out | The message may go. The opt-out is saved for every later one | Nothing |
| A text arrives with no phone number on the sender | The text is saved, nobody is opted out | Opts the contact out by hand if needed |

## Check

- Automated: `npx vitest run server/routes/opt-outs.test.ts src/features/contacts/contact-workspace.test.ts`
- In the app: with sample data, text STOP through the webhook stand-in. The contact shows "Opted out: texted STOP",
  the activity says so, no draft appears, and an SMS campaign skips them. Opt a contact out of email by hand, then
  undo it
- A person checks: whether "Marketing messages" is clear, and whether any STOP word is missing for their carriers

## Known limits

- Replies in a conversation are not blocked. Whether the team and the assistant may still reply to someone who
  texted STOP is not decided yet.
- Campaign emails have no unsubscribe link yet. Email opt-outs are made by a person.
- Automation text and email steps only log, so they do not check opt-outs yet. They must before they really send.
- Only the main phone and main email can be opted out by a person.
- The older `unsubscribed` and `dnd` tags still stop campaigns too. They are not turned into opt-outs.
- Only texts through Chatwoot are read for STOP. Any carrier-level opt-out the text provider keeps is separate.
