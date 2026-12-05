# Deal updates: change one deal without losing part of the change

One job: take one request to change an existing deal, and either save all of it or refuse it and save nothing.

## Inputs

- This run: the deal, the requested change, and the target stage if the deal is moving
- Every run: the signed-in operator and the location (sub-account) they can use

Do not load: another location's deals or stages, contacts, conversations or automations.

To change this workflow, start with these files:

- [server/routes/opportunities.ts](../../server/routes/opportunities.ts): only `patchSchema`, the `PATCH /:id` route,
  and the contact refusal in `POST /`
- [server/repos/opportunities-repo.ts](../../server/repos/opportunities-repo.ts): only `move`, `setStatus` and `update`,
  and the contact check in `create`
- [server/lib/operator-tools.ts](../../server/lib/operator-tools.ts): only the `move_opportunity` and
  `set_opportunity_status` cases, and `confirmOperatorWrite`
- [mcp/server.mjs](../../mcp/server.mjs): only `update_opportunity`
- [src/features/opportunities/OpportunitiesPage.tsx](../../src/features/opportunities/OpportunitiesPage.tsx) and
  [NewOpportunityDialog.tsx](../../src/features/opportunities/NewOpportunityDialog.tsx): the deal board and its
  new-deal form, for rules 11 to 14

## Three kinds of change

A request makes one kind of change:

- **Stage:** `stageId`
- **Status:** `status` (open, won, lost or abandoned)
- **Details:** any of `name`, `valueCents`, `contactId`, `source` and `assignee`, together

`null` clears a contact, source or assignee. It still counts as a change.

## Steps

There are three ways to ask for a change. Only the in-app assistant needs a second confirmation. An automation's
"Move a deal" step also moves deals, without any of these requests. Its rules are rules 15 to 19 in
[automation-steps](../automation-steps/CONTEXT.md).

| Step | Code | AI | Person |
|---|---|---|---|
| 1a. Ask in the web app | Sends only the stage or only the status, once. Shows the reason for a refusal, or that the change could not be confirmed, then reloads what is saved. Never resends by itself | None | Drags the deal or sets its status, and reads the message if one shows |
| 1b. Ask the in-app assistant | Checks the suggested change. Saves nothing yet. It can suggest a stage or status change, not a details change | Suggests one change | Reads the suggestion and confirms it, or leaves it |
| 1c. Use the MCP | Refuses a mixed change before calling the API. **Has no confirmation step of its own** | An AI connected to the MCP can make the change | Chooses which AI can use the MCP, and its operator login |
| 2. Check the change | The API refuses mixed changes and empty ones. For a move, it checks that the stage is in the deal's pipeline and location. The assistant makes one kind of change and repeats its checks after the person confirms | None | None |
| 3. Save it | Saves the change with one database update, limited to this location. A new contact is checked in that same update | None | None |

## Rules

Code enforces these. Rules 1 to 7 are tested with a stand-in database, and the MCP test uses a stand-in API. Rules 8
and 9 are tested against the real routes and SQL in a test database (PGlite). Rules 1 to 9 were not checked in the app. The web
app never sends a mixed or empty change, or a contact from another location. Contacts are archived, never deleted, so a
contact archived after the form opened still counts as here (see Known limits). Each part of rules 8 and 9
was also broken on purpose in the code, one at a time, and every break was caught (10 of 10).

Rules 10 to 14 cover what the deal board shows. "App" means it was checked in the web app with sample data, in a
browser. Some app checks use a stand-in: a network failure, or a refusal the server cannot be made to give from the
screen. A stage deleted while the board is open is a real refusal. Each part of rules 10 to 14 was also broken on
purpose, one at a time: the server tests caught 2 of 2 breaks and the app checks caught 15 of 15.

