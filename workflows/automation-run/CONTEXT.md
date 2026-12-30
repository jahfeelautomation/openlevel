# Automation run: carry a started run through its steps, and stop it when it can't finish

One job: take a run that has already started and do each of its steps once, in order, through waits, pauses and
errors, until it is marked complete or failed. Starting the run is a separate workflow.

## Inputs

- This run: the saved run, the copy of the steps it started with, the step it is on, and its attempt count
- Every run: whether the automation is live, whether it stops on a reply, the contact, and the location's custom values
- For stop on reply: only whether this contact messaged or called in after the run started, never what they said

Do not load: other runs, other locations, or the automation's current steps (a run keeps the steps it started with).

Current state is in Postgres, not in files here. Each step and what it changes are saved in one statement, so a crash
can't save one without the other.

To change this workflow, start with these files:

- Running steps, retries and limits: [workflow-runner.ts](../../server/jobs/workflow-runner.ts)
- Saving and claiming runs: [workflow-runs-repo.ts](../../server/repos/workflow-runs-repo.ts)
- Picking up due runs: [workflow-sweeper.ts](../../server/jobs/workflow-sweeper.ts)
- Adding, listing and stopping people: [workflows.ts](../../server/routes/workflows.ts), and `/:id/automations` in
  [contacts.ts](../../server/routes/contacts.ts)
- The phone app: [automation-people.tsx](../../mobile/components/automation-people.tsx) and
  [automations.ts](../../mobile/lib/automations.ts), whose wording is tested against the website's
- What a person sees: [RunsRail.tsx](../../src/features/automations/RunsRail.tsx)
- What each step card says: [automation-meta.ts](../../src/features/automations/automation-meta.ts)

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Claim | Takes one due run at a time, so two workers never run it together | None | None |
| 2. Do a step | Saves the step and its change together, then moves on | None | None |
| 3. Wait | Saves when to continue. Any server picks it up when it's due | None | Can pause the automation, which holds the run |
| 4. Retry | After an error, tries the same step again later, up to 5 attempts in all | None | None |
| 5. Finish | Marks the run complete, with the same 5-attempt limit | None | None |
| Any time: add someone | Shows what each step would do, then starts a run at step 1 | None | Reads the preview, then adds the contact |
| Any time: stop | Ends the run when the contact replies, if the automation says so | None | Can take a contact out |
| 6. Review | Shows each run and what each step did | None | Checks failed runs and decides what to do |

## Rules

Each proof is a test name in [workflow-durability.test.ts](../../server/jobs/workflow-durability.test.ts), unless it
says [workflow-runner.test.ts](../../server/jobs/workflow-runner.test.ts). Rules 12 to 14 are proven in
[workflow-stop-on-reply.test.ts](../../server/jobs/workflow-stop-on-reply.test.ts), and rules 15 to 18 in
[workflow-people.test.ts](../../server/routes/workflow-people.test.ts).

