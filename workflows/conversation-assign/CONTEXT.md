# Conversation assign and close: who handles a conversation, and whether it is done

One job: let a person assign a conversation to someone on the team or to nobody, close it when it is handled and
reopen it, and reopen it on its own when the customer writes again.

## Inputs

- This run: the conversation, and the person picked or the close or reopen click
- Every run: the signed-in person, the location (sub-account) they can use, and the people with access to it

Do not load: another location's conversations or people, anyone's email, role or password, or the message text.

To change this workflow, start with these files:

- [server/repos/conversations-repo.ts](../../server/repos/conversations-repo.ts): only `assign` and `setStatus`
- [server/repos/messages-repo.ts](../../server/repos/messages-repo.ts): only the line in `insertInbound` that
  reopens the conversation
- [server/routes/conversations.ts](../../server/routes/conversations.ts): `assigneeSchema`, `PUT /:id/assignee`,
  `POST /:id/close` and `POST /:id/reopen`
- [src/features/conversations/ConversationControls.tsx](../../src/features/conversations/ConversationControls.tsx):
  Assigned to and Close or Reopen in the thread header
- [src/features/conversations/inbox-view.ts](../../src/features/conversations/inbox-view.ts) and the Open, Mine and
  Closed tabs in [InboxPage.tsx](../../src/features/conversations/InboxPage.tsx)

## Steps

No AI takes part. Neither the in-app assistant nor the MCP has a tool that assigns, closes or reopens a
conversation. The assistant still drafts a reply for a new customer message, whoever the conversation is assigned to.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Open the inbox | Shows Open (everything not closed), Mine (open and assigned to the signed-in person) or Closed, and a count that says which | None | Picks a tab |
| 2. Assign | Saves the pick in one database statement, only for someone with access to this location. Shows the reason when it is refused | None | Picks someone on the team, or Nobody |
| 3. Close or reopen | Saves only a real change, with one activity row on the contact by that person. A double-click or a repeat changes nothing more | None | Clicks Close when it is handled, or Reopen |
| 4. The customer writes again | Saves the message and reopens the conversation in the same statement. The assignee stays | Drafts a reply, as for any new message | Sees it under Open again |

## Rules

Rules 1 to 7 are tested against the real SQL and routes in a test database (PGlite), in
`server/routes/conversation-assign.test.ts`. Rules 8 to 10 are tested in
`src/features/conversations/inbox-view.test.ts` and `src/features/contacts/contact-workspace.test.ts`. "App" means it
was checked in the web app with sample data, in a browser (`ui-proof/conversation-assign` in the private project
notes).

| # | Rule | Proof |
|---|---|---|
| 1 | A conversation can be assigned to someone on this team, changed, and set back to nobody | `a conversation can be assigned to someone on this team...`. App |
| 2 | Someone not on this team, or who does not exist, is refused with "Pick someone on this team." and the assignee stays | `someone not on this team cannot be assigned...` |
| 3 | Close and reopen each save once, however many times they are sent, with one activity row by that person | `closing and reopening saves once each...`. App, with a double-click |
| 4 | A new customer message reopens a closed conversation, and the assistant still drafts for it | `a new customer message reopens a closed conversation...`. App |
| 5 | The list gives each conversation's status and assignee | `the list says each conversation status and assignee` |
| 6 | Another location's conversation cannot be assigned, closed or reopened | `another location's conversation cannot be assigned, closed or reopened` |
| 7 | A request without `operatorId` is refused before anything changes | `a request without operatorId is refused...` |
| 8 | Open shows everything not closed, Mine only open ones assigned to the signed-in person, Closed only closed ones, and the count says which | `Open shows every conversation not closed...`, `the header counts what it says`. App |
| 9 | Who it is assigned to is said in words: "Nobody", "You", a name, or "Someone no longer on this team". Never an id | `says who a conversation is assigned to, in words`. App |
| 10 | The contact's activity says "Conversation closed" and "Conversation reopened", by that person | `closing and reopening a conversation show in the activity in words...`. App |

## Outputs

- `conversations.assignee` (a person's id, or empty) and `conversations.status` (`open` or `closed`)
- One `timeline_events` row of type `conversation_closed` or `conversation_reopened` on the contact, made by that
  person (see [who-made-it](../who-made-it/CONTEXT.md))

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The person picked lost access to this location before the save | Nothing | Reads "Pick someone on this team." and picks again |
| The assigned person later loses access | The conversation keeps their id | Reads "Someone no longer on this team" and picks again |
| Two people close it at once | One close, one activity row | Nothing |

## Check

- Automated: `npx vitest run server/routes/conversation-assign.test.ts src/features/conversations/inbox-view.test.ts`
- In the app: with sample data, open a conversation, assign it to yourself, see it under Mine, close it with a
  double-click, see it under Closed and one "Conversation closed" row on the contact, then send a customer text through
  the webhook stand-in and see it back under Open
- A person checks: whether Mine and Closed are what they expect, and whether the header controls fit on a phone

## Known limits

- Nothing is sent to Chatwoot. Its own assignee and status stay as they were there.
- Assigning is not recorded in the activity. Only the current assignee is shown.
- A conversation assigned to someone does not stop others from replying.
- Nobody is told when a conversation is assigned to them.
