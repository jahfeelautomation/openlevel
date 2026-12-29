# Automation start: turn one event into at most one run per automation

One job: when something happens, start each live automation that listens for it, once. This contract ends when the
run is saved.

## Inputs

- This run: one event, which holds its location, trigger, contact and key. The key is built from the saved record
  that shows the event happened
- Every run: the location's live automations for that trigger, and each one's saved steps

Do not load: other locations, draft automations, or the conversation and its messages.

Live state stays in Postgres, not in files. The database has to refuse a second run when two servers handle the same
event at once, and a file can't do that.

To change this workflow, start with these files:

- Keys: [event-key.ts](../../server/lib/event-key.ts)
- Events and starting runs: [workflow-dispatcher.ts](../../server/jobs/workflow-dispatcher.ts)
- Queue and worker: [boss.ts](../../server/jobs/boss.ts)
- Saving a run once: [workflow-runs-repo.ts](../../server/repos/workflow-runs-repo.ts) and the `runs_by_event` index
  in [schema.sql](../../db/schema.sql)
- Staff actions that start automations, for rules 9 to 12: [contacts.ts](../../server/routes/contacts.ts),
  [calendars.ts](../../server/routes/calendars.ts) and `perform` in
  [operator-tools.ts](../../server/lib/operator-tools.ts)
- Tag added, for rules 13 to 16: `addTagReporting` in [contacts-repo.ts](../../server/repos/contacts-repo.ts), the
  `contact_tag_adds` table in [schema.sql](../../db/schema.sql), and the tag check in
  [workflows.ts](../../server/routes/workflows.ts)
- Deal moved to a stage, for rules 17 to 20: `moveReporting` in
  [opportunities-repo.ts](../../server/repos/opportunities-repo.ts), the `opportunity_stage_moves` table in
  [schema.sql](../../db/schema.sql), and the stage check in [workflows.ts](../../server/routes/workflows.ts)
- Deal status changed, for rules 21 to 24: `setStatusReporting` in
  [opportunities-repo.ts](../../server/repos/opportunities-repo.ts), the `opportunity_status_changes` table in
  [schema.sql](../../db/schema.sql), and the status check in [workflows.ts](../../server/routes/workflows.ts)
- Payment received, for rules 25 to 28: `savePayment` in [invoices-repo.ts](../../server/repos/invoices-repo.ts),
  [invoices.ts](../../server/routes/invoices.ts) and [webhooks-payments.ts](../../server/routes/webhooks-payments.ts).
  When an invoice may be paid is in [invoice-payments](../invoice-payments/CONTEXT.md)
- Task completed, for rules 29 to 32: `update` in [contact-tasks-repo.ts](../../server/repos/contact-tasks-repo.ts),
  the task route in [contacts.ts](../../server/routes/contacts.ts), and
  [TasksPage.tsx](../../src/features/tasks/TasksPage.tsx)
- AI tools connected through the OpenLevel MCP server: [server.mjs](../../mcp/server.mjs). They call the same routes
  as the web app, so they start automations the same way

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Set up | Saves the automation, its trigger and its steps. Refuses a "Tag added" automation with no tag, a "Deal moved to a stage" automation with no stage in this location, and a "Deal status changed" automation with no status | None | Builds it, names the tag or picks the stage or status, and turns it on or off |
| 2. Something happens | Saves the record, then builds the event and its key from it | None. If the AI agent books an appointment, code saves the booking and builds the event the same way as a public booking. The staff assistant only proposes a booking: nothing is saved and no event is sent until a person confirms it. The AI agent may add a tag to the contact it is talking to, and code saves the tag add and builds the event the same way as a person adding it. AI can't mark an invoice paid: a person records it, or code applies a processor payment. An AI tool connected through the OpenLevel MCP server works as the staff member who connected it, through the same routes as the web app. When it adds a contact, adds a tag, creates a deal, moves a deal, changes a deal's status or marks a task done, code saves it and builds the event the same way as a person doing it. Automation text and email steps are only logged on the timeline, never delivered | A visitor, customer or team member may have done it. Staff add contacts, book appointments, mark tasks done, connect any MCP tool, and confirm or skip what the assistant proposes |
| 3. Queue | Puts the event and its key in one job. In the local demo, handles it right away | None | None |
| 4. Start runs | Finds the live automations for the trigger and saves at most one run of each for this key. If one can't start, tries the others and then retries | None | None |
| 5. Review | Shows each automation's saved runs | None | Checks the runs |

## Keys

