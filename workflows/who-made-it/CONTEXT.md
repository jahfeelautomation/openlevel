# Who made it: each activity row says who made it, only from what was saved

One job: when a timeline row is saved, save who made it, and show that on the contact page in words, without ever
guessing it from the row's text.

## Inputs

- This run: the timeline row being saved, and who the code knows made it: the signed-in person, the reply draft a
  message came from, the automation running the step, the customer, or a public page
- Every run: the people with access to this location, by name, and this location's automations, by name

Do not load: another location's people or automations, anyone's email, role or password, or the row's text to work
out who made it.

To change this workflow, start with these files:

- [db/schema.sql](../../db/schema.sql): only `timeline_events.actor_type`, `actor_id` and `approved_by`
- [server/repos/timeline-repo.ts](../../server/repos/timeline-repo.ts): `TimelineActor`, `add` and `listByContact`
- [server/repos/messages-repo.ts](../../server/repos/messages-repo.ts): `SENT_BY`, `insertInbound`, `finishSend`
  and `resolve`
- [server/repos/workflow-runs-repo.ts](../../server/repos/workflow-runs-repo.ts): only the automation's timeline step
- [src/features/contacts/contact-workspace.ts](../../src/features/contacts/contact-workspace.ts): only `madeByText`
- [src/features/contacts/ContactWorkspace.tsx](../../src/features/contacts/ContactWorkspace.tsx): the line under each
  activity row

Every caller of `TimelineRepo.add` must say who made the row, or `null` when it cannot know, so typecheck finds any
new caller that forgets.

## Steps

The AI only appears here as a maker. It never decides who made anything, and it never sees who made a row: the reply
assistant reads only each row's type and text.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Something happens to a contact | Saves the row with who made it: a person (their id), the assistant (and who approved it, if anyone), an automation (its id), the customer, or a public page. Saves nobody when it cannot know | Drafts a reply, or books an appointment on its own when the assistant is allowed to | Writes and sends a message, approves a draft, sends an invoice or proposal, and so on |
| 2. A message is confirmed sent | Saves the row then, in the same database statement. A message sent from an approved draft is saved as the assistant's, approved by the person who approved the draft. A person who later marks an unconfirmed send as sent is not saved as its maker | None | Approves the draft, or later says whether an unconfirmed send went out |
| 3. The contact page loads | Turns ids into names: a person only if they have access to this location, an automation only if it belongs to this location. Sends names and the kind of maker, never an id | None | None |
| 4. The row is shown | Writes one line in words under the row (see the table below) | None | Reads who made it |

| Saved with the row | Shown |
|---|---|
| A person | "By Zoe Park", or "By a team member" if they no longer have access to this location |
| The assistant, approved | "Drafted by the assistant, approved by Zoe Park", or "approved by a team member" |
| The assistant, not approved | "By the assistant, with no approval" |
| An automation | 'By the automation "Welcome series"', or "By an automation" if it is not this location's |
| The customer | "By" and the contact's first name |
| A public page | "From a public page" |
| Nobody | No line at all |

## Rules

Rules 1 to 8 are tested against the real SQL and routes in a test database (PGlite), in
`server/routes/who-made-it.test.ts`. Rules 9 and 10 are tested in `src/features/contacts/contact-workspace.test.ts`.
"App" means it was checked in the web app with sample data, in a browser (`ui-proof/who-made-it` in the private
project notes).

| # | Rule | Proof |
|---|---|---|
| 1 | A customer message is saved as from the contact | `a customer message is saved as from the contact...`. App |
| 2 | A message sent from an approved draft is saved as the assistant's, approved by the person who approved it | `an approved assistant draft is saved as drafted by the assistant...`. App |
| 3 | A message a person writes and sends is saved as theirs, with no approver | `a message a person writes and sends is saved as theirs...`. App |
| 4 | An assistant message sent with nobody approving it says so | `an assistant reply sent with no approval...` |
| 5 | An unconfirmed send marked sent later keeps who sent and approved it, not who checked it | `an unconfirmed send marked sent later keeps who sent and approved it...` |
| 6 | An automation step is saved with its automation, shown by name | `an automation step is saved with its automation...`. App |
| 7 | A name shows only for someone with access to this location, and an automation's only for this location's. The page never gets an id, email or role | `a name shows only for someone with access to this location...`, `the contact page gets names only...` |
| 8 | Who made a row never reaches the assistant | `who made each row never reaches the assistant...` |
| 9 | A row saved before this change, or by code that cannot know, names nobody | `a row saved before this change...` (server), and the `no actor_type` case (page) |
| 10 | The page says who made a row only from what was saved with it, never from the row's text. A note keeps its saved author | `says who made each timeline row, in words...`, `never names anyone from the text inside a row`, `names who wrote a note only from the author saved with it...`. App |

## Outputs

- Three columns on each new timeline row: `actor_type`, `actor_id` and `approved_by`. All three stay empty on rows
  saved before this change
- The contact page gets `actor_type`, `actor_name`, `approved` and `approved_by_name` for each row. The MCP's contact
  read returns the same, to a login that can already see this location's team

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The person who made a row has lost access to this location, or was removed | The row keeps their id | Reads "By a team member" |
| The automation that made a row was deleted, or the id is another location's | The row keeps the id | Reads "By an automation" |
| A writer cannot know who made the row | Nobody | Reads the row with no "By" line |

## Check

- Automated: `npx vitest run server/routes/who-made-it.test.ts src/features/contacts/contact-workspace.test.ts`
- In the app: with sample data, send a customer text through the webhook stand-in, approve the assistant's draft,
  send a message yourself, and run a sample automation. On the contact page, each row says who made it in the words
  above. An older sample row has no "By" line
- A person checks: whether "By" lines read naturally, and whether any row is missing one it should have

## Known limits

- A recorded or synced payment names nobody yet. The payment save does not know who recorded it.
- Rows saved before this change name nobody. Nothing is filled in after the fact. The sample data's customer texts
  and automation steps go through the real code and say who made them; its other rows name nobody.
- The server cannot tell a person from an AI using that person's login, such as the MCP. Those rows say the person.
- Only the contact page shows it. Conversations, deals and reports do not.
- Edits to a row are not recorded. A row says who made it, not who changed it afterwards. Edits to a contact's name,
  phone or email add their own row: see [contact-edit](../contact-edit/CONTEXT.md).
