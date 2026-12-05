# Reply approval: a person approves the exact reply before it is sent

One job: turn a customer message into an AI draft, let a person approve or reject it, and send the approved text once.

## Inputs

- This run: one customer message, its conversation, and that contact's history. Code gives the AI only this contact's
  history, in the same location.
- Every run: the location's AI persona, instructions and facts (`settings.agent`), and its channel settings.

Do not load: other contacts' messages or another location's data.

To change this workflow, start with these files:

- Receive: [webhooks-chatwoot.ts](../../server/routes/webhooks-chatwoot.ts)
- Draft: [agent-reply.ts](../../server/jobs/agent-reply.ts) and [draft.ts](../../server/lib/draft.ts)
- Decide and Send: [conversations.ts](../../server/routes/conversations.ts) and [outbound.ts](../../server/lib/outbound.ts)
- Saved state: [messages-repo.ts](../../server/repos/messages-repo.ts),
  [reply-drafts-repo.ts](../../server/repos/reply-drafts-repo.ts) and [schema.sql](../../db/schema.sql)
- Screens: [the conversations folder](../../src/features/conversations)

Current state is in Postgres, not in files here. Two people can review the same draft at once, so the approval check
and its saved result must be one database step. Files cannot do that safely.

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Receive | Saves the message once and makes it the conversation's latest customer message | None | None |
| 2. Draft | Saves the draft for that exact message. Read-only AI tools only. Stops if the customer has written again | Writes a suggested reply | Can ask for a draft, or write a reply instead, which replaces the waiting draft |
| 3. Decide | Checks that the draft is still waiting and matches the latest customer message. Saves the exact text, who decided and when | None | Edits, then approves or rejects |
| 4. Send | Saves the message as `sending`, calls the provider once, then saves the result | None | None |
| 5. Resolve | Never resends on its own | None | Checks the provider, then records whether it was sent |

## Rules

Each proof is a test name in [reply-approval.test.ts](../../server/routes/reply-approval.test.ts).
"App" means it was also checked in the web app with sample data, including after a refresh unless the row says otherwise.

| # | Rule | Proof |
|---|---|---|
| 1 | A newer customer message makes the old draft impossible to approve | `a newer customer message makes the old draft impossible to approve`. App |
| 2 | A draft is sent only when an operator login approves it, and only as the exact text approved | `approving sends the edited text and records who approved it`. See Known limits |
| 3 | A draft is used once. Approving it again never sends again | `approving twice at once, then again, sends once` and `approving again with different text is refused`. App, with a double-click. Two direct requests at once also sent once, but were not checked after a refresh |
| 4 | The outgoing message is saved as `sending` before the provider is called | `the message is saved as sending before the provider is called` |
| 5 | An unconfirmed send becomes `uncertain` and is never resent automatically | `a send with no answer becomes uncertain and is never sent again` and `if the provider accepts but the save fails, the message is uncertain and is not sent again`. App, for no answer only |
| 6 | Only a clear provider rejection becomes `failed` without a person's answer | `only a clear refusal from the provider counts as not sent`. App, without a refresh on screen |
| 7 | Every read and change is limited to the operator's location | `another location cannot see or approve a draft`. Reject and resolve use the same location filter, but have no cross-location test |
| 8 | AI never sees an unsent draft as something the business said | `the AI never sees an old unsent draft as something the business said` |
| 9 | A saved customer message always gets its draft job, even if queueing fails the first time | Not enforced yet |

## Outputs

- `reply_drafts`: the AI's text, its customer message, status, approved text, who decided and when.
- `messages`: the outgoing message and its status: `sending`, `sent`, `failed` or `uncertain`.
- `timeline_events`: an entry only after the send is confirmed, saved as the assistant's and approved by the person
  who approved the draft ([who-made-it](../who-made-it/CONTEXT.md)).

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The customer writes again during review | The old draft stays, marked out of date | Reviews the new draft |
| The provider clearly rejects the message | `failed`. The draft stays approved and cannot be used again | Fixes the cause, then writes a new reply |
| The provider times out, the connection drops, or the result cannot be saved | `uncertain`, or `sending` if the result could not be saved | Checks the provider, then records what happened. A `sending` message can be answered after 2 minutes |

## Check

- Automated: `npm run typecheck`, `npm test` and `npm run build`
- In the app, with sample data: send a newer customer message during review, double-click Approve, and make the
  provider time out. Refresh after each one and check that the result is still there.
- A person checks: whether the replies are good enough and the review screen is clear

## Known limits

- Approving needs an operator login. The server cannot yet tell an AI using one of those logins from a person, so
  "a person approved it" is not enforced. Do not give an AI a login that can reach these routes.
- `autonomous` mode sends without approval. It is a separate choice for each location and is not part of this workflow.
- Rule 9 is not built. If queueing fails after the customer message is saved, no draft is made. A person can still
  select "Draft from agent".
- If a person replies before the draft job finishes, the job can still save a draft for that message.
- The web app does not refresh when a customer writes. The server still blocks the old draft.
- The mobile app has no review screen, and it cannot record whether an unconfirmed message was sent. It also sends no
  key, so it is not protected from sending the same manual reply twice. The web app sends a key.
- The mobile app labels messages that were not sent or not confirmed. The labels are tested in
  [mobile-message-status.test.ts](../../server/lib/mobile-message-status.test.ts), but the mobile screen has not been run.
- Approving a draft and writing a separate reply are two decisions. Made at the same moment, both can be sent.
- During an upgrade, do not run the old server beside the new one. The old one does not update the latest customer
  message, so an old draft could still be approved.
- Tests use PGlite, which has one connection. Competing connections on a real Postgres, production job queue retries
  and a real provider have not been tested.
