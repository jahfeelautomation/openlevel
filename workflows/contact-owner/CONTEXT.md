# Contact owner: one person on the team looks after each contact

One job: let a person set or clear the one team member who owns a contact, and never save an owner who has no
access to the contact's location.

## Inputs

- This run: the contact, and the person picked as owner, or "No owner"
- Every run: the signed-in person, the location (sub-account) they can use, and the people with access to it

Do not load: another location's contacts or people, anyone's email, role or password, conversations or automations.

To change this workflow, start with these files:

- [server/repos/contacts-repo.ts](../../server/repos/contacts-repo.ts): only `setOwner`
- [server/repos/operators-repo.ts](../../server/repos/operators-repo.ts): only `listTeam`
- [server/routes/contacts.ts](../../server/routes/contacts.ts): only `contactOwnerSchema` and `PUT /:id/owner`
- [server/routes/team.ts](../../server/routes/team.ts): the team list
- [src/features/contacts/ContactOwner.tsx](../../src/features/contacts/ContactOwner.tsx): the Owner picker on the
  contact page
- [db/schema.sql](../../db/schema.sql): only `contacts.owner_id`
- [db/seed.ts](../../db/seed.ts): only the second sample teammate

## Steps

No AI takes part. Neither the in-app assistant nor the MCP has a tool that sets an owner. Reading a contact through
the MCP shows the owner's id, nothing more. Like every route, the server cannot tell a person from an AI using that
person's login.

An automation's "Assign someone" step also sets the owner, with the same team check. Its rules are 20 to 23 in
[automation-steps](../automation-steps/CONTEXT.md). An AI tool that adds a contact or a tag can start such an automation, so an AI can set off an owner change a
person built into a step, but never pick the owner itself.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Open a contact | Loads the people with access to this location, by name, with only their id and name | None | Opens the contact page |
| 2. Pick an owner | Sends the pick once. Shows "Saved." or the reason it was refused, and then shows what is really saved | None | Picks someone on the team, or "No owner" |
| 3. Save it | Saves the owner in one database update, only for a contact in this location, and only if that person has access to this location at that moment | None | None |

## Rules

Rules 1 to 5 are tested against the real SQL in a test database (PGlite), in
`server/repos/contact-owner.test.ts`. Rules 6 to 8 are tested on the routes with a stand-in database, in
`server/routes/contact-owner.test.ts`. "App" means it was checked in the web app with sample data, in a browser
(`ui-proof/contact-owner` in the private project notes). Some app checks use a stand-in team list: one with an extra
person the server does not know, or one without the current owner. The refusal itself is the real server's.

| # | Rule | Proof |
|---|---|---|
| 1 | The team list has only the people with access to this location, ordered by name, people with no name last. Each entry is an id and a name, never an email, role or password hash | `the team lists only people with access to this location...`, and `GET /team lists this location team with id and name only` |
| 2 | An owner can be set to someone on this team, and cleared with "No owner" | `a contact owner can be set to someone on this team, and cleared`. App: picked, saved, still there after a reload, then cleared |
| 3 | The database refuses an owner who has no access to the contact's location, or who does not exist, and keeps the old owner | `the database refuses an owner who has no access to the contact location` |
| 4 | A contact in another location is never changed | `a contact in another location is never changed` |
| 5 | If a person is removed from the system, the contacts they owned have no owner, not a broken one | `removing a person from the system clears them as owner` |
| 6 | Picking someone not on this team is refused with "Pick someone on this team." The picker shows that sentence and goes back to the saved owner | `PUT /contacts/:id/owner refuses someone not on this team with a plain reason`. App, with a stand-in team list |
| 7 | A contact that is not in this location gets 404, whether an owner or "No owner" was sent | The two `returns 404` route tests |
| 8 | A request without `ownerId` is refused before any database call | `PUT /contacts/:id/owner rejects a body without ownerId` |
| 9 | An owner who has since lost access to this location is shown as "Someone no longer on this team", and that choice cannot be picked again | App only, with a stand-in team list |
| 10 | The sample data has a second teammate, Mia Sample, so the picker has a real choice. Mia can never sign in | `the sample data has a second teammate to pick, who cannot sign in` |

## Outputs

- The contact, with `owner_id` set to a person on this location's team, or `null`, and a new `updated_at`
- There is no history of earlier owners

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The picked person is not on this team, for example removed between loading the page and picking | Nothing. The old owner stays | Reads "Pick someone on this team." and picks again |
| The contact is not in this location | Nothing | Goes back to the contact list |
| The team list cannot load | Nothing. The picker stays off and says "Could not load the team." | Reloads the page |
| The save gets no answer | Maybe. The picker shows the last owner it knows was saved | Reloads the page to see what is saved |

## Check

- Automated: `npx vitest run server/repos/contact-owner.test.ts server/routes/contact-owner.test.ts
  server/routes/contacts.test.ts`
- In the app: open a contact, pick Mia Sample, and reload. Mia Sample should still be the owner. Pick "No owner" and
  reload. It should be cleared
- A person checks: whether the right person owns each contact

## Known limits

- Losing access to a location does not clear the owner. The contact keeps that person, and the picker names them as
  no longer on this team until someone picks again.
- A person removed between the list loading and the save gets the plain refusal, not a fresh list. The list reloads
  when another contact is opened.
- An archived contact can still be given an owner. The contact page is where that happens, and it can read archived
  contacts.
- If two people change the owner at the same time, the later save wins. There is no warning.
- The owner is only shown on the contact page. The contact list, deal board and conversations do not show it, and
  nothing is filtered or sent by owner yet.
- Deals and conversations have their own older free-text `assignee` field, which this does not use or change.
