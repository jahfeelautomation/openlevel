# Repeating tasks: a done task comes back on schedule, once

One job: when a person marks a repeating task done, make the next one, due one repeat later, exactly once.

## Inputs

- This run: the task that was marked done, and how often it repeats (never, daily, weekly or monthly)
- Every run: nothing else

Do not load: other tasks, messages, or anything the AI wrote.

To change this workflow, start with these files:

- [db/schema.sql](../../db/schema.sql): only `contact_tasks.repeat`, `contact_tasks.repeated_from` and the
  `contact_tasks_repeated_from` index
- [server/repos/contact-tasks-repo.ts](../../server/repos/contact-tasks-repo.ts): `repeatNext`, and `repeat` in
  `createByPerson` and `update`
- [server/routes/contacts.ts](../../server/routes/contacts.ts): `repeat` in the task schemas, and the call to
  `repeatNext` in `PATCH /:id/tasks/:taskId`
- [src/features/tasks/TaskOwnerFields.tsx](../../src/features/tasks/TaskOwnerFields.tsx): the Repeats picker
- [src/features/tasks/task-owner.ts](../../src/features/tasks/task-owner.ts): `repeatText`

## Steps

No AI takes part. Tasks the assistant, the MCP or an automation step makes never repeat.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Add or edit a task | Shows Repeats: Never, Daily, Weekly, Monthly | None | Picks one |
| 2. Mark it done | Saves it done, then makes the next task: same title, details, owner, priority and repeat, open, due one repeat after the old due date (or after it was done, if it had none) | None | Checks it off |
| 3. Done again | Marking it done twice, at the same moment, or after reopening it makes nothing more: the next task points back at this one, and only one may | None | None |
| 4. Show | The task says "Repeats weekly" and so on | None | Reads it |
| 5. Stop repeating | Saving Never stops it; tasks already made stay | None | Picks Never |

## Rules

Rules 1 to 7 are tested against the real routes and SQL (PGlite) in `server/routes/task-repeat.test.ts`. Rule 8 is
tested in `src/features/tasks/task-owner-view.test.ts`. "App" means it was checked in the web app with sample data,
in a browser (`ui-proof/task-repeat` in the private project notes).

| # | Rule | Proof |
|---|---|---|
| 1 | Marking a weekly task done makes the next one, due a week after, with the same details, owner and priority | `marking a weekly task done makes the next one...`. App |
| 2 | Daily adds a day; monthly adds a month (January 31 becomes February 28) | `daily and monthly repeat by a day and a month` |
| 3 | Done twice, at once, or after reopening makes only one next task | `marking it done twice, at once, or after reopening...`. App |
| 4 | A task that does not repeat makes nothing when done | `a task that does not repeat makes nothing when done` |
| 5 | With no due date, the next one is due one repeat after it was done | `a repeating task with no due date...` |
| 6 | Only never, daily, weekly and monthly are allowed, and a person can turn it on or off | `a person can turn repeating on or off...` |
| 7 | Another location's task cannot be set to repeat or repeated | `another location's task cannot be set to repeat...` |
| 8 | The task says how often it repeats, in words | `a repeating task says how often it comes back`. App |

## Outputs

- `contact_tasks.repeat`: none, daily, weekly or monthly
- `contact_tasks.repeated_from`: on a task made by a repeat, the task it came from

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| Making the next task failed after the task was saved done | The done task; no next one | Reopens it and marks it done again, which tries once more |
| No answer from the server | Maybe saved | Reloading shows what is saved; marking done again never makes a second copy |

## Check

- Automated: `npx vitest run server/routes/task-repeat.test.ts src/features/tasks/task-owner-view.test.ts`
- In the app: with sample data, add a weekly task with a due date, check it off, and see the next one due a week later;
  uncheck and check the first again and see no second copy
- A person checks: whether the next task shows up where they expect

## Known limits

- No custom schedules (every 2 weeks, weekdays only).
- A task done late makes a next one due one repeat after the old due date, which may already be past.
- The next task appears only when the last one is marked done; a missed task does not make more.
- Deleting a repeating task does not stop the copy already made.
