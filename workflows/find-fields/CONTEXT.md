# Find fields: a person picks the values the AI found for a contact's empty fields

One job: when a person asks, look through what one contact said before for values of the business's own fields that are still empty, and save only the ones the person takes.

## Inputs

- This run: one contact, and its latest 100 messages, 10 written-down calls and 20 notes, up to 40,000 characters, newest first.
- Every run: the location's own AI key, and the names, kinds and choices of the fields this contact has empty.

Do not load: other contacts, call summaries, or what the contact's other fields hold.

To change this workflow, start with these files:

- Ask: [contact-find-fields.ts](../../server/routes/contact-find-fields.ts)
- Look: [find-fields.ts](../../server/lib/find-fields.ts), and what counts as a good value in [said-fields.ts](../../server/lib/said-fields.ts)
- What is read: [past-words-repo.ts](../../server/repos/past-words-repo.ts)
- Save: `PUT /:id/custom-fields/:key` in [contacts.ts](../../server/routes/contacts.ts)
- Screens: [ContactCustomFields.tsx](../../src/features/contacts/ContactCustomFields.tsx) and, in the app, [contact-fields.tsx](../../mobile/components/contact-fields.tsx)

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Ask | None | None | Presses "Fill from past messages" |
| 2. Look | Stops if no field is empty or nothing was said. Drops a value that does not fit its field, or whose quote is not in a customer's words or a note | Gives values, each with the exact words | None |
| 3. Pick | Saves one value at a time | None | Reads the words and the day, then approves or dismisses |

## Rules

Each proof is a test name in [contact-find-fields.test.ts](../../server/routes/contact-find-fields.test.ts).

| # | Rule | Proof |
|---|---|---|
| 1 | Looking saves nothing, and every value shows its words and day | `gives each value with the words and the day it came from, and saves nothing` |
| 2 | What only the business said is never used as the customer's answer | `drops what only the business said, on a text or on a call` |
| 3 | Only empty fields are looked up, and the AI never sees what the others hold | `asks only about empty fields, and never shows the AI what the others hold` |
| 4 | The AI is not paid to read nothing | `asks the AI nothing when no field is empty or nothing was ever said` |
| 5 | Another location's contact cannot be read | `says so when the AI is not set up or does not answer, and never reaches another business` |
| 6 | A value that does not fit is refused, and never wipes what was there | `a value that does not fit %s is refused and what is there stays` |

## Outputs

- `contacts.custom_fields`: the values the person took. Nothing is saved about the ones they dismissed.

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The AI does not answer | Nothing | Tries again |
| Nothing fits | Nothing | Types it in |

## Check

- Automated: `npx vitest run server/routes/contact-find-fields.test.ts`
- In the app: run `npm run dev:local` and `npm run dev`, add a custom field, open a contact who wrote in, and press "Fill from past messages".
- A person checks: whether real values are true to the words.

## Known limits

- A dismissed value is offered again the next time a person asks.
- Who took a value is not recorded, the same as for one typed in.
- Pictures, recordings and call summaries are not read, and nothing is looked up on the web.
