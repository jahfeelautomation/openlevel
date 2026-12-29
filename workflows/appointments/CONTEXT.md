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
| 7. Check in and leave | On the phone, saves who arrived, when, and where if they allow it; then when they left. A check-in made by mistake can be taken back | None | Taps "I'm here", then "I'm leaving" |
| 8. Pick who does the visit | Saves one person on this team, or nobody, and alerts the person picked | None | Picks the person when booking, or later |
| 9. Repeat a visit | Books 2 to 52 visits, every week, 2 weeks or month, or books none and names the date in the way | None | Picks how often and how many when booking. Can later cancel one visit, or one and all the later ones |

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
| 14 | The first arrival is kept. Tapping again changes nothing | "keeps the first arrival when someone taps again" in [visit-check-in.test.ts](../../server/routes/visit-check-in.test.ts) |
| 15 | The place is optional. Saying no, having location off, or a phone that can't find itself never stops a check-in | "works without a place" in [visit-check-in.test.ts](../../server/routes/visit-check-in.test.ts); [where.test.ts](../../mobile/lib/where.test.ts) |
| 16 | The phone reads its place only when the person taps "I'm here", never in the background | "never reads the place when the person says no" in [where.test.ts](../../mobile/lib/where.test.ts); `app.json` asks for location only while the app is in use |
| 17 | Half a place, or one that isn't on the map, is refused and nothing is saved | "refuses half a place and a place that is not on the map" in [visit-check-in.test.ts](../../server/routes/visit-check-in.test.ts) |
| 18 | A cancelled appointment can't be checked in to, and nobody can leave a visit no one arrived at | "refuses a cancelled visit" and "refuses to leave a visit nobody arrived at" in [visit-check-in.test.ts](../../server/routes/visit-check-in.test.ts) |
| 19 | Taking back a check-in also removes the saved place | "takes back a check-in made by mistake, place included" in [visit-check-in.test.ts](../../server/routes/visit-check-in.test.ts) |
| 20 | Another business's appointment is not found | "does not find a visit of another business" in [visit-check-in.test.ts](../../server/routes/visit-check-in.test.ts) |
| 21 | The phone offers "I'm here" only on the day of the visit | "offers "I'm here" all day long on the day of the visit" in [appointments.test.ts](../../mobile/lib/appointments.test.ts) |
| 22 | The website's agenda shows who arrived, when, how it ended and a map link when a place was saved | [check-in.test.ts](../../src/features/calendars/check-in.test.ts) |
| 23 | A visit is done by one person on the team, or by nobody. It can be picked at booking or changed later | "a visit is booked for one person on the team" and "a visit is given to someone, then to nobody" in [visit-staff.test.ts](../../server/routes/visit-staff.test.ts) |
| 24 | Someone outside the team can't be picked. Nothing is booked or changed | "a visit cannot be booked for someone who is not on the team" and "giving a visit to someone outside the team changes nothing" in [visit-staff.test.ts](../../server/routes/visit-staff.test.ts) |
| 25 | Another business can't give out this visit | "another business cannot give out this visit" in [visit-staff.test.ts](../../server/routes/visit-staff.test.ts) |
| 26 | The calendar says who is doing each visit, on the phone and the website, even after that person leaves the team | "the calendar list says who is doing each visit" in [visit-staff.test.ts](../../server/routes/visit-staff.test.ts); "names the person, or says nobody is picked" in [appointments.test.ts](../../mobile/lib/appointments.test.ts); "still shows someone who has left the team" in [visit-staff.test.ts](../../src/features/calendars/visit-staff.test.ts) |
| 27 | Booking, change, reminder and morning summary alerts follow the person doing the visit | [app-notifications](../app-notifications/CONTEXT.md), rule 20 |
| 28 | A repeat books every visit or none. When one date overlaps, it says which date and which appointment | "when one date is taken, none of them are booked and the date is named" in [visit-repeat.test.ts](../../server/routes/visit-repeat.test.ts) |
| 29 | Every visit keeps the same clock time in the calendar's time zone when the clocks change | "a weekly visit keeps its clock time when the clocks change" in [visit-repeat.test.ts](../../server/routes/visit-repeat.test.ts) |
| 30 | A monthly visit on a day the month doesn't have uses that month's last day, then goes back to its own day | "a monthly visit on the 31st uses the last day of shorter months" in [visit-repeat.test.ts](../../server/routes/visit-repeat.test.ts) |
| 31 | Booking a repeat starts the booking automations and the "assigned" alert once, for the first visit | "booking a repeat starts the booking automations once", "the person picked for a repeat gets one alert, not one per visit" in [visit-repeat.test.ts](../../server/routes/visit-repeat.test.ts) |
| 32 | "Cancel this and later" leaves earlier visits alone, and any that are done, missed or already arrived at. The person doing them gets one alert with the count | "cancelling from one visit on leaves the earlier ones", "cancelling the rest leaves visits that are done", "cancelling the rest leaves a visit someone has arrived at", "cancelling the rest sends one alert that counts the later visits" in [visit-repeat.test.ts](../../server/routes/visit-repeat.test.ts) |
| 33 | The website and the phone offer "this and later" only on a visit of a repeat that is still to come | "only a live visit of a repeat can cancel the rest" in [visit-repeat.test.ts](../../src/features/calendars/visit-repeat.test.ts); "offers to cancel the later ones only on a visit of a repeat that nobody has arrived at" in [appointments.test.ts](../../mobile/lib/appointments.test.ts) |


