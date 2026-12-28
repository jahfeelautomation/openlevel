# Message search: find words inside any message

One job: a person types a few words and sees the messages that contain them, however old.

## Inputs

- This run: the words typed, 2 to 200 letters, and the location the person is in
- Every run: the location's messages, and the contact each one belongs to

Do not load: messages from other locations.

To change this workflow, start with these files:

- Server: [conversations.ts](../../server/routes/conversations.ts) (`POST /search`) and [conversations-repo.ts](../../server/repos/conversations-repo.ts) (`searchMessages`)
- Website: [message-search.ts](../../src/features/conversations/message-search.ts) and [InboxPage.tsx](../../src/features/conversations/InboxPage.tsx)
- Phone app: [search.ts](../../mobile/lib/search.ts) and [search.tsx](../../mobile/app/search.tsx)

The website and the phone app each cut a long message down to the part around the words. Change both.

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Type the words | Waits for a short pause before asking | None | Types |
| 2. Find the messages | Looks in this location only. Takes the newest match from each conversation, newest first, 30 at most | None | None |
| 3. Show them | Name, the part of the message around the words, and when | None | Picks one |
| 4. Open the conversation | Opens it in the inbox | None | Reads it |

## Outputs

- A list of messages, each one opening its conversation

Nothing is saved, and nothing is sent to anyone.

## When something goes wrong

| What happened | What a person sees | What a person does |
|---|---|---|
| The search fails | The website says "Could not search messages. Try again." The phone app says older messages could not be searched | Checks the connection and types again |
| Nothing has those words | A line saying so | Tries fewer words |

## Check

- Automated: `npx vitest run message-search mobile/lib/search`
- In the app: search for a word from an old made-up message and open it
- A person checks: the message opened is the one in the list

## Known limits

- It shows one message per conversation, the newest that matches, and 30 conversations at most. Add a word to narrow it down
- It finds the words exactly as typed, in that order. Capital letters do not matter
- The words go in the body of the request, never in the address, so they stay out of the server's logs
