# Automation steps: do each step of a run once

One job: take a saved automation run and do its steps in order, each one once, until the run waits, ends or fails.
This contract starts where [automation-start](../automation-start/CONTEXT.md) ends, when the run is saved.

## Inputs

- This run: one saved run, which holds its location, contact, a copy of the automation's steps, and how far it got
- Every run: the run's contact and the location's custom values, read again after each wait
- A "Move a deal" step: its stage and the contact's open deals in that stage's pipeline, read just before the step

Do not load: other locations, other contacts, other contacts' deals, or the conversation and its messages.

Live state stays in Postgres, not in files. A step's result and its change are saved in one statement, and a file
can't do that.

To change this workflow, start with these files:

- Step vocabulary and labels: [automation-vocab.ts](../../server/lib/automation-vocab.ts), and the step check in
  [workflows.ts](../../server/routes/workflows.ts)
- Planning a step: `planAction` in [workflow-runner.ts](../../server/jobs/workflow-runner.ts)
- Saving a step with its change: `advance` and `StepEffect` in
  [workflow-runs-repo.ts](../../server/repos/workflow-runs-repo.ts)
- Builder: [AddStepDialog.tsx](../../src/features/automations/AddStepDialog.tsx) and
  [automation-meta.ts](../../src/features/automations/automation-meta.ts)
- Merge fields: [merge-fields.ts](../../server/lib/merge-fields.ts), mirrored for the template editor's preview in
  [templates-meta.ts](../../src/features/templates/templates-meta.ts). Campaigns use the same renderer

## Steps

This workflow has no AI.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Build | Saves the steps in order. Refuses a step type it doesn't know. The builder keeps Add step off until the step's fields are filled in | None | Picks the steps, fills them in, saves them and turns the automation on |
| 2. Plan a step | Works out the step's result and its change from the step, the contact and the custom values, without making the change. A step with nothing to work on is skipped, not failed | None | None |
| 3. Save it | Saves the result, makes the change and moves to the next step in one statement, only while this worker holds the run and the automation may still run | None | None |
| 4. Wait, retry or end | Saves a wait and lets go of the run until it is due. Retries a failed step later. Ends the run when the steps are done | None | Pauses or turns off the automation if they want it to stop |
| 5. Review | Shows each run and what each step did | None | Checks the runs and the records the steps changed |

What each step does today:

| Step | Change |
|---|---|
| Send SMS, Send email | Logged on the contact's timeline with merge fields filled in. Never delivered |
| Add tag | Adds the tag to the contact. Starts no "Tag added" automation |
| Remove tag | Takes the tag off the contact if it has it, matched exactly. Starts no automation |
| Create a task | Adds one open task for the run's contact, with merge fields filled in the title and an optional due date |
| Move a deal | Moves the contact's one open deal in the chosen stage's pipeline to that stage, and keeps the move in the deal's history. Starts no automation |
| Wait | Holds the run for the time set |

## Rules

Code enforces these. Each proof is a test name in [workflow-durability.test.ts](../../server/jobs/workflow-durability.test.ts),
[workflow-runner.test.ts](../../server/jobs/workflow-runner.test.ts),
[create-task-step.test.ts](../../server/jobs/create-task-step.test.ts),
[remove-tag-step.test.ts](../../server/jobs/remove-tag-step.test.ts),
[move-deal-step.test.ts](../../server/jobs/move-deal-step.test.ts),
[workflows.test.ts](../../server/routes/workflows.test.ts) or
[merge-fields.test.ts](../../server/lib/merge-fields.test.ts), unless it says otherwise.

