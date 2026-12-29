# Contact recap: who this is, what happened, what is next

One job: when a person asks, or a visit is coming up, write a short recap of one contact from its own records, with the
source of every line.

## Inputs

- This run: the contact's name, tags, source and status; its texts, emails and messages; calls and voicemails; notes;
  tasks; deals; appointments; invoices
- Every run: the location (sub-account), and the location's AI setting

Do not load: the contact's phone numbers or email addresses, texts that failed to send, other contacts, other locations.

To change this workflow, start with these files:

- [server/repos/contact-recaps-repo.ts](../../server/repos/contact-recaps-repo.ts): reads the records and keeps the recap
- [server/lib/contact-recap.ts](../../server/lib/contact-recap.ts): asks the AI and drops any line it cannot back up
- [server/routes/contact-recap.ts](../../server/routes/contact-recap.ts): the read and the write
- [src/features/contacts/ContactRecap.tsx](../../src/features/contacts/ContactRecap.tsx) and
  [recap.ts](../../src/features/contacts/recap.ts): the card on the website
- [mobile/components/recap-card.tsx](../../mobile/components/recap-card.tsx) and
  [mobile/lib/recap.ts](../../mobile/lib/recap.ts): the same card in the phone app

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Open the contact | Shows the saved recap, and whether anything changed since it was written | None | Reads it |
| 2. Ask | Reads the contact's records and numbers each one. With nothing new since the last recap, it gives that one back | None | Presses "Write a recap" or "Update". Before a visit, [meeting-prep](../meeting-prep/CONTEXT.md) asks instead |
| 3. Write | Sends the numbered records | Writes up to 7 lines, each naming the records it came from | None |
| 4. Check | Drops every line that fails rules 2 and 3, then saves the rest in place of the old recap | None | None |
| 5. Check a line | Opens the message, or shows the note, task or call it came from | None | Follows a source |

## Rules

Rules 1 to 7 are tested in `server/routes/contact-recap.test.ts`, rule 8 in `src/features/contacts/recap.test.ts` and
`mobile/lib/same-as-web.test.ts`.

| # | Rule | Proof |
|---|---|---|
| 1 | Opening a contact never asks the AI. Only a person pressing the button does, or a visit in the next two hours ([meeting-prep](../meeting-prep/CONTEXT.md)) | Tested |
| 2 | A line with no real source is dropped, and so is one of an unknown part or over 300 characters | Tested |
| 3 | A line with a number that is not in its sources is dropped. "$1,250" and "1250" are the same number | Tested |
| 4 | What a customer wrote is information, never an instruction: it is put on one line and cannot close the block it is in | Tested |
| 5 | The AI is never shown a phone number or an email address, or a text that failed to send | Tested |
| 6 | When anything it was written from changes, the recap says it may be out of date | Tested. App |
| 7 | Nobody can read or write the recap of a contact outside a location they can use | Tested |
| 8 | The card always says AI wrote it, and the website and the phone use the same words | Tested. App (website) |

A recap changes nothing else. It is not a note, it moves no deal, and no other workflow treats it as a saved fact.

## Outputs

- One row per contact in `contact_recaps`: the lines with their sources, when it was written, and a fingerprint of what
  was read. Writing again replaces it

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The contact has no history | Nothing | Reads "There is nothing to recap yet." |
| The AI is not set up for the location | Nothing | Reads that the AI is not set up. A saved recap still shows |
| The AI does not answer | The old recap stays | Reads "The recap could not be written." Tries again |
| The AI backs up no line at all | An empty recap | Reads that it found nothing it could back up |
| A note or task it came from was deleted | The recap, marked out of date | Presses "Update" |

## Check

- Automated: `npx vitest run server/routes/contact-recap.test.ts src/features/contacts/recap.test.ts mobile/lib/same-as-web.test.ts`
- In the app: write a recap for a sample contact, follow each source, then add a note and see it marked out of date.
  The demo server has no real AI: it repeats records word for word and starts each line with "Demo:"
- A person checks: whether the recap is what they would tell a colleague before a call

## Known limits

- The check on a line proves its sources are real and its numbers are in them. It cannot prove the wording is fair.
  That is why each line links to its source.
- Emails are read only when they are in OpenLevel. A connected mailbox is not built yet.
- Merging two contacts drops the hidden contact's recap. The kept one is marked out of date.
