# App alerts: the right people hear about it once, on every phone they use

One job: when something happens that a teammate should know about, put it in their bell and buzz their phones, once.

## Inputs

- This run: what happened (a message, lead, call, booking, payment and so on), or the clock reaching a reminder
- Every run: who is on the business's team, each person's alert choices, and the phones they signed in on

Do not load: campaign text, the contact's texting consent (these alerts go to the team, never to contacts), other
businesses.

To change this workflow, start with these files:

- [server/notifications/kinds.ts](../../server/notifications/kinds.ts): every kind of alert, its name, group and sound
- [server/notifications/from-event.ts](../../server/notifications/from-event.ts): the words for things contacts do
- [server/notifications/people-alerts.ts](../../server/notifications/people-alerts.ts): the words for things teammates do
- [server/notifications/reminders.ts](../../server/notifications/reminders.ts): appointments coming up, tasks due and
  the morning summary
- [server/notifications/deliver.ts](../../server/notifications/deliver.ts): who gets it, and sending it once
- [server/notifications/dealt-with.ts](../../server/notifications/dealt-with.ts): taking alerts away once someone has
  dealt with them
- [server/notifications/receipts.ts](../../server/notifications/receipts.ts): forgetting phones that dropped the app
- [server/notifications/settings.ts](../../server/notifications/settings.ts): each person's choices
- [server/routes/notifications.ts](../../server/routes/notifications.ts): the bell, the choices and the test alert
- [mobile/index.js](../../mobile/index.js): loads the alert code before any screen, so a closed app can still act on a
  button
- [mobile/modules/alert-buttons](../../mobile/modules/alert-buttons): Android only. Lets the app draw its own alerts, so
  the buttons show when it is closed
- [server/jobs/notify.ts](../../server/jobs/notify.ts) and
  [server/jobs/notify-sweeper.ts](../../server/jobs/notify-sweeper.ts): the queue and the once-a-minute run

## Steps

No AI takes part. The AI's waiting reply drafts raise an alert, but code writes the words.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Notice | A route, a webhook, an automation step or the clock raises an alert | None | None |
| 2. Queue | Saves it on its own queue, so a slow phone service never slows a reply or an automation | None | None |
| 3. Choose who | Everyone on the team, minus the person who did it, minus anyone who turned that kind off or asked for only their own work | None | Sets their choices |
| 4. Bell | Saves one bell row per person before sending. The same thing can never make two | None | Reads, marks read, clears |
| 5. Phones | Sends to every phone the person signed in on, unless it is their quiet hours | None | Taps it |
| 6. Check | About 15 minutes later asks whether each phone got it, and forgets phones that no longer have the app | None | None |

## Rules

Tested against the real routes and SQL (PGlite). Paths are under `server/`.

| # | Rule | Tested in |
|---|---|---|
| 1 | One thing makes one alert per person, even when a webhook or a job runs twice | `notifications/deliver.test.ts` |
| 2 | Nobody is alerted about what they did themselves | `notifications/people-alerts.test.ts`, `notifications/deliver.test.ts` |
| 3 | A person hears from every business they are on, and never from one they are not | `notifications/deliver.test.ts` |
| 4 | Turning a kind off, "only mine" and quiet hours are each person's own choice | `notifications/deliver.test.ts` |
| 5 | A blank or unknown caller never makes an empty contact or a "new lead" alert | `routes/phone-triggers.test.ts` |
| 6 | Importing old Instagram or Messenger chats never alerts | `routes/meta-inbox.test.ts` |
| 7 | An appointment reminder comes 30 minutes before, or as early as the person picks, and again if it moves | `notifications/reminders.test.ts` |
| 8 | A task due on a day comes at 9 AM on the person's own clock. One with a time comes at that time | `notifications/reminders.test.ts` |
| 9 | The morning summary comes once a day, and not at all on an empty day | `notifications/reminders.test.ts` |
| 10 | A phone that dropped the app is forgotten. One that signed in again is kept | `notifications/receipts.test.ts` |
| 11 | The test alert really goes to the phone and says in plain words what went wrong | `routes/notifications.test.ts` |
| 12 | Signing out stops alerts to that phone | `routes/push-tokens.test.ts` |
| 13 | Alerts about the same thing stack together and carry the buttons for their kind | `notifications/deliver.test.ts` |
| 14 | Reading or clearing an alert in one place takes it off the person's other phones without a sound | `routes/notifications.test.ts` |
| 15 | A reply typed on an alert is saved on the phone before it is sent. One that could not go says so and is never sent late | `../mobile/lib/outbox.test.ts` |
| 16 | "Confirm" on an old alert never brings back a booking that was cancelled since | `routes/calendars.test.ts` |
| 17 | An AI reply is never sent from the alert itself. The button opens the app to check it first | `../mobile/lib/alert-buttons.test.ts` |
| 18 | A time in an appointment alert is on the person's own clock, the same as the app shows. Someone with no phone signed up sees the business's | `notifications/deliver.test.ts`, `notifications/reminders.test.ts`, `routes/push-tokens.test.ts` |
| 19 | An automation's "Alert the team" step goes out as its own kind, so a person can turn it off without losing other alerts | `jobs/notify-team-step.test.ts`, `notifications/deliver.test.ts` |
| 20 | Being given a visit alerts that person. Booking, change, reminder and morning summary alerts follow the person doing the visit, or the contact's owner when nobody is picked | `notifications/people-alerts.test.ts`, `notifications/from-event.test.ts`, `notifications/reminders.test.ts` |
| 21 | Once a person's answer goes out, everyone's alerts about that customer's message and its AI reply go away. Turning the AI reply down takes only the AI reply's alert away, and finishing a task takes that task's | `notifications/dealt-with.test.ts` |
| 22 | An answer that may not have gone out keeps the alerts | `notifications/dealt-with.test.ts` |
| 23 | Opening something reads only your own alerts about it | `notifications/dealt-with.test.ts` |
| 24 | A closed app loads its alert code before its screens | `../mobile/lib/entry.test.ts` |
| 25 | An alert shows, with its buttons, whether the app is in front, behind another app or closed | `../mobile/lib/entry.test.ts` |
| 26 | "Remind me in an hour" is timed by the server, not the phone. It is off once the customer is answered, the task is done or the alert is marked read. Only looking at it leaves it on | `notifications/snooze.test.ts` |
| 27 | Each alert is taken by one worker before it is sent, so no phone buzzes twice. One that could not be handed over goes back to waiting, and one failing reminder does not hold up the rest | `notifications/deliver.test.ts`, `notifications/snooze.test.ts` |

## Outputs

- `notifications`: one row per person per alert, with when it was read or cleared
- `notification_settings`: each person's choices
- `push_receipts`: alerts waiting to hear whether the phone got them. Rows last a day at most

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The phone service is down | The bell row, still waiting to send. The queue tries again, then keeps it in `notify.dead` | Nothing. It is in the bell |
| The phone dropped the app | The phone is forgotten | Signs in on the app again |
| The app was built without a phone alert key | The reason, in the server log and in the test alert's answer | Adds the key for that kind of phone |
| A reminder failed | Nothing is marked done, so the next minute tries it again | Nothing |
