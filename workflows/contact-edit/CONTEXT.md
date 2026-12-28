# Contact edit: a person changes a contact's name, phone or email

One job: let a person change a contact's name, main phone or main email, save it the way a customer text would
find it, and never overwrite another contact or a change someone else saved first.

## Inputs

- This run: the contact, what the edit form loaded (name, main phone, main email), and what the person typed
- Every run: the signed-in person, the location (sub-account) they can use, and this location's other contacts'
  phones and emails, archived ones included, only to refuse a duplicate

Do not load: another location's contacts, conversations, the contact's activity or notes, or anything the AI wrote.

To change this workflow, start with these files:

- [server/repos/contacts-repo.ts](../../server/repos/contacts-repo.ts): only `editDetails` and `findDuplicate`
- [server/routes/contacts.ts](../../server/routes/contacts.ts): only `editContactSchema` and `PATCH /:id`
- [server/lib/contact-match.ts](../../server/lib/contact-match.ts): how a phone, an email and the match key are
  saved. Customer texts use the same rules
- [src/features/contacts/EditContactDetails.tsx](../../src/features/contacts/EditContactDetails.tsx): the edit form
- [src/features/contacts/contact-workspace.ts](../../src/features/contacts/contact-workspace.ts): only
  `detailsFormOf`, `editOf` and the "Contact details changed" row
- [src/features/contacts/ContactWorkspace.tsx](../../src/features/contacts/ContactWorkspace.tsx): the Edit button in
  Contact details

## Steps

No AI takes part. Neither the in-app assistant nor the MCP has a tool that edits a contact, and the reply assistant
never sees an edit. Like every route, the server cannot tell a person from an AI using that person's login.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Open the form | Fills it with the saved name, main phone and main email, and remembers them | None | Clicks Edit in Contact details |
| 2. Type the change | Says, when the phone changes, that calls and campaigns will use the new number and that replies in a conversation already open still go to the number it started with | None | Changes any of the three boxes. A blank box clears it |
| 3. Save | Sends only the boxes that changed, once, with what the form loaded. Nothing changed sends nothing | None | Clicks Save |
| 4. Check it | Refuses: a phone without a full number, an email that is not an email, leaving no name, phone and email, a phone or email another contact here already has (archived ones too), and a contact that changed since the form loaded | None | Reads the reason. For a duplicate, can open that contact. For a change someone else saved, sees what it says now and decides again |
| 5. Write it | Saves the phone and email the way a customer text would, rebuilds the match key from them, and adds one activity row with what changed, in one database statement. The same edit arriving twice saves once | None | None |
| 6. Show it | Shows the new details and a "Contact details changed" row, from what to what, by that person | None | Reads it |

## Rules

Rules 1 to 11 are tested against the real SQL and routes in a test database (PGlite), in
`server/routes/contact-edit.test.ts`. Rules 12 and 13 are tested in `src/features/contacts/contact-workspace.test.ts`.
"App" means it was checked in the web app with sample data, in a browser (`ui-proof/contact-edit` in the private
project notes).

| # | Rule | Proof |
|---|---|---|
| 1 | A phone and email are saved the way a customer text saves them, and the match key follows, so the next text from the new number finds this contact and one from the old number does not | `saves a phone and email the way a customer text would...`. App |
| 2 | Only the main phone and main email change. Other saved numbers stay. Clearing the main one moves the next one up, and the match key follows it | `changes only the main phone and email...` |
| 3 | A new name replaces the saved first and last name, so the page and `{{first_name}}` use the new one | `a new name replaces the old first and last name...`. App |
| 4 | A phone or email another contact here already has, archived ones too, is refused. The reason names that contact, and nothing is merged or changed | `refuses a phone or email another contact here already has...`. App |
| 5 | The same phone in another location does not count, and that contact is never named | `the same phone in another location does not count...` |
| 6 | A phone without a full number, an email that is not an email, an edit that leaves no name, phone or email, and an edit with no change are refused, and nothing is saved | `refuses an edit that would leave no name, phone or email...` |
| 7 | A change someone else saved first is never overwritten. The person gets "Someone else changed this contact. Here is what it says now." and the form shows it | `refuses to overwrite a change someone else saved first...`. App |
| 8 | A tag or other change outside the name, phone and email does not block an edit | `a tag added in another tab does not block the edit` |
| 9 | The same edit sent twice saves one change and one activity row, and both get "saved" | `the same edit sent twice at once...`. App: a double-click on Save |
| 10 | Each saved edit adds one activity row with what changed, from what to what, made by that person. Saving with nothing changed adds nothing | `each saved edit adds one activity row...`, `saving without changing anything saves nothing`. App |
| 11 | A contact in another location cannot be edited, and an edit never reaches the assistant | `a contact in another location cannot be edited or found`, `an edit and its old values never reach the assistant` |
| 12 | The form starts from the saved values and sends only the boxes the person changed | `the form starts from the saved name...`, `sends only what the person changed...` |
| 13 | The activity row says what changed in words: "Name: A to B.", "Email added: x.", "Phone removed: y." | `an edit shows in the activity as what changed...`. App |

## Outputs

- The contact's `name`, `phones`, `emails` and `match_key`. `first_name` and `last_name` are cleared when the name
  changes
- One `timeline_events` row of type `contact_edited`, with `payload.changes` (field, from, to) and the person who made
  it (see [who-made-it](../who-made-it/CONTEXT.md))
- The page response: the saved contact, or the reason it was refused. A duplicate gives that contact's id, name and
  whether it is archived, only for a contact in this location

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| Someone else saved a change to the name, phone or email first | Nothing | Reads what it says now and saves again if still needed |
| Another contact here already has the phone or email | Nothing | Opens that contact. Merging two contacts is a separate item |
| Two duplicate checks pass at the same moment | The database keeps the match key unique and refuses the second. A second phone or email in the list is not unique in the database | Rare. Edit one of the two contacts |
| The phone changed while a conversation is open | The conversation keeps its number | Starts a new conversation to reach the new number |

## Check

- Automated: `npx vitest run server/routes/contact-edit.test.ts src/features/contacts/contact-workspace.test.ts`
- In the app: with sample data, open a contact, click Edit, change the name and phone, and save. The details and a
  "Contact details changed" row show it. A customer text from the new number lands on this contact. Try another
  sample contact's phone and read the refusal. Change the contact in a second tab, then save the first: it shows what
  is saved now. Double-click Save: one activity row
- A person checks: whether the phone note is clear, and whether a refusal says what to do next

## Known limits

- Only the main phone and main email can be edited. Other saved numbers can be seen, not changed.
- A conversation already open keeps the number it started with, because the message service holds it.
- A STOP belongs to the number it came from, so a new number does not carry it over.
- An edit never merges. A duplicate is refused, and joining the two is its own step: [contact-merge](../contact-merge/CONTEXT.md).
- No automation starts when a contact is edited.
- The rest of the contact (address, company, date of birth and so on) has no saved fields yet.
