# Call follow-up: a person approves the note and next step suggested from a call or a conversation

One job: read the words of one ended call, or one conversation that went quiet, suggest a note and a next step, and save only what a person approves.

## Inputs

- This run: one ended call that has a contact and a transcript or summary, or one conversation ten minutes after the
  customer's latest message.
- Every run: the location's own AI key. Without a key nothing is suggested.

Do not load: other calls, other conversations, or another location's data. The AI gets these words and their days.

To change this workflow, start with these files:

- Ask: `recordFinishedCall` in [call-triggers.ts](../../server/lib/call-triggers.ts) for a call, `onInbound` in
  [index.ts](../../server/index.ts) for a message, both queued in [boss.ts](../../server/jobs/boss.ts)
- Suggest: [call-follow-up.ts](../../server/jobs/call-follow-up.ts)
- Decide: [call-follow-ups.ts](../../server/routes/call-follow-ups.ts)
- Saved state: [call-follow-ups-repo.ts](../../server/repos/call-follow-ups-repo.ts) and `call_follow_ups` in [schema.sql](../../db/schema.sql)
- Screens: [CallFollowUpCard.tsx](../../src/features/review/CallFollowUpCard.tsx) and, in the app,
  `CallNoteCard` in [review-cards.tsx](../../mobile/components/review-cards.tsx)

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Ask | Queues one job when a call has ended and has words and a contact, or ten minutes after a customer's message | None | None |
| 2. Suggest | Stops if the customer has written again since. Sends the AI only this call or conversation. Drops a quote the customer did not say and a day that makes no sense | Writes a note, a next step, a day and a quote | None |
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
| 10 | Messages are read only once the customer stops writing | `nothing is read while the customer is still writing`, and `a call is read right away, and messages only after ten quiet minutes` in [boss.test.ts](../../server/jobs/boss.test.ts) |
| 11 | The same messages are read once, and after a person decides only newer ones are read | `the same messages are never read twice, even after a person decided`, `after a person decides, only what was written since is read` |
| 12 | A conversation has one waiting suggestion: a newer one replaces it | `new messages before a person decides replace the suggestion with one that covers it all` |
| 13 | Only the customer's own words are quoted, and a customer cannot pass for the business | `words only the business wrote are never shown as the customer said`, `a customer cannot write a line that looks like the business wrote it` |
| 14 | A message that never went out, or is over a week older than the latest, is not read | `a text that never went out is left out, and so is anything over a week older` |
| 15 | The person sees the messages that were read, the last 2,000 characters of them | `a reply sent while it was quiet is read too, and the person sees exactly the messages that were read` |

## Outputs

- `call_follow_ups`: what was suggested, what was approved, who decided and when.
- `contact_notes`: the approved note, with the approver's name.
- `contact_tasks`: the approved next step, owned by the contact's owner while they are on the team.

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The AI does not answer | Nothing. The job is tried again, then kept in `call.follow-up.dead` | Reads the call on the Calls page, or the conversation |
| The words had nothing worth keeping | A row marked `nothing`, shown to nobody | Nothing |
| Two people decide at once | The first decision | The second person is told it was already decided |

## Check

- Automated: `npx vitest run server/routes/call-follow-up.test.ts`
- In the app: run `npm run dev:local` and `npm run dev`, open Needs review, change a note, approve it, then open the contact.
- A person checks: whether real suggestions are true to the words and worth keeping.

## Known limits

- Only calls with words are read: a voicemail, an AI call, or a call written down by
  [call-words](../call-words/CONTEXT.md). Recordings are not turned into text here.
- If the first delivery has only a summary and a transcript comes later, the suggestion may be made from the summary.
- Only texts and the shared inbox are read. Emails, and messages from Instagram, Messenger and Beeper, are not yet.
- Pictures are not read. A STOP or HELP text is never read on its own.
- An approval updates no contact field, deal or appointment.
