# Opt-outs: a number or email that said no gets no marketing messages

One job: save who must not get marketing messages, from a customer's STOP text, an email's unsubscribe link or a
person's choice, and check it before every campaign message.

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
- [server/repos/messages-repo.ts](../../server/repos/messages-repo.ts): only `insertInbound`'s `textOptChange`, which saves a STOP or START with its message
- [server/routes/public-unsubscribe.ts](../../server/routes/public-unsubscribe.ts) and
  [server/lib/unsubscribe-page.ts](../../server/lib/unsubscribe-page.ts): the unsubscribe link's page
- [server/routes/contacts.ts](../../server/routes/contacts.ts): `GET /:id` (`opt_outs`), `POST /:id/opt-outs` and
  `DELETE /:id/opt-outs/:channel`
- [server/lib/sending/campaign-send.ts](../../server/lib/sending/campaign-send.ts) and
  [server/routes/campaigns.ts](../../server/routes/campaigns.ts): only the opt-out checks
- [server/lib/text-opt-out.ts](../../server/lib/text-opt-out.ts): `textsBlocked`, the one check every text path uses,
  called from [server/lib/outbound.ts](../../server/lib/outbound.ts), [server/jobs/agent-reply.ts](../../server/jobs/agent-reply.ts)
  and `prepareText` in [server/lib/operator-tools.ts](../../server/lib/operator-tools.ts)
- [src/features/contacts/ContactOptOuts.tsx](../../src/features/contacts/ContactOptOuts.tsx) and `optOutText` and the
  opt-out rows in [contact-workspace.ts](../../src/features/contacts/contact-workspace.ts)

## Steps

No AI takes part in opting in or out. The assistant and the MCP have no tool that opts anyone in or out, and the
assistant never answers a STOP or START text. After a STOP, the assistant writes no reply and cannot propose a text.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. A customer texts STOP or START | If the whole message is one of the keywords, saves or removes the opt-out for that number and adds one activity row by the customer. The text itself is kept. Nothing answers it: no assistant reply, no "incoming message" automation, no phone alert | None | None |
| 2. A person changes it | Opts out the contact's main phone or main email, or undoes an opt-out a person made, with one activity row by that person. Refuses to undo a customer's STOP | None | Clicks Opt out or Undo opt-out under Marketing messages |
| 2b. A customer uses an email's unsubscribe link | Opening it only asks, so a mail scanner that opens links unsubscribes nobody. The Unsubscribe button, or a mail app's one-click unsubscribe, opts that email out with one activity row by the customer. A link that was never sent, or used with another location, shows not found | None | None |
| 3. A campaign starts | Skips every recipient whose number or email is opted out, saved as "opted out" | None | Starts the campaign |
| 4. A campaign reaches each recipient | Checks again just before the message, so an opt-out that arrived after the start still counts. Each email ends with its own unsubscribe link and carries one-click unsubscribe headers | None | None |
| 5. The contact page | Shows whether texts and email can get marketing messages, and why not | None | Reads it |
| 6. Anyone tries to text someone who texted STOP | Refuses every text: a team reply, approving a draft, the assistant's text and an autonomous reply. Nothing is saved or sent and a waiting draft is not used up. The assistant writes no draft for their new messages. The conversation shows "This person texted STOP..." instead of the reply box. Texting START undoes it | Writes nothing | Reads the notice |

STOP words: STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, REVOKE, OPTOUT, OPT OUT. START words: START, UNSTOP. Any
letter case, with spaces and trailing punctuation ignored. A longer message that contains one of them is a normal
message.

## Rules

Rules 19 to 25 are tested in `server/routes/stop-blocks-replies.test.ts`. Rules 1 to 11 are tested against the real SQL, routes and provider adapters in a test database (PGlite), in
`server/routes/opt-outs.test.ts`, and rules 14 to 18 in `server/routes/unsubscribe.test.ts`. The start-time skip in
rule 6 is also tested on its own in `server/lib/sending/campaign-send.test.ts`. Rules 12 and 13 are tested in `src/features/contacts/contact-workspace.test.ts`.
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
| 13 | Contact details say "Can get marketing texts", "Opted out: texted STOP", "Opted out: unsubscribe link" or "Opted out by the team" | `the contact details say whether each channel can get marketing messages...`. App |
| 14 | Every campaign email ends with its own unsubscribe link, naming the business, and carries one-click unsubscribe headers. A text campaign gets no link | `every campaign email ends with its own unsubscribe link...`, `a text campaign gets no email unsubscribe link`. App |
| 15 | Opening the link only asks. Nothing changes until the button is pressed | `opening the link only asks...`. App |
| 16 | The button or a mail app's one-click opts that email out, with one activity row by the customer | `pressing the button, or a mail app one-click...`. App |
| 17 | Using the link twice opts out once, and the next campaign skips that email. A person cannot undo it, even when they had opted the email out first | `using the link twice opts out once...`, `a person cannot undo an unsubscribe the customer made`, `an unsubscribe takes over an opt-out a person made...` |
| 18 | A made-up link, or a real one with another location in it, shows not found and changes nothing | `a made-up link, or one with another location in it...` |
| 19 | After STOP, a team reply is refused with the plain reason, saved nowhere and never sent | `after STOP, a team reply is refused...`. App |
| 20 | After STOP, approving a draft written before it is refused, and the draft is not used up | `after STOP, approving a draft...` |
| 21 | After STOP, the assistant writes no draft for a new message, in approve-first or autonomous mode, and nothing is sent | `after STOP, the assistant drafts nothing...`. App |
| 22 | The assistant cannot propose or send a text to someone who texted STOP | `send_text refuses to propose a text to someone who texted STOP...` (operator-tools.test.ts) |
| 23 | An opt-out a person made blocks texts too | `an opt-out a person made also blocks replies` |
| 24 | After START, texts can be sent again. Another contact's STOP, or a STOP saved in another location, blocks nothing here | `after START, replies can be sent again`, `another contact's STOP...`, `a STOP saved in another location...` |
| 25 | The conversation says texts are blocked, so the page shows the notice instead of the reply box | `the conversation says whether texts are blocked...`. App |
| 26 | A STOP or START is saved in the same database statement as its message, so a failure saves neither and the provider's retry saves both. A STOP is never lost to a duplicate retry | `stop-durable.test.ts` (the database fails part-way, then the same message is retried) |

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

- Automated: `npx vitest run server/routes/opt-outs.test.ts src/features/contacts/contact-workspace.test.ts server/routes/stop-blocks-replies.test.ts server/lib/operator-tools.test.ts`
- In the app: with sample data, text STOP through the webhook stand-in. The contact shows "Opted out: texted STOP",
  the activity says so, no draft appears, and an SMS campaign skips them. Opt a contact out of email by hand, then
  undo it
- A person checks: whether "Marketing messages" is clear, and whether any STOP word is missing for their carriers

## Known limits

- Every Chatwoot conversation counts as texting, so a STOP also blocks replies in an email conversation with the same
  person. That is the safe side.
- Text campaigns do not add "Reply STOP to opt out" to messages.
- The unsubscribe page is in English only and has no way to opt back in. A customer who wants emails again asks
  the business.
- Automation text and email steps check these opt-outs, and the `unsubscribed` and `dnd` tags, before they really
  send. An automation email's unsubscribe link saves an opt-out here (workflows/automation-send).
- Only the main phone and main email can be opted out by a person.
- The older `unsubscribed` and `dnd` tags still stop campaigns too. They are not turned into opt-outs.
- Only texts through Chatwoot are read for STOP. Any carrier-level opt-out the text provider keeps is separate.
