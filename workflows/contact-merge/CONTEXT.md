# Contact merge: turn two records of one person into one

One job: find contacts that look like the same person, and join two of them when a person says so.

## Inputs

- This run: the contact to keep, the contact to merge into it, and everything saved about either one
- Every run: the matching rules in [contact-match.ts](../../server/lib/contact-match.ts)

Do not load: contacts of another business, message text, the AI agent's settings.

To change this workflow, start with these files:

- [server/repos/contacts-repo.ts](../../server/repos/contacts-repo.ts): the merge itself (`LINKED_TABLES` lists every
  table that moves), the possible duplicates, and `fillBlanks`
- [server/routes/contacts.ts](../../server/routes/contacts.ts): `GET /duplicates`, `POST /duplicates/keep-separate`,
  `POST /:id/merge`
- Website: [merge-contacts.ts](../../src/features/contacts/merge-contacts.ts), `MergeContactDialog.tsx`, `Duplicates.tsx`
- Phone app: [merge.ts](../../mobile/lib/merge.ts), [duplicates.tsx](../../mobile/app/duplicates.tsx), and the
  "Merge with another contact" button in `mobile/app/contact/[id].tsx`

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Suggest | Lists pairs with the same phone, email or full name, strongest reason first | None | None |
| 2. Choose | Suggests keeping the one with more filled in, then the older one | None | Picks which one to keep, or says to keep both |
| 3. Agree | Says what moves where, and that it cannot be undone | None | Presses Merge |
| 4. Merge | Moves everything in one database statement and hides the other contact | None | None |

Someone added by hand who is already on the list is not made twice. The app opens the contact that was there, fills in
a blank name or email, and says so.

## Rules

Code enforces these. The tests are in `server/repos/contact-merge.test.ts` and `server/routes/contact-merge.test.ts`.

| # | Rule | Proof |
|---|---|---|
| 1 | Every table that points at a contact moves. A new table that is not on the list fails the test | `knows every table that points at a contact` |
| 2 | The kept contact keeps its own name, main phone and email, and gains what it was missing | `keeps the chosen name and main phone...` |
| 3 | The other contact is gone from the list and from Archived, and cannot be restored. Its old link opens the kept one | `hides the other contact for good...`, `merges the other contact into this one...` |
| 4 | The next message from any saved phone, or from the old email, reaches the kept contact | `sends the next message from the old email...`, `finds a contact by a second phone...` |
| 5 | A new phone is never joined to someone because the email is the same, since families and offices share one | `does not join a new phone to someone else...` |
| 6 | Nothing crosses businesses, and a contact cannot be merged into itself or merged twice | `refuses itself...`, `never matches across businesses` |
| 7 | A pair kept separate is not suggested again | `stops suggesting a pair...` |
| 8 | A signed-in person adding someone fills in that contact's blank name or email | `fills in what was blank...` |
| 9 | Web forms and incoming messages never fill in a blank name or email | Not enforced yet |
| 10 | The timeline says who merged whom | `writes down who merged whom` |
| 11 | Who referred a contact, and who they referred, moves too. Nobody ends up as their own referrer | `follows a referrer who is merged...`, `keeps who referred the merged contact...` in [contact-referral.test.ts](../../server/routes/contact-referral.test.ts) |
| 12 | If both were waiting in the same automation, only the kept contact's run goes on, so no message goes out twice | `does not leave the person in the same automation twice...` |

A STOP belongs to the phone number or email it came from, so it still counts after a merge.

## Outputs

- The kept contact with everything on it, and a `contact_merged` entry on its timeline
- The other contact, whose `merged_into` names the kept one
- `contacts_kept_separate`: pairs a person said are two people

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The merge fails part way | Nothing. It is one statement | Try again |
| Someone else merged or archived the kept contact first | Nothing | Reload |
| The wrong two were merged | The merge stays. The timeline entry holds the other name, phones and emails | Add the second person again by hand |

## Check

- Automated: `npx vitest run server/repos/contact-merge.test.ts server/routes/contact-merge.test.ts src/features/contacts mobile/lib/merge.test.ts`
- In the app: add two contacts with the same full name, open Possible duplicates, merge them, and see both histories on one contact
- A person checks: that the two really are the same person

## Known limits

- There is no undo.
- A message that arrives at the exact moment of the merge can stay on the hidden contact.
- A full name shared by more than five contacts is treated as a placeholder and not suggested.
