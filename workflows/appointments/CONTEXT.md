# Appointments: book, move and change status without double-booking a calendar

One job: save an appointment, a new time or a new status only when it does not overlap another live appointment on
the same calendar, and tell the person why when it is refused.

## Inputs

- This run: one calendar, the appointment being booked or changed, and the other live appointments on that calendar in
  the same location.
- Every run: the calendar's length, open hours, booking notice and booking window (used by the public page and the
  customer-chat AI only).

Do not load: another location's calendars or appointments.

To change this workflow, start with these files:

- Staff booking and changes: [calendars.ts](../../server/routes/calendars.ts)
- Public booking page: [public-booking.ts](../../server/routes/public-booking.ts)
- Customer-chat AI booking: [agent-tools.ts](../../server/lib/agent-tools.ts)
- Assistant booking (a person confirms): [operator-tools.ts](../../server/lib/operator-tools.ts)
- Saved state: [appointments-repo.ts](../../server/repos/appointments-repo.ts) and [schema.sql](../../db/schema.sql)
- Screens: [the calendars folder](../../src/features/calendars)

Current state is in Postgres, not in files here. The overlap check and the save are one database statement, so a
booking that lands between a check and a save is still refused.

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Book (staff) | Saves the appointment only if nothing live overlaps it. Otherwise names what it overlaps | None | Picks the calendar, title, time and length |
| 2. Book (public page) | Offers only open times. Saves only if nothing overlaps. Never names other appointments | None | The visitor picks a time |
| 3. Book (customer-chat AI) | Saves only if nothing overlaps. Tells the AI the time was just taken, without naming anything | Picks a time with the customer and books it on its own | None |
| 4. Book (assistant) | Refuses a proposal that overlaps, naming what is in the way. Checks again when the person confirms | Proposes a booking | Confirms or ignores the proposal |
| 5. Move | Saves the new time only if nothing live overlaps it, leaving the appointment itself out | None | Picks a new date, time and length |
| 6. Change status | Cancelling, completing, no-show and confirming always save. Turning a cancelled appointment back on saves only if its time is free | None | Picks the status |

## Rules

Each proof is a test name in [appointment-edits.test.ts](../../server/routes/appointment-edits.test.ts).
"App" means it was also checked in the web app with sample data.
Each rule was also broken on purpose in the code, one at a time: 18 of 18 server breaks and 8 of 8 screen breaks were
caught. One screen break (the status not put back after a refusal) was missed at first and caught once proof 9 was added.

| # | Rule | Proof |
|---|---|---|
| 1 | Two live appointments on one calendar never overlap in time. Back-to-back is fine. Other calendars don't count. Cancelled appointments hold no time | "a staff booking that overlaps another is refused and names it", "the same time on another calendar is allowed", "a cancelled appointment does not hold its time". App |
| 2 | A booking or move that lands between the check and the save is still refused | "a booking that lands between the check and the save is still refused and named", "an appointment that lands between the check and the save still blocks the move" |
| 3 | Moving onto another appointment changes nothing and names it. Moving over its own old time is fine | "moving onto another appointment is refused, names it, and changes nothing", "moving an appointment over its own old time is allowed". App |
| 4 | A change saves all its parts or none. An end that isn't after its start is never saved | "when the new time overlaps, the new status is not saved either", "the saved data refuses an end that is not after the start, even without the route" |
| 5 | Turning a cancelled appointment back on is refused when its time is taken | "turning a cancelled appointment back on is refused when its time is taken", "turning it back on when another appointment starts at the same moment is a 409, not a crash". App |
| 6 | Appointments that already overlap can still be confirmed, completed, marked no-show or cancelled | "appointments that already overlap can still be marked %s" (run for each of the four) |
| 7 | Every way of booking gets the same check. The public page and the customer-chat AI never name another appointment | the four tests under "rule 5: every way of booking gets the same check" |
| 8 | Another location's appointments never block, show up or change | "another location's data never blocks or shows up here", "an appointment in another location is not found and not changed" |
| 9 | Every refusal is one sentence that ends with "Nothing was changed." or says what to do | "rule 6: errors are sentences", "an empty change is refused with a sentence" |
| 10 | The screen keeps what was typed when a booking or move is refused, and shows the reason in the window | App only |
| 11 | A refused or unconfirmed status change puts the saved status back and names the appointment | App only |
| 12 | A double-click books or moves once. The screen never retries a change it couldn't confirm | App only |
| 13 | A change can say what status it expects to find (`was`). When the appointment has moved on since, it is refused and nothing changes | "PATCH /appointments/:id does not confirm a booking that was cancelled since the alert" in [calendars.test.ts](../../server/routes/calendars.test.ts) |

## Outputs

- One row per appointment in `appointments`, with its calendar, times and status.

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The time overlaps another appointment | Nothing changes | Picks another time, or moves or cancels the other appointment |
| The server never answered a booking or move | Unknown. The list reloads what is saved | Checks the calendar before trying again |
| The server never answered a status change | Unknown. The saved status comes back after the reload | Refreshes the page if the status looks wrong |
| Two old appointments already overlap (saved before this rule) | Both stay | Moves or cancels one. Their statuses can still change |

## Check

- Automated: `npx vitest run server/routes/appointment-edits.test.ts server/routes/calendars.test.ts server/routes/public-booking.test.ts`
- In the app: on the demo's Calendars page, book over an existing appointment. The window stays open and names it.
  Move the time to right after it and it books. Use Change time on another appointment the same way.
- A person checks: whether a calendar should ever allow overlaps (group sessions, rooms or a "book anyway" choice).

## Known limits

- On real Postgres, two overlapping bookings saved at the very same moment can both get in. Only the exact same start
  time is always stopped, by the `appointments_no_double_book` index. A database rule that stops all overlaps would fail
  on locations that already have overlapping appointments, so it isn't added yet.
- Staff bookings and moves ignore the calendar's buffer, open hours and notice. Only the public page and the
  customer-chat AI use them.
- No group sessions or parallel bookings on one calendar.
- Change time is on the agenda view only, not the month view.
- Staff bookings don't start the "appointment booked" automation. That is its own backlog item.