A key is `<trigger>:<record>:<record ID>`. The record is saved before the event is sent.

| What happened | Trigger | Record |
|---|---|---|
| Public booking, or a booking by the AI agent | `appointment_booked` | `appointment` |
| Booking made by staff on the calendar | `appointment_booked` | `appointment` |
| A visit marked completed or no-show, on the web calendar or in the phone app | `appointment_completed` or `appointment_no_show` | `appointment` |
| Booking the staff assistant proposed, once a person confirms it in the web app or through the hub | `appointment_booked` | `appointment` |
| Contact added by hand, when no contact here has that phone or email | `contact_created` | `contact` |
| Form sent | `contact_created` | `form_submission` |
| Funnel page sent | `contact_created` | `funnel_submission`, using the ID of its timeline entry because no other record is saved |
| Survey sent | `survey_submitted`, then `contact_created` | `survey_submission` |
| Deal created | `opportunity_created` | `opportunity` |
| Proposal signed | `proposal_signed` | `proposal` |
| Known contact opens a trigger link | `trigger_link_clicked` | `trigger_link_click` |
| Customer message | `inbound_message` | `message` |
| Tag newly added to a contact: on the contact page, by the AI agent, by the staff assistant once a person confirms, or by a form, funnel page or survey | `tag_added` | `tag_add`, the saved tag add |
| Deal moved into a different stage: on the board, or by the staff assistant once a person confirms in the web app or through the hub | `deal_stage_changed` | `stage_move`, the saved stage move |
| Deal changed to a different status: Won or Lost on the board, or by the staff assistant once a person confirms in the web app or through the hub | `deal_status_changed` | `status_change`, the saved status change |
| Invoice marked paid: a person records the payment, or code applies a Stripe or Square payment | `payment_received` | `invoice`. A paid invoice never opens again, so it is paid once |
| Task marked done: in the contact panel, on the Tasks page, or by an AI tool connected through the MCP server | `task_completed` | `task_completion`, the task and the time it was first marked done |

## Rules

Code enforces these. Each proof names a test or a check. Rule 1 has one test for each source. Rules 1 to 8
have not been tested in the app. Rules 9 to 11, 13 to 15, 17 to 19, 21 to 23, 25 to 26, 29 to 30 and 32 were also checked in the web app with sample data ("App"). The
screen's run list does not show event keys, so the keys are proven by the tests only. A test that builds the whole
app checks that each of these routes is given the automation starter. None has been tested live.

| # | Rule | Proof |
|---|---|---|
| 1 | Each event carries a key built from its saved record | Public booking: `POST book keys its event by the saved appointment`. AI agent booking: `book_appointment books the conversation contact, writes the timeline, and dispatches`. Form: `each form submission is its own event, even from the same contact`. Funnel page: `each funnel submission is keyed by its own timeline entry`. Survey: `one survey submission gives each of its two triggers a different key`. Deal: `POST / dispatches an opportunity_created event carrying the contact`. Proposal: `POST sign keys its event by the proposal`. Trigger link: `each click by a known contact is its own event`. Customer message: `a customer message event is keyed by its saved message` |
| 2 | Code that sends an event without a key does not pass the typecheck | `npm run typecheck`, because `eventKey` is required on `WorkflowEvent` |
| 3 | The same event queued twice starts each automation once | `the same event queued twice starts the automation once` and `two sign requests at the same time start the automation once` |
| 4 | An event copied to the dead-letter queue and queued again starts nothing that already started | `queueing a dead-letter copy again starts only the automations that never got a run` |
| 5 | One record that sends two triggers gets a different key for each | `one survey submission gives each of its two triggers a different key` |
| 6 | A job queued before events had keys uses its job ID | `the queue worker runs a redelivered job once, and a new job again` |
| 7 | A new record is a new event, even for the same contact | `each form submission is its own event, even from the same contact`, `each funnel submission is keyed by its own timeline entry`, `each click by a known contact is its own event` and `the same event queued twice starts the automation once` |
| 8 | If one automation can't start, the others still do. The retry starts only the ones with no run | `a redelivered event starts only the automations that never got a run` |
| 9 | A contact added by hand starts the new-contact automations once, keyed by the contact. If the phone or email matches a contact already here, nothing starts | `trigger-gaps.test.ts`, "rule 9". App |
| 10 | A booking made by staff on the calendar starts the booking automations once, keyed by the appointment. A refused booking starts nothing, and moving, cancelling or changing a booking's status never starts the booking automations again (a visit's result has its own, rules 33 to 35) | `trigger-gaps.test.ts`, "rule 10". App |
| 11 | A booking the staff assistant proposed starts the booking automations only once a person confirms it, once, keyed by the appointment. Confirming it again is refused and starts nothing. Other confirmed changes start no booking automation | `trigger-gaps.test.ts`, "rule 11". App, with a stand-in proposal because the local demo's assistant does not propose |
| 12 | A staff booking for a contact in another location is refused with "That contact isn't in this location. Nothing was booked." It saves no appointment and starts nothing | `trigger-gaps.test.ts`, "rule 10", `a booking for another location's contact is refused and starts nothing`. Tests only: the calendar screen lists only this location's contacts |