## Outputs

- One row per appointment in `appointments`, with its calendar, times and status. It also holds who is
  doing the visit when someone is picked. After a check-in it holds who arrived, when they arrived and left, and the place if they allowed it. The place stays inside the business: the
  public booking page and the shared Today feed don't carry it.

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The time overlaps another appointment | Nothing changes | Picks another time, or moves or cancels the other appointment |
| The server never answered a booking or move | Unknown. The list reloads what is saved | Checks the calendar before trying again |
| The server never answered a status change | Unknown. The saved status comes back after the reload | Refreshes the page if the status looks wrong |
| Two old appointments already overlap (saved before this rule) | Both stay | Moves or cancels one. Their statuses can still change |

## Check

- Automated: `npx vitest run server/routes/appointment-edits.test.ts server/routes/calendars.test.ts server/routes/public-booking.test.ts server/routes/visit-check-in.test.ts server/routes/visit-staff.test.ts server/routes/visit-repeat.test.ts src/features/calendars/visit-staff.test.ts mobile/lib/appointments.test.ts mobile/lib/where.test.ts src/features/calendars/check-in.test.ts`
- In the app: on the demo's Calendars page, book over an existing appointment. The window stays open and names it.
  Move the time to right after it and it books. Use Change time on another appointment the same way.
- A person checks: whether a calendar should ever allow overlaps (group sessions, rooms or a "book anyway" choice).

## Known limits

- On real Postgres, two overlapping bookings saved at the very same moment can both get in. Only the exact same start
  time is always stopped, by the `appointments_no_double_book` index. A database rule that stops all overlaps would fail
  on locations that already have overlapping appointments, so it isn't added yet.
- Staff bookings and moves ignore the calendar's buffer, open hours and notice. Only the public page and the
  customer-chat AI use them.
- No group sessions or parallel bookings on one calendar, even when two different people would do them. Use a calendar
  for each person who works at the same time as someone else.
- A repeat has a set number of visits, up to 52. It doesn't go on forever, and moving one visit moves only that one.
- One person per visit. The month view doesn't show who it is.
- Change time, check-ins and "Get ready" ([meeting-prep](../meeting-prep/CONTEXT.md)) are on the agenda view only, not
  the month view.
- Checking in is on the phone only. The website shows it.
- A check-in is one moment. There is no live tracking of where staff are.
