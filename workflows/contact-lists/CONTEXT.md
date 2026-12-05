# Contact lists: a saved, named filter of contacts

One job: let a person save a set of conditions under a name, and tell campaigns and automations who matches it at the
moment they use it, failing to no one rather than everyone.

## Inputs

- This run: one list (its name and filter), or a filter being built, and the location's contacts, deals and timeline
- Every run: the location's team and pipeline stages, to check the owner and stage a filter names

Do not load: another location's anything, message bodies, or the AI.

To change this workflow, start with these files:

- [server/lib/contact-list-filter.ts](../../server/lib/contact-list-filter.ts): the filter's strict schema, what
  "activity" means, and `compileListFilter`, the one place a filter becomes SQL
- [server/repos/contact-lists-repo.ts](../../server/repos/contact-lists-repo.ts): saving, deleting and members
- [server/routes/contact-lists.ts](../../server/routes/contact-lists.ts): the list routes
- [server/routes/campaigns.ts](../../server/routes/campaigns.ts): a campaign to a list
- [server/jobs/workflow-dispatcher.ts](../../server/jobs/workflow-dispatcher.ts): an automation limited to a list
- [server/routes/workflows.ts](../../server/routes/workflows.ts): `checkTriggerConfig` and the dry run's `listNotice`
- [db/schema.sql](../../db/schema.sql): `contact_lists` and `campaigns.audience_list_id`
- [src/features/contacts/ContactListDialog.tsx](../../src/features/contacts/ContactListDialog.tsx) and
  `ContactsPage.tsx`: making, viewing and deleting lists

## Steps

No AI takes part.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Build | Counts who matches the conditions right now, on the server | None | Picks conditions and a name, then saves |
| 2. Save | Checks the filter is strict and has at least one condition, and that its owner and stage belong to this location. Refuses a name this location already uses, ignoring case | None | None |
| 3. View | Works out the members on the server; the Contacts page only shows the ids it gets back | None | Picks the list on Contacts |
| 4. Campaign | When the send starts, works out the members again and sends to them (opt-outs are still skipped, as for any campaign) | None | Picks the list as the audience and presses Send |
| 5. Automation | When the trigger fires, starts the run only if the contact is in the list at that moment | None | Picks the list under "Runs for" on the trigger |
| 6. Delete | Refused while a draft campaign or any automation uses the list, naming them | None | Moves them to another audience first |

## What a filter means

Every condition must hold.

- Tags: has all of, has any of, has none of. Tags match exactly, as a campaign's tag audience always has ("VIP" and
  "vip" are different tags).
- Owner: one person on this team, or nobody.
- Stage: has an open deal in that stage. Won and lost deals keep their stage but do not count.
- Activity: the newest row on the contact's timeline that an automation did not make, or when the contact was added if
  that is newer. "Active in the last N days" and "no activity in the last N days" both use it.
- Archived contacts are never in a list.

## Rules

| # | Rule | Proof (`server/routes/contact-lists.test.ts`) |
|---|---|---|
| 1 | Tags match exactly; archived contacts and other locations never match | `tags match exactly...` |
| 2 | Owner is one person on this team or nobody; someone from another team is refused | `owner: one person on the team...` |
| 3 | Stage means an open deal here; won deals and other locations' rows do not count | `stage: an open deal in that stage here...` |
| 4 | Activity ignores rows an automation made and other locations' rows; being added counts | `activity: automation rows and other locations...` |
| 5 | A filter with no conditions, an unknown key or a bad value is refused | `a filter is strict...` |
| 6 | Names are unique per location, ignoring case | `names are unique per location...` |
| 7 | A list is only seen, changed or used from its own location | `a list is only ever seen, changed or used from its own location` |
| 8 | A campaign to a list sends to its members when it starts, and no one else | `a campaign to a saved list sends to its members...` |
| 9 | A campaign whose list is gone, or saved with a condition this version can't read, sends to no one and stays a draft | `a campaign whose list is gone or unreadable...` |
| 10 | A list a draft campaign or an automation uses cannot be deleted; the refusal names them | `a list a draft campaign or an automation uses cannot be deleted...` |
| 11 | An automation limited to a list starts only for contacts in it; a skipped event saves nothing, so it can start later | `an automation limited to a list starts only for contacts in it...` |
| 12 | An automation whose list can't be read starts for no one | `an automation whose list is unreadable starts for no one` |
| 13 | The dry run says whether the contact is in the automation's list | `the dry run says whether the contact is in the automation’s list` |

## Check

- Automated: `npx vitest run server/routes/contact-lists.test.ts`
- A person checks: the count while building a list, then the contacts shown when the list is picked.

## Known limits

- An automation checks the list only when it starts. A contact who leaves the list during a wait still gets the later
  steps.
- A campaign to a list over 5,000 contacts is refused, not cut short.
- No "or" between conditions. Make two lists instead.
- A list's count can change between building it and using it; it always means "right now".
- A test run a person starts by hand runs for the contact they picked, whatever the list says. The dry run says
  whether the list would have let it start.