| # | Rule | Proof |
|---|---|---|
| 1 | A step's result and its change are saved together, so a crash right after a step is saved doesn't do that step again | `a crash right after an action is saved does not repeat that action`, `a crash right after the step is saved does not make a second task` |
| 2 | A worker that lost the run can't do a step or let go of the run | `a worker that lost its claim can neither act on the run nor release it`, `a worker that lost its claim cannot make the task` |
| 3 | A failed step is tried again later without doing the earlier steps again, and a step that keeps failing ends the run as failed | `a failing step is retried later without repeating earlier steps`, `a step that always fails ends the run as failed, with the step recorded`, `a run that keeps crashing its worker is stopped instead of looping forever` |
| 4 | Pausing an automation stops its runs before the next step | `pausing between two steps stops before the second one`, `a paused automation holds its waiting run until it is turned back on` |
| 5 | A step with no contact is skipped, not failed, and the run goes on | `a contactless step is skipped, not failed, and the run still completes`, `is skipped when the run has no contact` |
| 6 | A "Create a task" step adds one open task for the run's contact. Merge fields in the title are filled in. A due date of 1 to 365 whole days is counted from when the step runs; any other due date is left off | `makes one open task for the run contact, with merge fields and a due date`, `with no due date set, the task has no due date`, `a due date that is not a whole number of days from 1 to 365 is left off`. App |
| 7 | A "Create a task" step with no title is skipped and makes nothing. The builder keeps Add step off with no title, or with a due date that isn't a whole number of days from 1 to 365 | `is skipped, making nothing, when no title is set`. App for the builder |
| 8 | A "Create a task" step never makes a task for a contact in another location | `never makes a task for a contact in another location`, `the database refuses to add the task for a contact in another location` |
| 9 | The task a step makes is open, so it starts no "Task completed" automation | `the task it makes is open, so it starts no "Task completed" automation` |
| 10 | When a contact has no first or last name saved, `{{first_name}}` is the first word of its full name and `{{last_name}}` the rest. A saved first or last name wins. The template editor's preview fills them the same way | `with only a full name saved, first_name is its first word and last_name the rest`, `a saved first or last name wins over the full name`, `for a contact saved with only a full name, first and last name come from it`, `the editor preview renders names the same way as the server`. App |
| 11 | A "Remove tag" step takes that exact tag off the run's contact and leaves its other tags. A contact without the tag is left as it was and the step says so | `takes the tag off the run contact and leaves its other tags`, `a tag the contact does not have changes nothing, and the run says so`, `the tag must match exactly, the same way it was added`, `an added tag can be removed later in the same run`, `a tag added by an earlier step with no wait between is removed, and the run says so`, `removing the same tag twice says the second time there was nothing to remove`. App |
| 12 | A "Remove tag" step with no tag is skipped and changes nothing. The builder keeps Add step off with no tag | `is skipped, changing nothing, when no tag is set`. App for the builder |
| 13 | A "Remove tag" step never changes a contact in another location, and a worker that lost the run can't do it | `the database refuses to change a contact in another location`, `a worker that lost its claim cannot remove the tag` |
| 14 | Removing a tag starts no automation | `removing a tag starts no automation` |
| 15 | A "Move a deal" step moves the run contact's one open deal in the chosen stage's pipeline to that stage, and the deal's history shows it was moved by an automation. A deal already in that stage is left as it is and the step says so | `moves the run contact's open deal into the stage and leaves other contacts' deals`, `the move is kept in the deal history as made by an automation`, `a deal already in the stage is left as it is, and the run says so`. App |
| 16 | With no open deal in that pipeline, or more than one, nothing moves and the step says why. Won, lost and abandoned deals are never moved | `with no open deal in that pipeline, the step is skipped and moves nothing`, `a deal that is won, lost or abandoned is not moved`, `with more than one open deal in that pipeline, none is moved and the run says how many` |
| 17 | A "Move a deal" step with no stage, or a stage that was removed or is in another location, is skipped. Saving the steps refuses a "Move a deal" step whose stage isn't in this location, and the builder keeps Add step off until a stage is picked. If the stage is removed after the step was saved, the step card says so, and saving shows why and keeps the unsaved steps on screen until the step is taken out | `is skipped, moving nothing, when no stage is set`, `is skipped when the stage was removed or belongs to another location`, `PUT /:id/actions accepts a Move a deal step for a stage in this location (200)`, `PUT /:id/actions refuses a Move a deal step with no stage, or a stage not in this location (400)`. App for the builder |
| 18 | A "Move a deal" step never moves a deal in another location, a deal that is no longer open, or into a stage outside the deal's pipeline, and a worker that lost the run can't do it | `the database refuses a deal in another location, or a stage outside the deal pipeline`, `a deal closed after the step was planned is not moved`, `a worker that lost its claim cannot move the deal` |
| 19 | Moving a deal from an automation starts no "Deal moved to a stage" automation | `moving a deal starts no "Deal moved to a stage" automation` |

## Outputs

- The run and each step's result, in `workflow_runs`
- Each step's change: a timeline entry, a tag added to or removed from the contact, a row in `contact_tasks`, or a
  deal's new stage with a row in `opportunity_stage_moves`

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| A step fails | The run waits to try it again later | Nothing. If it fails every time, the run ends as failed with the step shown |
| The worker dies mid-run | The run, up to the last saved step | Nothing. Another worker takes it over once the claim runs out |
| A step has no contact, a task step has no title, or a tag step has no tag | The step, as skipped | Fix the automation if the step should have run |
| A "Move a deal" step finds no open deal, more than one, or a removed stage | The step, as skipped, saying which | Move the deal by hand, or fix the automation's stage |

## Check

- Automated: `npx vitest run server/jobs`
- In the app: with sample data, add a "Create a task" step with a title such as `Call {{first_name}} back` and a due
  date of 2 days, save it, turn the automation on and add a contact with a first and last name. The contact panel
  shows one open task with the contact's first name, due in 2 days, and Recent runs shows the run
- In the app: add two "Add tag" steps and then a "Remove tag" step for the first tag, turn the automation on and add
  a contact. The contact keeps the second tag, not the first, and its run says the tag was removed
- In the app: give a contact one open deal, add a "Move a deal" step for another stage in that deal's pipeline,
  turn the automation on and start it for the contact. The deal board shows the deal in the new stage's column and
  not the old one, and its run says the deal was moved. Then remove a stage a saved step points at: the step card
  says the stage was removed, and saving shows "Pick a stage for each Move a deal step." until the step is taken out
- A person checks: that the step names and the step card text say what will happen

## Known limits

- Text and email steps are only logged on the timeline, never delivered.
- A task step's task has no body, no assignee and no time of day beyond the run time plus the days set.
- The builder can't edit a step. Remove it and add it again.
- The dry run on the `feat/automation-preview` branch doesn't know the "Create a task", "Remove tag" or "Move a deal" steps yet. When the
  two are merged, its preview has to learn them.
- A "Move a deal" step picks the deal by the run's contact and the stage's pipeline, not by the deal that started
  the run. A contact with two open deals in that pipeline gets neither moved.
- The step reads the deal just before it saves the move. If a person moves or closes the deal in between, the
  step's text can describe the deal as it was a moment earlier; the saved move is still checked against the deal as
  it is, so a closed deal is not moved.
- A "Remove tag" step matches the tag exactly, so "Lead" doesn't remove "lead". There is no "Tag removed" trigger.
- Nothing saves a separate first or last name yet, so they come from the full name, split at the first space. A
  two-word first name such as "Mary Ann Smith" gives "Mary" and "Ann Smith".
- Tests use in-memory Postgres. Real Postgres and two servers running the same run at the same moment have not been
  tested.