Broken on purpose, one change at a time, for rules 9 to 12: the route tests caught 13 of 13 breaks, and the app
proof caught 4 of 4 (each route left without the automation starter, and all three at once).

| # | Rule | Proof |
|---|---|---|
| 13 | A "Tag added" automation names one tag. Making one with no tag, or clearing its tag, is refused with "Pick the tag that starts this automation." The tag is saved trimmed | `tag-trigger.test.ts`, "rule 13". App |
| 14 | Adding a tag the contact doesn't have starts the live automations for that exact tag once, keyed by the saved tag add. A tag the contact already has, two adds at once, another tag, a draft automation, another location or a redelivered event start nothing new. Removing the tag and adding it again starts it again | `tag-trigger.test.ts`, "rule 14". App |
| 15 | Every way a tag is added sends the same event: the contact page, the AI agent, the staff assistant once a person confirms in the web app or through the hub, and forms, funnel pages and surveys | `tag-trigger.test.ts`, "rule 15", and one test through the whole app. App for the contact page and the assistant |
| 16 | Renaming a tag, or an automation step adding a tag, starts nothing | `tag-trigger.test.ts`, "rule 16" |

Broken on purpose, one change at a time, for rules 13 to 16: the route tests caught 14 of 14 breaks, and the app
proof caught 3 of 3 (the dialog sending no tag, and the contact page and the assistant confirm each left without the
starter).

| # | Rule | Proof |
|---|---|---|
| 17 | A "Deal moved to a stage" automation names one stage in this location. Making one with no stage, a stage that doesn't exist or another location's stage, or switching to one of those later, is refused with "Pick the stage that starts this automation." | `deal-stage-trigger.test.ts`, "rule 17". App |
| 18 | Moving a deal into a different stage starts the live automations for that stage once, keyed by the saved stage move, for the deal's contact. A move to the stage the deal is already in, two moves at once, another stage, a draft automation, another location or a redelivered event start nothing new. Moving it away and back starts it again. A new deal created in the stage starts nothing | `deal-stage-trigger.test.ts`, "rule 18". App |
| 19 | A stage move the staff assistant proposed starts the automations only once a person confirms it, in the web app or through the hub. Confirming it again starts nothing new | `deal-stage-trigger.test.ts`, "rule 19", and one test through the whole app. App for the web app |
| 20 | A deal can only move to a stage of its own pipeline. A move to another pipeline's or location's stage is refused and starts nothing. Marking a deal won or lost, or renaming it, starts nothing | `deal-stage-trigger.test.ts`, "rule 20" |

Broken on purpose, one change at a time, for rules 17 to 20: the route tests caught 12 of 12 breaks, and the app proof caught 3 of 3 (the dialog sending no stage, and the board and the assistant confirm each left without the starter).

| # | Rule | Proof |
|---|---|---|
| 21 | A "Deal status changed" automation names one status: won, lost, abandoned, or open (shown as "Reopened"). Making one with no status or any other status, or switching to one of those later, is refused with "Pick the deal status that starts this automation." | `deal-status-trigger.test.ts`, "rule 21". App |
| 22 | Changing a deal to a different status starts the live automations for that status once, keyed by the saved status change, for the deal's contact. The status it already has, two changes at once, another status, a draft automation, another location or a redelivered event start nothing new. Reopening the deal and changing it again starts it again | `deal-status-trigger.test.ts`, "rule 22". App |
| 23 | A status change the staff assistant proposed starts the automations only once a person confirms it, in the web app or through the hub. Confirming it again starts nothing new | `deal-status-trigger.test.ts`, "rule 23", and one test through the whole app. App for the web app |
| 24 | Only the four statuses are saved: any other status, on the board or in a confirm, is refused and changes nothing. A new deal, a stage move or a detail edit starts nothing | `deal-status-trigger.test.ts`, "rule 24" |

