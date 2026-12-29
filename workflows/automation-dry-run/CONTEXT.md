# Automation dry run: show what an automation would do, and change nothing

One job: for one saved automation and one contact, list what each step would do. Real runs, including the real test run
a person can choose afterward, are outside this contract.

## Inputs

- This run: one automation's saved steps, live or draft, and one contact
- Every run: the location's custom values, and the planning code that real runs also use

Do not load: other locations, other automations, past runs, or the conversation and its messages.

To change this workflow, read only the named parts of these files:

- Planning each step: `planAction` and `previewWorkflow` in [workflow-runner.ts](../../server/jobs/workflow-runner.ts)
- The route: `POST /:id/preview` in [workflows.ts](../../server/routes/workflows.ts)
- The screen: all of [TestRunDialog.tsx](../../src/features/automations/TestRunDialog.tsx), and only `runForReal` and
  the `TestRunDialog` lines in [AutomationsPage.tsx](../../src/features/automations/AutomationsPage.tsx)

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Pick a contact | Lists the location's contacts. **Dry run** is off while step changes are unsaved | None | Saves the steps and picks a contact |
| 2. Dry run | Reads the automation, contact and custom values, then plans every step without saving anything | None | None |
| 3. Review | Shows what each step would do, with the full text of each message | None | Checks it, then closes it, goes back or chooses a real run |
| 4. Real run (optional, outside this contract) | Starts a separate, real run of the saved steps | None | Chooses **Run for real** |

## Rules

Code enforces these. The named tests use the real route and runner on in-memory Postgres. "App" means it was
checked in the web app with sample data. The app checks are not saved in this repo.

| # | Rule | Proof |
|---|---|---|
| 1 | A dry run only reads the database. No table changes, and there is nothing to continue later | `a dry run only reads, changes no table and leaves nothing to continue later`. App: after a refresh, the runs, tags and timeline were the same |
| 2 | A dry run uses the same planning code as a real run, so both do, skip or wait on the same steps | `a dry run does, skips and waits on the same steps as a real run (contact: %s)` |
| 3 | Message names and custom values are filled in, and the whole message is shown | `a dry run of a draft shows every step, including the ones after a wait` and `a dry run shows the same message a real run saves`. App, but not for custom values |
| 4 | Steps after a wait are shown too | `a dry run of a draft shows every step, including the ones after a wait`. App |
| 5 | It works on a draft | `a dry run of a draft shows every step, including the ones after a wait`. App |
| 6 | An automation or contact that isn't in this location gets "not found" | `a dry run cannot use another location’s workflow or contact` |
| 7 | Without a contact, steps that need one are shown as skipped | `a dry run without a contact shows the steps that need one as skipped`. The screen always picks a contact |
| 8 | With automation sending off it says messages are logged, never that they are sent. With it on it says what would really be sent (workflows/automation-send, rule 13) | `a dry run of a draft shows every step, including the ones after a wait`. App |
| 9 | On the screen, picking a contact only starts a dry run. A real run needs its own click | App only |
| 10 | A double-click on **Run for real** in one tab starts one run | App only, with a double-click and with two clicks in the same instant. A refresh was checked only after the double-click |
| 11 | If a real run can't be confirmed, the screen says so and takes the button away | App only, with an answer lost after the server saved the run. Recent runs then showed it |
| 12 | Create a task, Remove tag, Move a deal and Assign someone are planned with the same facts a real run reads (the contact's open deal in that pipeline, whether the person is still on the team, the current owner). A later step sees what an earlier one would change, and a step that would change nothing says so | `a dry run plans the newer steps...`, `a dry run of the newer steps only reads...`, `a dry run of the newer steps does and skips the same steps as a real run` |

## Outputs

- A list of steps in the response. Each has its position, type, outcome (`run`, `wait` or `skip`) and a plain
  description. Message steps also have the channel, subject and full text. Nothing is saved

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The automation or contact isn't found | Nothing | Refreshes the page and picks again |
| The dry run fails | Nothing | Tries again |
| A real run can't be confirmed | There may be a run, because the server may have started it | Checks Recent runs before trying again |

## Check

- Automated: `npx vitest run server/routes/workflows-preview.test.ts server/jobs/workflow-runner.test.ts`
- In the app: with sample data, build a draft with a tag, a message, a wait and another message. Do a dry run for one
  contact. Every step should show, with the contact's name filled in. After a refresh, Recent runs and the contact's
  tags and timeline should be the same as before. Then double-click **Run for real**. One run should appear
- Also in the app: lose a dry run request, delay one contact's answer until after another is picked, and lose the
  answer to a real run. The app should offer a retry, ignore the late answer, and say it can't confirm the run
- A person checks: whether the automation does what the business needs, and whether its messages read well

## Known limits

- It shows what today's automation code would do. The answer's `sending` says whether this business has automation
  sending on (workflows/automation-send). A dry run never sends, so it can't check a phone number, email address,
  opt-out or delivery.
- It doesn't check whether a contact is archived or already has a tag, because real runs don't either.
- It uses the contact and custom values as they are now. A real run reads them again after each wait, so a later
  message can be different.
- What earlier steps would change is kept in memory for the later steps only. After a wait, a real run reads the contact,
  deals and owner again, so a change someone makes during the wait can make the real run differ from the dry run.
- It doesn't save the steps it showed. If someone changes the steps before a real run, that run uses the new steps.
- It doesn't check whether the trigger would start the automation, or show retries or failures.
- **A real test run still makes real changes, even on a draft.** It adds tags and logs messages. After a wait, it
  continues even if the automation is still a draft. `POST /:id/run` starts one straight away, with no dry run first.
- No test or app check covers a real run's answer arriving after someone opens another automation. The code checks
  which automation is open before it changes Recent runs. Switching sub-accounts during a run was not checked either.
- Real Postgres was not tested. The app checks used a desktop-size screen and did not check the mobile layout.
- Only the screen protects against starting a real test run twice. Two tabs or two API calls can each start one.
  Each time the dialog is opened, it can start one, so opening it again allows another.
- The screen treats every failed real run as unconfirmed, even when the server clearly refused it. Only a lost answer was
  checked in the app.
