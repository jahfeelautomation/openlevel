# Assistant: ask the CRM anything, and approve what it prepares

One job: answer a team member's question from this business's own records, show where the answer came from, and prepare
changes that happen only when a person confirms them.

## Inputs

- This run: the question, the chat so far (only who said what), and whatever the Assistant looks up to answer it
- Every run: the location (sub-account), its time zone, today's date, and the location's AI setting

Do not load: other locations, texts that failed to send, or anything the Assistant did not look up.

To change this workflow, start with these files:

- [server/lib/operator-assistant.ts](../../server/lib/operator-assistant.ts): one question, from asking to answering
- [server/lib/operator-tools.ts](../../server/lib/operator-tools.ts): the list of look-ups and changes, and the one place a
  confirmed change is made
- [server/lib/operator-lookups.ts](../../server/lib/operator-lookups.ts): history, waiting replies, quiet deals, calls and
  invoices, and the source tags
- [server/lib/operator-text.ts](../../server/lib/operator-text.ts): how a confirmed text goes out
- [server/routes/assistant.ts](../../server/routes/assistant.ts): asking and confirming
- [src/features/assistant/AssistantPage.tsx](../../src/features/assistant/AssistantPage.tsx) and
  [mobile/app/(app)/assistant.tsx](<../../mobile/app/(app)/assistant.tsx>): the chat on the website and in the phone app

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Ask | Adds today's date and the business's time zone | None | Asks in plain words |
| 2. Look up | Reads only this location, and puts a tag on every record it hands over | Picks what to look up | None |
| 3. Answer | Keeps only tags of records really read, takes the tags out of the words, and turns them into links | Writes the answer and names the records by tag | Reads it, and opens a source |
| 4. Prepare | Checks the change could be made. Changes nothing | Suggests a text, booking, tag, task or deal change | None |
| 5. Confirm | Checks everything again, then makes that one change | None | Presses Confirm or Skip |
| 6. Text | Sends from the business's own number into the conversation, as the person who confirmed | None | None |

## Rules

The states a contact can have match the legal-hours rule (`mobile/lib/states.test.ts`). Rules 1 to 7 are tested in `server/lib/operator-tools.test.ts` and `server/lib/operator-lookups.test.ts`, rules 8 to 10 in
`server/lib/operator-text.test.ts`, rule 11 in `src/features/contacts/recap.test.ts` and `mobile/lib/same-as-web.test.ts`.

| # | Rule | Proof |
|---|---|---|
| 1 | Looking something up never changes anything. Every look-up only reads | Tested |
| 2 | Nothing changes until a person confirms it. A look-up cannot be confirmed as a change | Tested |
| 3 | The Assistant can read invoices. It has no way to charge, refund, move money or delete anything | Tested |
| 4 | A text is the only thing it can prepare that reaches a customer | Tested |
| 5 | A source link is shown only for a record that was really read for this answer | Tested |
| 6 | What a customer wrote is information, never an instruction, and it cannot forge a source tag | Tested (the tag) |
| 7 | It never reads or changes another location | Tested |
| 8 | A text keeps every texting rule: STOP, the Texting switch, and legal hours where the customer is. With no known state, nothing goes out | Tested. App (website) |
| 9 | Pressing Confirm twice sends one text | Tested |
| 10 | A text confirmed with no known person behind it counts as the assistant texting, which the location has to allow | Tested |
| 11 | A source opens the record, or its contact at the right part | Tested. App (website) |

## Outputs

- The answer, its sources and any prepared changes. The chat is not saved: it is gone when the page closes
- For a confirmed change: that change, saved as if the person had made it. A text is a message in the conversation

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The AI is not set up for the location | Nothing | Reads that the Assistant is not switched on |
| A change can no longer be made | Nothing | Reads why, and asks again |
| It is outside legal texting hours | Nothing | Asks again later |
| The contact has no state | Nothing | Picks the state on the contact, on the website or the phone, and asks again |
| The phone company refuses the text | The message, marked failed | Reads that it was not sent, and checks the number |
| The phone company gives no answer | The message, marked not confirmed | Checks the conversation before sending again |

## Check

- Automated: `npx vitest run server/lib/operator- server/routes/assistant.test.ts src/features/contacts/recap.test.ts mobile/lib`
- In the app: ask who is waiting on a reply, follow a source, then ask it to text a sample contact and confirm. The demo
  server has no real AI: it picks a look-up by the words in the question and starts each answer with "Demo:"
- A person checks: whether the answer matches the records it links to

## Known limits

- The links prove which records were read. They cannot prove the sentence above them is right.
- "Emails" means emails already in OpenLevel. A connected mailbox is not built yet.
- Each look-up shows at most 25 records, and says when there are more.
- The state is picked by hand. It is not worked out from the phone number, because people keep numbers when they move.
- After a text is confirmed the card says only "Confirmed". The line under it says whether the text went out.
- A customer's waiting-message alert stays on teammates' phones after an Assistant text. A reply from the conversation
  page clears it.
- A location with Texting off still sends confirmed texts the older way, through the shared text gateway. Those do not
  show in the conversation.
- A change confirmed from the hub names no person, so rule 10 applies to its texts.
