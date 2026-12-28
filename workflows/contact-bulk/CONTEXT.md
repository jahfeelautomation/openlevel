# Contact bulk: change many contacts at once

One job: make the same change to every contact a person picked, and say exactly what happened.

## Inputs

- This run: the picked contacts, and one change (add a tag, remove a tag, choose the owner, archive, or restore)
- Every run: the people on the team, for choosing an owner

Do not load: contacts of another business, message text, the AI agent's settings.

To change this workflow, start with these files:

- [server/routes/contact-bulk.ts](../../server/routes/contact-bulk.ts): `POST /contacts/bulk`, up to 500 contacts a time
- [server/repos/contact-bulk-repo.ts](../../server/repos/contact-bulk-repo.ts): the change itself, one database statement
- [server/notifications/people-alerts.ts](../../server/notifications/people-alerts.ts): `tellAssignedMany`, the one alert
- Website: [bulk-contacts.ts](../../src/features/contacts/bulk-contacts.ts), [BulkBar.tsx](../../src/features/contacts/BulkBar.tsx)
- Phone app: [bulk.ts](../../mobile/lib/bulk.ts), [bulk-sheet.tsx](../../mobile/components/bulk-sheet.tsx)

The website and the phone app each keep their own copy of the same small file. Change both.

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Pick | Keeps people picked while the search changes | None | Ticks people, or everyone shown |
| 2. Choose | Asks first when the change can start automations or hide people | None | Picks the change and agrees |
| 3. Change | Sends 500 at a time and changes only those who need it | None | None |
| 4. Tell | Counts who changed, who already matched and who was not found | None | Can undo an archive |

## Rules

Code enforces these. The tests are in `server/routes/contact-bulk.test.ts`, `src/features/contacts/bulk-contacts.test.ts`
and `mobile/lib/bulk.test.ts`.

| # | Rule | Proof |
|---|---|---|
| 1 | Only people who did not have the tag get it, and automations start only for them | `tags everyone who does not have the tag...` |
| 2 | Each new tag is written down once | `writes down each new tag once` |
| 3 | Another business's contacts and merged contacts are never touched | `never touches another business or a merged contact...` |
| 4 | Removing a tag starts nothing | `takes a tag off without starting anything` |
| 5 | The new owner gets one alert, not one per contact | `gives many contacts to one person with a single alert` |
| 6 | The owner must be on this team, or nothing changes | `refuses an owner who is not on this team...` |
| 7 | A person is told when a new tag can start automations | `says a new tag can start automations` |
| 8 | If it has to stop, it says how many are left, and they stay picked | `stops at a problem and says who is still to do` |

This workflow sends no messages. A tag can start an automation, and that automation follows its own sending rules.

## Outputs

- The changed contacts, and a `contact_tag_adds` entry for each new tag
- One alert to the new owner
- The counts: changed, already that way, not found

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| A group of 500 fails | The groups before it. None of the failed group | Try again. Those still to do stay picked |
| Someone archived the wrong people | They are in Archived | Press Undo, or restore them from Archived |

## Check

- Automated: `npx vitest run contact-bulk bulk`
- In the app: pick three made-up contacts, tag them, give them an owner, archive them, press Undo
- A person checks: the numbers in the last line match what was picked

## Known limits

- There is no bulk text or email here. Use a campaign, which checks who opted out
- Undo is offered only after an archive
