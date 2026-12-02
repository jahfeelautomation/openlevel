# Contact preview: the approved contact workspace design, on a real contact

One job: show one contact in the approved workspace layout at `/contacts/:id/preview`, so the design can be checked
on desktop and phone before the real contact page or the rest of the app changes. The next action and its reason come
first, then the customer's activity, with contact and deal details in a side rail. It is a preview: it adds no new way
to save anything.

## Inputs

- This run: the contact and its timeline, its tasks, its notes, the team's names, the location's pipelines and deals
- Every run: the signed-in person and the location (sub-account) they can use

Do not load: other contacts' records, message threads beyond the contact's timeline, anyone's email or role, automations.

To change this workflow, start with these files:

- [src/features/contacts/ContactPreview.tsx](../../src/features/contacts/ContactPreview.tsx): the page
- [src/features/contacts/contact-preview.ts](../../src/features/contacts/contact-preview.ts): picking the next action
  and the linked deal, and labelling the activity
- [src/App.tsx](../../src/App.tsx): only the `contacts/:id/preview` route

The real contact page, [ContactDetail.tsx](../../src/features/contacts/ContactDetail.tsx), is not changed.

## Steps

No AI runs on this page. The suggestion card is a fixed example of how a suggested change will be reviewed: OpenLevel
has nowhere to keep suggestions and no way to approve one yet, so the card cannot propose, save or log anything, and
says so. Timeline entries do not record who made them, so the page names nobody on them. A note shows the author name
saved with it, as the contact page does.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Open the preview | Reads the contact, its timeline, tasks and notes, the team's names, and the deals. Only reads | None | Opens `/contacts/:id/preview` |
| 2. Next action | Shows the open task due soonest, its due date in words ("Due", "Overdue since", "No due date"), and the task's own text as the reason | None | Opens the full contact page to change or finish the task |
| 3. Activity | Shows the timeline and notes as one list, newest first, each labelled in words | None | Reads it |
| 4. Example suggestion | Shows the example card after the latest activity row. Approve, Edit and Dismiss only say that nothing was saved | None | None |
| 5. Delete | Kept in the More actions menu, not on the page. Uses the contact page's own confirm step, which archives the contact | None | Confirms or cancels |

## Rules

Rules 1 to 4 are tested in `src/features/contacts/contact-preview.test.ts`. "App" means it was checked in the web app
with sample data, in a browser (`ui-proof/contact-preview` in the private project notes).

| # | Rule | Proof |
|---|---|---|
| 1 | The next action is the open task due soonest. Open tasks with no due date come after, oldest first. A finished task never is. With none, the card says "No next action yet" | The four `next action` tests. App |
| 2 | The linked deal is the contact's most recently updated open deal, or with none open, its most recently updated closed one, with that status in words. Another contact's deal never shows | The four `linked deal` tests. App |
| 3 | Activity merges the timeline and the notes, newest first. Every row has a label in words ("Text from Riley", "Note", "Payment received"), never only a colour or an icon. An automation's send step only logs its text, so it reads "Automation text, logged only, not sent", never as a delivered message | The `activity` tests. App, including a greyscale capture |
| 4 | Nobody is named as having made a change unless that was saved with it: a note shows its saved author, a timeline row names nobody | `names who wrote a note only from the author saved with it...`. App |
| 5 | The example card says it is an example, proposed and not saved. Its buttons make no request and say nothing was saved | App: no request leaves the page when each is pressed |
| 6 | Opening the preview only reads | App: every request the page makes on load is a read |
| 7 | Delete is only in the More actions menu, and cancelling it changes nothing | App |
| 8 | On a desktop screen the next action and its reason are visible without scrolling, beside the details. On a phone the next action comes first, then the customer's latest message, then the example card and older activity, then the details | App, at 1440 by 900 and 375 by 812 |

## Outputs

- Nothing new is saved. The page is the output
- Delete, if confirmed, archives the contact exactly as the contact page does

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The contact is not in this location | Nothing | Reads "Contact not found." and goes back to the list |
| Tasks, notes, team or deals cannot load | Nothing | That part says "Could not load ...". The rest still shows. Reloads the page |
| A task was finished elsewhere after the page loaded | Nothing | Reloads. The next action moves on |

## Check

- Automated: `npx vitest run src/features/contacts/contact-preview.test.ts`
- In the app: open a sample contact with a due task, a note, a text message and a deal at `/contacts/:id/preview`, on a
  desktop width and a phone width
- A person checks: the five-second check. On each screen, can they say what to do next with this contact, and why,
  within five seconds, with colour turned off. Then decide whether the rest of the app should follow this pattern

## Known limits

- Only reachable by its address. The contact page does not link to it yet.
- The suggestion card is an example. Real suggestions need somewhere to keep them, a way to approve one, and a record
  of who approved what. None exist yet.
- Timeline entries do not record who made them ("Who made each change" is missing), so no row says "Saved by".
- Email and calls are not captured. The activity shows only what the app already stores: texts, notes, payments,
  automation steps and old AI drafts.
- One deal is shown. A contact with several open deals shows the most recently updated one.
- There is no Today view yet.
