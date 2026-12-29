# Meeting prep: have the recap ready before a visit

One job: two hours before a visit, write that customer's recap so it is waiting on the appointment. Nothing is sent to
the customer. What the recap says, and how each line is checked, belongs to
[contact-recap](../contact-recap/CONTEXT.md).

## Inputs

- This run: visits that are scheduled or confirmed, start in the next two hours and have a customer linked
- Every run: `HOURS_BEFORE` in `server/jobs/meeting-prep.ts`, and the location's AI setting

Do not load: visits further away, past or cancelled visits, other locations.

To change this workflow, start with these files:

- [server/jobs/meeting-prep.ts](../../server/jobs/meeting-prep.ts): finds the visits and has the recaps written
- [server/index.ts](../../server/index.ts): runs it every minute on its own timer, so the AI never holds up a reminder
- [src/features/calendars/CalendarsPage.tsx](../../src/features/calendars/CalendarsPage.tsx): "Get ready" on a visit in
  the agenda view
- `mobile/app/(app)/appointment/[id].tsx`: the "Get ready" card on the appointment, where a reminder alert opens

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Find | Every minute, claims the visits that start in the next two hours | None | None |
| 2. Write | Asks for the customer's recap. With nothing new since the last one, it keeps that one | Writes the recap | None |
| 3. Read | Shows the saved recap on the appointment until the visit ends | None | Reads it, follows a source, or presses "Update" |

## Rules

Rules 1 to 5 are tested in `server/jobs/meeting-prep.test.ts`, rule 6 in `mobile/lib/same-as-web.test.ts`.

| # | Rule | Proof |
|---|---|---|
| 1 | Only a scheduled or confirmed visit with a customer, starting in the next two hours, is prepared | Tested |
| 2 | One start time asks the AI at most once, even if the AI does not answer | Tested |
| 3 | A visit moved to another time is prepared again | Tested |
| 4 | Two visits with the same customer, and nothing new between them, ask the AI once | Tested |
| 5 | Without AI set up for the location, nothing is written and nothing fails | Tested |
| 6 | The website and the phone offer "Get ready" on the same visits: scheduled or confirmed, not over, customer linked | Tested |

## Outputs

- The customer's row in `contact_recaps`, the same one the contact page shows. There is no second copy
- `appointments.prepared_for`: the start time the visit was last prepared for

## When something goes wrong

| What happened | What a person sees | What a person does |
|---|---|---|
| The AI did not answer | The older recap, or "Write a recap" | Presses the button |
| Something changed after it was written | The recap, marked out of date | Presses "Update" |
| The visit was booked less than two hours ahead | The recap, usually within a minute or two | Nothing |
| Nothing is saved about the customer | "Nothing is saved about this customer yet." (website). No card (phone) | Nothing |

## Check

- Automated: `npx vitest run server/jobs/meeting-prep.test.ts mobile/lib/same-as-web.test.ts`
- In the app: book a visit an hour from now for a sample contact, wait two minutes, then open "Get ready" on it. The
  demo server has no real AI: each line starts with "Demo:"
- A person checks: whether it is what they would want to know at the customer's door

## Known limits

- The month view on the website has no "Get ready". Use the agenda view or the contact page.
- The recap is about the customer, not this visit in particular.
