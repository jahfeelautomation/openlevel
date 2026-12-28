# Contact import: bring people in from a spreadsheet

One job: turn a CSV file a person picks into contacts, without making anyone twice and without messaging anyone.

## Inputs

- This run: the file, what each column means, and the tag for this import
- Every run: the matching rules in [contact-match.ts](../../server/lib/contact-match.ts), and the custom fields of the
  business

Do not load: contacts of another business, automations, the AI agent's settings.

To change this workflow, start with these files:

- [server/routes/contact-import.ts](../../server/routes/contact-import.ts): `POST /import/check` and `POST /import`
- [server/lib/contact-import.ts](../../server/lib/contact-import.ts): `cleanRow`, which tidies one row or says why it
  cannot be used
- [src/lib/csv.ts](../../src/lib/csv.ts): reads the file and guesses the columns
- [src/features/contacts/import-contacts.ts](../../src/features/contacts/import-contacts.ts): the wording of the check,
  and sending the rows in parts
- `src/features/contacts/ImportContactsDialog.tsx`: the window

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Read | Reads the file in the browser and guesses what each column is | None | Picks the file |
| 2. Columns | Needs a phone or email column before going on | None | Corrects the guesses, changes or clears the tag |
| 3. Check | Counts new people, people already here, repeats and rows it cannot use. Saves nothing | None | Reads the counts, presses Import |
| 4. Save | Saves 500 rows at a time | None | If it stops part way, presses the button to carry on |

## Rules

Code enforces these. The tests are in `server/routes/contact-import.test.ts` and `server/lib/contact-import.test.ts`.

| # | Rule | Proof |
|---|---|---|
| 1 | The check saves nothing | `counts new people, people already here, repeats...` |
| 2 | Someone already here is matched on any saved phone, and on email only when the row has no phone | `matches on a second saved phone...` |
| 3 | What is saved is never overwritten. Only blanks are filled in | `fills in blanks on someone already here...`, `saves custom fields by their type...` |
| 4 | An import starts no automation and sends no message | `starts no automation` |
| 5 | Sending the same rows again makes nobody twice | `can be sent twice...` |
| 6 | Someone marked do not contact is opted out on every phone and email they have here, right after they are saved | `marks people who must not be contacted...`, `stops every phone and email the person already has...` |
| 7 | A row with no usable phone or email is skipped and named, and the rest carry on | `carries on past a row it cannot use...` |
| 8 | A bad phone or email is left out, and the person is saved with the other one | `counts new people...`, `keeps a row with a good email...` |
| 9 | One file has at most 10,000 rows, saved 500 at a time | `checks ten thousand rows...`, `takes five hundred rows at a time` |

## Outputs

- New contacts with the source `import`, the tag of this import and the tags in the file
- Filled-in blanks on contacts that were already here
- An opt-out for each phone and email of someone marked do not contact

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The connection drops part way | The parts already sent | Carries on from the same window, or imports the file again |
| The file is not a CSV | Nothing | Saves the spreadsheet as CSV and picks it again |
| The wrong file was imported | Everyone in it | Finds them by the tag of that import and archives them |

## Check

- Automated: `npx vitest run server/routes/contact-import.test.ts server/lib/contact-import.test.ts src/lib/csv.test.ts src/features/contacts`
- In the app: import a file with one new person, one repeat, one bad phone and one person marked do not contact
- A person checks: that the people in the file agreed to be contacted. Code cannot know that

## Known limits

- Website only. The phone app adds people one at a time or from the phone's own contacts.
- CSV files only, not Excel files.
- There is no undo for a whole import.
- Someone who was archived is matched, not made again, and stays in Archived. The check counts them as already in your contacts and does not say they are archived. Restore them from Archived.