| # | Rule | Proof |
|---|---|---|
| 1 | A step that was saved is never done again | "a crash right after an action is saved does not repeat that action", "a failing step is retried later without repeating earlier steps" |
| 2 | A step that keeps failing ends the run as failed after 5 attempts, and the run records which step | "a step that always fails ends the run as failed, with the step recorded" |
| 3 | A run whose worker keeps dying is stopped, not tried forever | "a run that keeps crashing its worker is stopped instead of looping forever" |
| 4 | When every step ran but the run can't be marked complete, it gets the same 5 attempts, then ends as failed with a "finish" step saying so. Its steps are not done again | "a run whose steps all ran but that cannot be marked complete stops after the attempt limit", "a run whose worker keeps dying while marking it complete is stopped instead of looping forever" |
| 5 | A run that is marked complete on a later attempt is completed, not failed | "a run that is marked complete on a later attempt is completed, not failed" |
| 6 | A wait continues from the database alone, and never early | "a wait is resumed from the database alone, and not before it is due", "a wait longer than a JavaScript timer can hold does not finish early" (runner test) |
| 7 | Two sweeps at once still do each remaining step once | "overlapping sweeps run the remaining steps once" |
| 8 | A worker that lost its claim can't act on the run or let it go | "a worker that lost its claim can neither act on the run nor release it" |
| 9 | Pausing the automation holds its runs before the next step or wait | "a paused automation holds its waiting run until it is turned back on", "pausing between two steps stops before the second one", "pausing right before a wait does not start the wait" |
| 10 | Editing or deleting the automation doesn't change a run in progress, and a deleted one never runs its remaining steps | "editing the steps during a wait does not change a run already in progress", "a workflow deleted during the wait never runs its remaining steps" (runner test) |
| 11 | A wait step's card shows the same length the run waits: days, hours, minutes and seconds added up, or "No wait time set" when there is nothing to wait | App only |
| 12 | With "Stop when they reply" on (`trigger_config.stopOnReply`), a message or call from the contact, later than the run's start, ends the run as `stopped` before its next step. A call we made is not a reply | "a reply while it waits ends it at the next look, long before the wait is over, and nothing more is sent", "an incoming call counts as a reply; a call we made does not", "a reply in the middle of a pass ends it before the next step of any kind" |
| 13 | The switch is read live, so it also covers people already in the automation. This is the one exception to rule 10 | "turning the switch on also covers people already in it" |
| 14 | A reply at the last instant blocks a text that isn't saved yet. One already handed to the provider still goes, and is written down before the run ends | "a reply at the last instant, just before the send is saved, still blocks the text and ends the run", "a text that may already have gone out is still written down before the run ends" |
| 15 | A person on the team can add a contact by hand. The run starts at step 1 and records who added them. The automation must be on and the contact must be in this location and not archived | "a person added by hand starts at the first step, and shows who added them", "it must be on, and the person must be a contact here who is not archived" |
| 16 | Adding by hand never puts someone in twice. Once they are out they can be added again | "nobody is in it twice: not when added again, and not from two quick taps", "once they are out, they can be added again" |
| 17 | The AI login can't add anyone, and there is no assistant or MCP tool for it | "the AI login cannot put a person into an automation" |
| 18 | Anyone on the team can take a contact out. It ends for good and says who did it | "taking someone out ends it for good, says who did it, and only works once" |
| 19 | With an exit tag set (`trigger_config.stopOnTag`), a contact who carries that tag (any letter case) ends the run as `stopped` ("Stopped: they left this series") before its next step, and a waiting run is ended by the sweep. With no exit tag a tag changes nothing | "an exit tag ends the run before its next email, and says why", "without an exit tag set, a tag changes nothing" (`server/jobs/email-series-limits.test.ts`) |

## Outputs

- One row per run in `workflow_runs`, with its status (`waiting`, `running`, `completed`, `failed` or
  `stopped`) and its steps.
- The changes the steps made: tags on the contact and activity entries.

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| A step errors | The run waits and tries that step again, up to 5 attempts | Nothing, unless it ends as failed |
| A step fails 5 times | The run is failed, with that step and the reason | Fixes the cause, then starts the automation again for the contact if needed |
| Every step ran, but the run couldn't be marked complete 5 times | The run is failed, with every step done and a last "finish" step saying it couldn't be marked complete | Nothing to redo. The steps' changes are saved |
| The server stops in the middle | Another sweep picks the run up after its claim runs out, at the step it was on | Nothing |

## Check

- Automated: `npx vitest run server/jobs/workflow-durability.test.ts server/jobs/workflow-runner.test.ts
  server/jobs/workflow-stop-on-reply.test.ts server/routes/workflow-people.test.ts mobile/lib/automations.test.ts`
- A person checks: failed runs in the automation's Recent runs panel.

## Known limits

- Tested on an in-memory Postgres (PGlite), one query at a time. Two servers on real Postgres at the same moment are not
  tested.
- A run that couldn't be marked complete shows as failed, even though its steps ran. Its last step says why.
- Steps are limited to the ones the runner knows ([automation-steps](../automation-steps/CONTEXT.md)). Real sending
  happens only when the location's automation sending switch is on (workflows/automation-send).
- A wait is saved in minutes, hours or days. Seconds come only from steps saved through the API.
- Email replies don't stop a run: OpenLevel can't see a business's inbox yet.
- A reply is only noticed when it is linked to the same contact.