Broken on purpose, one change at a time, for rules 21 to 24: the route tests caught 10 of 10 breaks, and the app proof caught 3 of 3 (the dialog sending no status, and the board and the assistant confirm each left without the starter). The first run missed one: nothing checked that the save itself refuses a status deals don't have, because the routes refuse it first. A test for that was added, and it catches the break.

| # | Rule | Proof |
|---|---|---|
| 25 | A "Payment received" automation needs no setting. It can be made, or switched to, with nothing more | `payment-trigger.test.ts`, "rule 25". App |
| 26 | A payment a person records starts the live "Payment received" automations once, keyed by the invoice, for the invoice's contact (or no contact). Recording it again is refused and starts nothing new, and two at once start it once. A draft automation or another location starts nothing | `payment-trigger.test.ts`, "rule 26", and one test through the whole app. App |
| 27 | A Stripe or Square payment that code applies starts them the same way, once. The same payment delivered again starts nothing new. A payment saved for a person to check starts nothing, and neither does one for an invoice already paid. If the automations can't be started, the processor's retry starts them, once | `payment-trigger.test.ts`, "rule 27", and one test through the whole app |
| 28 | Nothing else on an invoice starts them: making, editing, sending or voiding it. AI has no way to record a payment: no assistant tool saves one | `payment-trigger.test.ts`, "rule 28" |

Broken on purpose, one change at a time, for rules 25 to 28: the route tests caught 12 of 12 breaks (no start for a recorded payment or a processor payment, no restart on a processor retry, one key for every payment, a new key each delivery, the app not handing the starter to the invoice screen or the processor route, the trigger missing from the list, a paid invoice paid again, and a payment saved for review, a sent invoice or a voided invoice starting them), and the app proof caught 2 of 2 (the dialog not offering the trigger, and a recorded payment starting nothing).

| # | Rule | Proof |
|---|---|---|
| 29 | A "Task completed" automation needs no setting. It can be made, or switched to, with nothing more | `task-completed-trigger.test.ts`, "rule 29". App |
| 30 | Marking an open task done starts the live "Task completed" automations once, keyed by the task and the time it was first marked done, for the task's contact. Marking it done again keeps that time and starts nothing new, and two clicks at once start it once. Reopening it and marking it done again starts it again. A draft automation, another location, or a task reached through another contact starts nothing | `task-completed-trigger.test.ts`, "rule 30", and one test through the whole app. App |
| 31 | Nothing else on a task starts them: making, editing, reopening or deleting it. The staff assistant can only make tasks, not mark them done. An AI tool connected through the MCP server marks a task done through the same route as the web app, so it starts them the same way | `task-completed-trigger.test.ts`, "rule 31". The MCP route: `writes go to the right routes with the right bodies` in `mcp/server.test.mjs` |
| 32 | If the automations can't be started, the task stays done and the screen is told it failed. The Tasks page and the contact panel say "Could not update the task." and leave the row as it was, so marking it done again starts them, once | `task-completed-trigger.test.ts`, "rule 32". App, on the Tasks page |

Broken on purpose, one change at a time, for rules 29 to 32: the route tests caught 11 of 11 breaks (marking a task done starting nothing, any edit to a done task starting them, every task update starting them, a reopen starting them, marking it done again restamping the time, a key without the time, a new key each request, one key for every task, a failed start hidden from the screen, the trigger missing from the list, and the app not handing the task route the starter), and the app proof caught 3 of 3 (the dialog not offering the trigger, Mark complete starting nothing, and the Tasks page hiding a failure).

| # | Rule | Proof |
|---|---|---|
| 33 | Marking a visit completed starts the live "Visit completed" automations once, and marking it a no-show starts the live "Customer did not show up" ones once, each for the visit's contact. Neither starts the other's | `visit-result-trigger.test.ts` |
| 34 | Marking it the same again, or undoing it and marking it again, starts nothing new. Neither does confirming, cancelling or moving a visit, or a change that is refused | `visit-result-trigger.test.ts` |
| 35 | If the automations can't be started, the visit keeps its result and the screen is told it failed. Marking it again starts them, once | `visit-result-trigger.test.ts` |

## Outputs

- One `workflow_runs` row per automation and event, with the key in `event_key`

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The same event arrives again | Nothing new. The existing run is kept as it is | Nothing |
| An automation can't start | The job is retried. After the last retry, it's copied to the dead-letter queue | Fixes the cause, then queues the copied job again. There is no screen for this yet |
| The record is saved but the event can't be queued | The record only. No automation starts | Can't recover the event. See Known limits |

