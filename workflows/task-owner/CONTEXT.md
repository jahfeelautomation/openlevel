# Task owner and priority: who does a task, and how urgent it is

One job: let a person give a contact's task an owner on this location's team and a priority, and let each person see
the tasks they own.

## Inputs

- This run: the task, the owner the person picked (or nobody), and the priority (low, normal or high)
- Every run: this location's team, only to check and name the owner

Do not load: another location's tasks or team, messages, or anything the AI wrote.

To change this workflow, start with these files:

- [db/schema.sql](../../db/schema.sql): only `contact_tasks.assignee` and `contact_tasks.priority`
- [server/repos/contact-tasks-repo.ts](../../server/repos/contact-tasks-repo.ts): `createByPerson` and the owner check
  in `update`
- [server/routes/contacts.ts](../../server/routes/contacts.ts): `assigneeId` and `priority` in the task schemas, and
  the refusals in `POST /:id/tasks` and `PATCH /:id/tasks/:taskId`
- [src/features/tasks/TaskOwnerFields.tsx](../../src/features/tasks/TaskOwnerFields.tsx): the two pickers
- [src/features/tasks/task-owner.ts](../../src/features/tasks/task-owner.ts): Mine, the owner line and the priority badge
- [src/features/contacts/Tasks.tsx](../../src/features/contacts/Tasks.tsx) and
  [src/features/tasks/TasksPage.tsx](../../src/features/tasks/TasksPage.tsx): where they show

## Steps

The AI never picks an owner or a priority. Tasks the assistant, the MCP or an automation step makes have no owner and
normal priority.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Add or edit a task | Shows Owner (Nobody, You, or anyone on this team) and Priority (Low, Normal, High) | None | Picks them |
| 2. Save | Saves the task only if the contact is in this location and the owner is on its team, checked in the same statement as the write | None | Clicks Add task or Save |
| 3. Refuse | An owner not on this team: "Pick someone on this team." and nothing is saved. A priority that is not low, normal or high is refused | None | Reads the refusal and picks again |
| 4. Show | The task says "Owner: <name>" ("You" for me) and "High priority" or "Low priority"; normal shows nothing. Done tasks show no priority | None | Reads it |
| 5. Mine | The Tasks page has All and Mine; Mine shows only my tasks, and the counts above count what is shown | None | Picks All or Mine |

## Rules

Rules 1 to 6 are tested against the real routes and SQL (PGlite) in `server/routes/task-owner.test.ts`. Rules 7 and 8
are tested in `src/features/tasks/task-owner-view.test.ts`. "App" means it was checked in the web app with sample data,
in a browser (`ui-proof/task-owner` in the private project notes).

| # | Rule | Proof |
|---|---|---|
| 1 | A new task can have an owner on this team and a priority, and both are saved | `a new task can have an owner...`. App |
| 2 | With neither, the task has no owner and normal priority | `a task with no owner or priority...` |
| 3 | An owner not on this team is refused with "Pick someone on this team." and nothing is saved or changed | `an owner who is not on this team is refused...` |
| 4 | A person can change the owner and priority, or clear the owner | `a person can change the owner and priority...`. App |
| 5 | Only low, normal and high are priorities | `only low, normal and high are priorities` |
| 6 | The task list carries each task's owner and priority, and another location's task cannot be given an owner | `the task list shows...`, `another location's task...` |
| 7 | Mine shows only the tasks I own, and nothing when nobody is signed in | `Mine shows only the tasks I own...`. App |
| 8 | The owner and priority show in words, never an id; someone who left shows as "Someone no longer on this team" | `the task says who owns it...`. App |

## Outputs

- `contact_tasks.assignee`: the owner's id, or empty for nobody
- `contact_tasks.priority`: low, normal or high (normal by default)

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The owner left the team after it was saved | The task keeps them; it says "Someone no longer on this team" | Picks someone else |
| No answer from the server | Maybe saved | The panel says it could not save; reloading shows what is saved |

## Check

- Automated: `npx vitest run server/routes/task-owner.test.ts src/features/tasks/task-owner-view.test.ts`
- In the app: with sample data, add a task with an owner and High priority on a contact, see both on the contact and
  on the Tasks page, switch to Mine, change the owner and see it leave Mine
- A person checks: whether Mine is the list they start their day from

## Known limits

- Nobody is told when a task is given to them.
- The list order does not change with priority.
- Tasks do not repeat yet.
- Changing the owner or priority is not in the contact's activity.
