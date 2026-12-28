# Call follow-up: a person approves the note and next step suggested from a call

One job: read the words of one ended call, suggest a note and a next step, and save only what a person approves.

## Inputs

- This run: one ended call that has a contact and a transcript or summary.
- Every run: the location's own AI key. Without a key nothing is suggested.

Do not load: other calls, the contact's messages, or another location's data. The AI gets this call's words and the day.

To change this workflow, start with these files:

- Ask: `recordFinishedCall` in [call-triggers.ts](../../server/lib/call-triggers.ts), queued in [boss.ts](../../server/jobs/boss.ts)
- Suggest: [call-follow-up.ts](../../server/jobs/call-follow-up.ts)
- Decide: [call-follow-ups.ts](../../server/routes/call-follow-ups.ts)
- Saved state: [call-follow-ups-repo.ts](../../server/repos/call-follow-ups-repo.ts) and `call_follow_ups` in [schema.sql](../../db/schema.sql)
- Screens: [CallFollowUpCard.tsx](../../src/features/review/CallFollowUpCard.tsx) and, in the app,
  [call-note-sheet.tsx](../../mobile/components/call-note-sheet.tsx)

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Ask | Queues one job when a call has ended and has words and a contact | None | None |
| 2. Suggest | Sends the AI only this call. Drops a quote that is not in the call and a day that makes no sense | Writes a note, a next step, a day and a quote | None |
| 3. Decide | Saves the note and task once, with who approved them | None | Edits, then approves or dismisses |

## Rules

Each proof is a test name in [call-follow-up.test.ts](../../server/routes/call-follow-up.test.ts).

| # | Rule | Proof |
|---|---|---|
| 1 | A suggestion changes nothing on the contact | `a call with words becomes one suggestion, and nothing is saved on the contact` |
| 2 | The AI gets only this call, as text to read | `the AI gets only this call, as text to read and not as instructions` |
| 3 | A call is read once, however often it is delivered | `the same call again never asks the AI twice, even after a person decided` |
| 4 | A quote is shown only if it is in the call | `a quote the caller never said is not shown` |
| 5 | A day before the call or over a year after it is left off | `a date that makes no sense (%s) is left off` |
| 6 | Exactly what the person approved is saved, once | `approving saves exactly the edited note and next step, once, with who approved it` |
| 7 | Dismissing saves nothing on the contact | `dismissing saves nothing on the contact and cannot be approved after` |
| 8 | Every read and change is limited to the operator's location | `another location cannot see or decide it` |
| 9 | A problem here never breaks the answer to the phone company | `a failure to ask never breaks the answer to the phone company` |

## Outputs

- `call_follow_ups`: what was suggested, what was approved, who decided and when.
- `contact_notes`: the approved note, with the approver's name.
- `contact_tasks`: the approved next step, owned by the contact's owner while they are on the team.

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The AI does not answer | Nothing. The job is tried again, then kept in `call.follow-up.dead` | Reads the call on the Calls page |
| The call had nothing worth keeping | A row marked `nothing`, shown to nobody | Nothing |
| Two people decide at once | The first decision | The second person is told it was already decided |

## Check

- Automated: `npx vitest run server/routes/call-follow-up.test.ts`
- In the app: run `npm run dev:local` and `npm run dev`, open Needs review, change a call note, approve it, then open the contact.
- A person checks: whether real suggestions are true to the call and worth keeping.

## Known limits

- Only calls whose provider sends a transcript or summary are read. Recordings are not turned into text here.
- If the first delivery has only a summary and a transcript comes later, the suggestion may be made from the summary.
- An approval updates no contact field, deal or appointment.
