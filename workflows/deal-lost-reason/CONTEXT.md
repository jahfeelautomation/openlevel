# Deal lost reason: say why a deal was lost, and see which reasons come up most

One job: when a person marks a deal lost, let them say why in their own words, keep it on the deal and its history,
and count this location's lost deals by reason.

## Inputs

- This run: the deal, and the reason the person typed (or none)
- Every run: this location's lost deals and their reasons, only to suggest and count them

Do not load: another location's deals, contacts, messages, or anything the AI wrote.

To change this workflow, start with these files:

- [db/schema.sql](../../db/schema.sql): only `opportunities.lost_reason` and `opportunity_status_changes.reason`
- [server/repos/opportunities-repo.ts](../../server/repos/opportunities-repo.ts): `setStatusReporting` and
  `lostReasons`
- [server/routes/opportunities.ts](../../server/routes/opportunities.ts): `lostReason` in `patchSchema`, the check in
  `PATCH /:id`, and `GET /lost-reasons`
- [src/features/opportunities/LostDealDialog.tsx](../../src/features/opportunities/LostDealDialog.tsx): the question
- [src/features/opportunities/OpportunitiesPage.tsx](../../src/features/opportunities/OpportunitiesPage.tsx) and
  [OpportunityCard.tsx](../../src/features/opportunities/OpportunityCard.tsx): Lost asks first; the card and the
  "Why deals were lost" list show the reasons

## Steps

The AI never writes a reason. The in-app assistant's approve-first "set deal status" tool can mark a deal lost, and
then it has no reason. The MCP has no reason field.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Click Lost on a deal | Opens "Why was it lost? (optional)" with reasons this location used before as suggestions | None | Clicks Lost |
| 2. Mark lost | Saves the status and the reason, trimmed, in one statement, with the reason on the status change too. Blank saves no reason. Sends once | None | Types a reason or leaves it blank, then Mark lost |
| 3. Check it | Refuses a reason with any status but Lost, and a reason over 300 characters. Marking an already lost deal lost changes nothing, its reason included | None | Reads the refusal |
| 4. Show it | The card says "Lost: <reason>". "Why deals were lost" counts this location's lost deals by reason, most common first, with reasons that differ only in letter case or spaces together | None | Reads it |
| 5. Reopen or win | Clears the deal's reason. The history keeps it | None | Changes the status |

## Rules

Rules 1 to 8 are tested against the real route and SQL (PGlite) in `server/routes/deal-lost-reason.test.ts`. Rules 9
and 10 are tested in `src/features/opportunities/lost-reason.test.ts`. "App" means it was checked in the web app with
sample data, in a browser (`ui-proof/deal-lost-reason` in the private project notes).

| # | Rule | Proof |
|---|---|---|
| 1 | Marking a deal lost saves the reason, trimmed, on the deal and on its status change, and starts "Deal status changed" automations once | `marking a deal lost saves the reason...`. App |
| 2 | The reason is optional: blank or missing saves the deal as lost with no reason | `a reason is optional...`. App |
| 3 | A reason with any other status, or alone, is refused and nothing changes | `a reason only goes with Lost...` |
| 4 | Reopening or winning a lost deal clears its reason, and the history keeps it | `reopening or winning a lost deal clears its reason...` |
| 5 | Marking a lost deal lost again changes nothing, its reason included | `marking a deal lost again changes nothing...` |
| 6 | A reason over 300 characters is refused | `a reason longer than 300 characters is refused` |
| 7 | The reasons list counts only this location's lost deals, by reason, most common first | `the reasons list counts this location's lost deals...`. App |
| 8 | Another location's deal cannot be marked lost | `another location's deal cannot be marked lost with a reason` |
| 9 | The card says "Lost: <reason>", or just "Lost" with none | `the card says why a deal was lost...`. App |
| 10 | Mark lost sends once, however fast it is clicked | App, with a double-click |

## Outputs

- `opportunities.lost_reason`: the reason while the deal is lost, empty otherwise
- `opportunity_status_changes.reason`: the reason saved with each change to Lost
- `GET /opportunities/lost-reasons`: this location's reasons with counts

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The deal was already lost in another tab | Nothing new; the first reason stays | Reads the board, which shows what is saved |
| No answer from the server | Maybe saved | The board says it could not confirm and shows what is saved |

## Check

- Automated: `npx vitest run server/routes/deal-lost-reason.test.ts src/features/opportunities/lost-reason.test.ts`
- In the app: with sample data, click Lost on a deal, type a reason, double-click Mark lost, see "Lost: <reason>" on
  the card and the reason in "Why deals were lost". Mark another deal lost with no reason
- A person checks: whether the suggestions help, and whether the reasons list answers "why are we losing deals"

## Known limits

- The reason is free text. There is no fixed list of reasons to pick from.
- A lost deal's reason cannot be changed without reopening it.
- Automations do not see the reason.
- Abandoned deals have no reason.
