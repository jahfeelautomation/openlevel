# Quiet deals: show open deals nobody has been in touch about

One job: find open deals with no contact for 7 days and nothing planned, and show them where a person will see them.
No AI. Nothing is sent and nothing is changed.

## Inputs

- This run: the location's open deals, and for each deal's contact the time of its messages, calls, visits and open tasks
- Every run: the number of days, `QUIET_DAYS` in `server/repos/quiet-since.ts`

Do not load: what the messages say, call recordings, other locations.

To change this workflow, start with these files:

- [server/repos/quiet-since.ts](../../server/repos/quiet-since.ts): the one rule for what is quiet
- [server/repos/opportunities-repo.ts](../../server/repos/opportunities-repo.ts): `quiet`, and `quiet_since` on every deal
- [src/features/opportunities/quiet.ts](../../src/features/opportunities/quiet.ts) and
  [mobile/lib/deals.ts](../../mobile/lib/deals.ts): the words
- Shown on Today, on the board and, in the phone app, on the deal itself

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Look | Works out the last contact for each open deal, every time a page asks. Nothing is stored | None | None |
| 2. Show | Today lists quiet deals, the biggest first. The board says how many days on the card | None | Decides what to do |
| 3. Clear | The deal leaves the list by itself after new contact, a booked visit or a dated task | None | Gets in touch, or plans it |

## Rules

Tested in `server/routes/quiet-deals.test.ts`, `src/features/opportunities/quiet.test.ts` and
`mobile/lib/same-as-web.test.ts`.

| # | Rule | Proof |
|---|---|---|
| 1 | An open deal is quiet after 7 days without contact. With no contact yet, it counts from the day it was added | Tested |
| 2 | Contact is a message either way that got through, a call that connected, a voicemail, or a visit that happened | Tested |
| 3 | An automatic message, a failed one, an unanswered call, and a cancelled or missed visit are not contact | Tested |
| 4 | A visit on the books or an open task due later means there is a plan, so the deal is not quiet | Tested |
| 5 | Won, lost and abandoned deals are never quiet | Tested (won, lost) |
| 6 | Today, the board and the deal use the same rule and the same words, on the website and the phone | Tested |
| 7 | Only people who can use the location see its deals | Tested |

## When something goes wrong

| What happened | What a person sees | What a person does |
|---|---|---|
| The deals could not load | "Could not load the deals." The rest of Today still shows (website) | Reloads |
| A customer was reached outside OpenLevel | The deal still shows as quiet | Adds a task with a date, or books the visit |

## Check

- Automated: `npx vitest run server/routes/quiet-deals.test.ts src/features/opportunities/quiet.test.ts mobile/lib/same-as-web.test.ts`
- In the app: open Today, add a dated task to a quiet deal's contact, reload, and see it leave the list
- A person checks: whether 7 days suits the business

## Known limits

- A deal with no customer is never quiet, because there is nobody to have been in touch with.
- Contact counts for the customer, not the deal. Two open deals for one customer go quiet together.
- Emails and calls made outside OpenLevel do not count yet.
- The number of days is the same for every location.
- No phone alert is sent about a quiet deal.
