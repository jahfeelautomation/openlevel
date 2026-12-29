# Contact page: one contact, next action first

One job: show one contact at `/contacts/:id` in the approved workspace layout, and let a person change that contact.
The next action and its reason come first, then the customer's activity, then the contact's tasks and notes. A side
rail holds the contact's details, its deal, and the fields a person edits less often. Delete sits in a menu.

## Inputs

- This run: the contact and its timeline, its tasks, its notes, the location's pipelines and deals
- Every run: the signed-in person and the location (sub-account) they can use

- The saved recap, if there is one: [workflows/contact-recap/CONTEXT.md](../contact-recap/CONTEXT.md)

Do not load: other contacts' records, message threads beyond the contact's timeline, anyone's email or role, automations.

To change this workflow, start with these files:

- [src/features/contacts/ContactWorkspace.tsx](../../src/features/contacts/ContactWorkspace.tsx): the page
- [src/features/contacts/contact-workspace.ts](../../src/features/contacts/contact-workspace.ts): picking the next action
  and the linked deal, labelling the activity, and writing its times
- The sections that save, each unchanged from the old contact page except that Tasks and Notes report their fresh list
  to the page: `ContactState.tsx`, `ContactOwner.tsx`, `ContactTags.tsx`, `ContactCustomFields.tsx`, `Tasks.tsx`,
  `Notes.tsx`, `ConfirmDeleteContactDialog.tsx`
- [src/App.tsx](../../src/App.tsx): the `contacts/:id` route. The old `contacts/:id/preview` address goes to the same page

The contact owner has its own contract: [workflows/contact-owner/CONTEXT.md](../contact-owner/CONTEXT.md). So does
editing the name, phone and email: [workflows/contact-edit/CONTEXT.md](../contact-edit/CONTEXT.md).

## Steps

No AI runs when the page opens. The recap card asks the AI only when a person presses its button, and has its own
contract: [workflows/contact-recap/CONTEXT.md](../contact-recap/CONTEXT.md). Each activity row says who made it only from what was saved with it. How that is saved
and worded has its own contract: [workflows/who-made-it/CONTEXT.md](../who-made-it/CONTEXT.md). A note shows the
author name saved with it.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Open the contact | Reads the contact, its timeline, tasks and notes, and the deals | None | Opens a contact from the list, or its address |
| 2. Next action | Shows the open task due soonest, its due date in words ("Due", "Overdue since", "No due date"), and the task's own text as the reason. The button goes to the tasks; with no task it puts the cursor in "Add a task" | None | Decides what to do |
| 3. Activity | Shows the timeline and notes as one list, newest first, each labelled in words, with a time and, for older days, the date | None | Reads it |
| 4. Tasks and notes | Saves each add, edit, finish, pin and delete, then reloads that list. The next action and the activity follow without a page reload | None | Adds, edits, finishes, pins or deletes |
| 5. Side rail | Shows the name, every email and phone, the lead source, the linked deal and its stage. Edit opens a form for the name, main phone and main email. Marketing messages shows and changes opt-outs (see [opt-outs](../opt-outs/CONTEXT.md)). Saves status, owner, tags and custom fields, each in its own section | None | Changes them |
| 6. Delete | Kept in the More actions menu. Asks first. Confirming archives the contact and returns to the list, where Archived can restore it | None | Confirms or cancels |

## Rules

Rules 1 to 4 are tested in `src/features/contacts/contact-workspace.test.ts`. "App" means it was checked in the web app
with sample data, in a browser (`ui-proof/contact-page` in the private project notes).

| # | Rule | Proof |
|---|---|---|
| 1 | The next action is the open task due soonest. Open tasks with no due date come after, oldest first. A finished task never is. With none, the card says "No next action yet" | The four `next action` tests. App, including finishing a task on the page |
| 2 | The linked deal is the contact's most recently updated open deal, or with none open, its most recently updated closed one, with that status in words. Another contact's deal never shows | The four `linked deal` tests. App |
| 3 | Activity merges the timeline and the notes, newest first. Every row has a label in words ("Message from Riley", "Note", "Payment received"), never only a colour or an icon. An automation's send step only logs its text, so it reads "Automation text, logged only, not sent", never as a delivered message. A row from an earlier day shows its date | The `activity` and `when text` tests. App, including a greyscale capture |
| 4 | Nobody is named as having made a change unless that was saved with it: a note shows its saved author, a timeline row shows its saved maker, and an older row with none names nobody | `names who wrote a note only from the author saved with it...`. App |
| 5 | Everything the old contact page could do still works here: every phone and email and the source show; status, owner, tags and custom fields each save and are still there after a reload; tasks add, edit, finish and delete; notes add, edit, pin and delete | App, each checked after a reload |
| 6 | Opening the page only reads | App: every request the page makes on load is a read |
| 7 | Delete is only in the More actions menu. Cancelling changes nothing. Confirming archives the contact and returns to the list | App |
| 8 | On a desktop screen the next action and its reason are visible without scrolling, beside the details. On a phone the next action comes first, then the customer's latest activity, then tasks and notes, then the details. Nothing runs off the side at phone or laptop width | App, at 1440 by 900, 1024 by 768 and 375 by 812 |
| 9 | On a phone the way back to the list ("Contacts") is on the first screen | App, at 375 by 812 |

## Outputs

- What a person saves in a section: status, owner, tags, custom fields, tasks, notes. Each is saved the same way the
  old contact page saved it
- Delete, if confirmed, archives the contact

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The contact is not in this location | Nothing | Reads "Contact not found." and follows "Back to contacts" |
| Tasks, notes or deals cannot load | Nothing | That part says "Could not load ...". The rest still shows. Reloads the page |
| A section cannot save | Nothing for that section | The section says so, as it did on the old page. Tries again |
| A task was finished elsewhere after the page loaded | Nothing | Reloads. The next action moves on |

## Check

- Automated: `npx vitest run src/features/contacts/contact-workspace.test.ts`
- In the app: open a sample contact with a due task, a note, a text message and a deal, on a desktop, laptop and phone
  width. Change each section, reload, and see it kept. Finish the due task and see the next action move on
- A person checks: the five-second check. On each screen, can they say what to do next with this contact, and why,
  within five seconds, with colour turned off

## Known limits

- Suggestions from calls and messages are reviewed on Needs review, not on this page. See
  [call-follow-up](../call-follow-up/CONTEXT.md).
- A note shows twice: once in the activity, once in the Notes section where it is edited.
- Older timeline rows and some new ones (recorded payments) name nobody. See
  [who-made-it](../who-made-it/CONTEXT.md).
- A connected mailbox is not built. The activity shows only what the app already stores: texts, emails sent from
  OpenLevel, calls on the business number, notes, payments, automation steps and old AI drafts.
- One deal is shown. A contact with several open deals shows the most recently updated one. The deal is changed on the
  Opportunities page, not here.
- The list page shows the list only. Opening a contact leaves the list.