| # | Rule | Proof |
|---|---|---|
| 1 | The API refuses a mixed change before any database call. The error says nothing was changed | `a mixed deal update is refused before any database call (%s)`, all 7 cases |
| 2 | A `null` detail counts as a change, so sending one with a stage or status is also refused | `a mixed deal update is refused before any database call (%s)`, the "stage and clearing the contact" case. Clearing a source or assignee uses the same check but has no case of its own |
| 3 | Every detail, including source and assignee, counts as part of the details group | `a mixed deal update is refused before any database call (%s)`. Its cases cover name, value, contact, source and assignee |
| 4 | The details can all be changed in one request, with one database update | `all the deal details can be changed in one request` |
| 5 | The API refuses to move a deal to a stage in another pipeline | `PATCH /:id rejects moving a card into another pipeline stage (400)`. It checks the answer, not that nothing was saved |
| 6 | The MCP refuses a mixed change before it calls the API | `a mixed deal update is refused before any call, so no half-change is reported as done` |
| 7 | The assistant refuses to suggest moving a deal to another pipeline's stage | `move_opportunity rejects a stage from a different pipeline before proposing`. No test covers the same check when a person confirms |
| 8 | A deal only ever points at a contact in its own location. Creating or changing a deal with a contact from another location, or one that does not exist, is refused and nothing is saved. The check is part of the save, so a contact removed in between still counts | `deal-contact.test.ts`, "rule 8": both refusals for create and change, the saves that should work, the contact removed between check and save, another location's deal still not found, and the data layer refusing without the route |
| 9 | An empty change is refused and the deal is not touched, not even `updated_at`. Fields the API does not know count as empty | `deal-contact.test.ts`, "rule 9", and `update with an empty patch writes nothing and returns the row as it is` |
| 10 | A move or new deal into a stage that is gone, or in another pipeline, is refused with one plain sentence and nothing is saved | `deal-contact.test.ts`, "rule 10". App |
| 11 | If the pipelines or deals fail to load, the board says so and offers Try again. It never shows "No pipelines yet" or an empty board instead | App only |
| 12 | A refused move or status change shows the reason. A change with no answer says it could not be confirmed. Either way the board then reloads the saved stages and deals, and nothing is resent | App only. The status refusal is a stand-in |
| 13 | A refused new deal keeps the form open with what was typed and shows the reason. A stage that is gone is no longer offered, and Create waits until one is chosen. A new deal with no answer closes the form, says it could not be confirmed, and shows what is saved | App only |
| 14 | A double-click on Create opportunity sends one request and saves one deal | App only |

## Outputs

- The updated deal, with a new `updated_at`. There is no history of earlier stages, statuses or details

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| A request mixes kinds of change | Nothing | Sends each kind of change separately |
| The request has nothing to change | Nothing | Sends the change that was meant |
| The contact is in another location, or was removed | Nothing | Picks a contact in this location, or clears it |
| The stage is unknown or in another pipeline, for example deleted while the board was open | Nothing | Reads the reason on the board. The board reloads the current stages, so they pick one again |
| A change or a new deal gets no answer | Maybe. The board reloads and shows what is saved | Checks the board before trying again |
| The board cannot load | Nothing. The board shows a failure message, not an empty board | Clicks Try again |
| The deal is missing, or in another location | Nothing | Refreshes the board |
| A separate request fails after an earlier one worked | Only the earlier change | Checks the deal, then sends only the missing change |

## Check

- Automated: `npx vitest run server/routes/opportunities.test.ts server/routes/deal-contact.test.ts
  server/repos/opportunities-repo.test.ts server/lib/operator-tools.test.ts`
- MCP: run `npm test` in `mcp/`, after installing that folder's packages
- In the app: move a deal, then mark it won. Refresh. Both changes should still be there. Then delete an empty stage
  in Settings, Pipelines while the board is open in another tab, and drag a deal into it: the board should say why and show the
  deal where it was
- A person checks: whether the stage, status and details are right for the customer

## Known limits

- Separate requests are separate saves. To save a stage and status together, the API would need a new design.
- If two people change the same thing, the later save wins. There is no warning.
- The stage is checked just before the move is saved, not in the same database update.
- The server cannot tell an AI using an operator login from a person. Connecting an AI to the MCP lets it change deals
  without a confirmation step in Open Level.
- An archived contact still counts as in this location, so a deal can be linked to one. Rule 8 refuses only contacts
  from another location and ids that do not exist.
- Won and Lost have no double-click guard of their own. The buttons go away once the card shows the new status, and
  sending the same status twice changes nothing more.
- After a change with no answer, the board shows what is saved but does not say whether that change was the one saved.
- The mobile app only shows deals.
- The test database runs one query at a time, so rule 8's "removed in between" test proves the condition in the SQL,
  not how two real Postgres connections behave at the same moment.
- This contract does not cover creating deals or changing pipelines, except the contact check in rule 8.