## Check

- Automated: `npm run typecheck`, `npm test` and `npm run build`
- In the app: no screen changes. Send a sample form to a live automation, and its run list should show one new run.
  Then add a contact by hand, book an appointment on the calendar and confirm a booking in the assistant: each live
  automation for that trigger should show one new run, and adding the same contact again should show none
- A person checks: whether the automation should start for that event at all

## Known limits

- An automation limited to a saved list starts only for a contact in the list when its event is handled. An event
  skipped for that saves no run, so it uses nothing up (workflows/contact-lists).
- This prevents duplicate runs, not lost events. If the event can't be queued after its record is saved, nothing
  tries again. Trying a booking again gets "slot taken".
- Sending a form, funnel page or survey again saves a new record, so it is a new event. Sending a trigger link again
  does too, and email scanners that open links can count as clicks.
- New-contact automations also start when an existing contact sends a form, funnel page or survey.
- A contact added by hand whose phone or email matches an archived contact gets the archived contact back, and starts
  nothing.
- A contact created by a customer's first message sends no new-contact event. The message sends `inbound_message`.
- A booking made by staff with no contact still starts the booking automations. Their steps have no one to send to or
  tag, so each one is skipped.
- If a staff booking or a contact added by hand is saved but its event can't be queued, the screen reports a failure
  even though the record is saved. Adding the same contact again matches it and starts nothing. Booking the same time again
  is refused as taken.
- A proposal starts each automation at most once. The app shows Send only for drafts, but the API can send a signed
  proposal again. Signing it again does not start an automation that already has a run for it.
- If an event is handled again later, an automation that has since been turned on can start from it. Automations that
  already have a run for that event do not start again.
- Dead-letter jobs saved before events had keys still have none. Queueing one again can start a second run.
- Old servers ignore the key and use the job ID. Do not run old and new servers together.
- The local demo does not send an event for customer messages. It also has no queue, so it can't test retries or
  dead-letter jobs.
- The deal and AI agent booking tests use a fake database, and check the event but not the saved run. The customer
  message test covers only how its event is built. No test covers the code in `index.ts` that queues it.
- The other tests use in-memory Postgres, and the queue tests use a stand-in for the queue. Real Postgres, the real queue and two servers
  handling an event at the same moment have not been tested.
- A tag added by an automation step starts no "Tag added" automation, so automations can't set each other off in a
  loop. Renaming a tag starts nothing either.
- A tag matches exactly, including capital letters: an automation for `seller` does not start for `Seller`.
- The screen names the tag only when the automation is made. The builder can't change an automation's trigger.
- Contacts don't get tags any other way today. A new way to add tags has to use `addTagReporting` and send the event.
- A deal with no contact still starts the stage automations. Their steps have no one to send to or tag, so each one is
  skipped.
- If a stage is deleted, its automations stay but can never start. The screen names the trigger "Deal moved to a
  stage: a stage that was removed". A stage with deals in it can't be deleted.
- The screen names the stage only when the automation is made. The builder can't change an automation's trigger.
- The board offers only Won and Lost. Abandoned and Reopened are reached through the staff assistant or the API.
- If a payment a person records is saved but its event can't be queued, the screen reports a failure even though the
  invoice is paid, and recording it again is refused as already paid. A processor payment recovers, because the
  processor delivers it again.
- An invoice with no contact still starts the payment automations. Their steps have no one to send to or tag, so each
  one is skipped.
- Stripe and Square payments are proven with signed stand-in deliveries in route tests only. The app proof records
  payments by hand.
- Deals don't move any other way today. A new way to move deals, such as an automation step, has to use
  `moveReporting`, and an automation step must start nothing, so automations can't set each other off in a loop.
  The same goes for status: a new way to change it has to use `setStatusReporting`.
- Every task marked done starts the "Task completed" automations. One can't be limited to some tasks.
- Tasks aren't marked done any other way today. A new way has to send the same event.
- Automation text and email steps are only logged on the timeline unless an owner turns automation sending on for the
  location (workflows/automation-send), whatever starts them.
- A person can also put one contact into an automation by hand. That start has no event and no key, and is in
  [automation-run](../automation-run/CONTEXT.md), rules 15 to 17.
- What happens after a run is saved, including waits, step retries and pausing, is in
  [automation-steps](../automation-steps/CONTEXT.md). Dry runs, which change nothing, have [their own](../automation-dry-run/CONTEXT.md).
