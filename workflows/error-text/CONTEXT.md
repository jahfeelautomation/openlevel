# Error text: tell a person why a request was refused, in words

One job: when the server refuses a request from the web app, show the person a sentence they can act on, never
`[object Object]` or a code. No AI is involved.

## Inputs

- This run: the server's answer to one refused request (its status and body)
- Every run: none

Do not load: the request itself, or anything about other requests.

To change this workflow, start with these files:

- Turning the server's answer into a message: `req` in [src/lib/api.ts](../../src/lib/api.ts)
- Each screen's own wording: the `catch` next to the request, in that screen's file under [src/features](../../src/features)

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Read the refusal | Takes the server's sentence when it sent one. When the server's input checks refused the request, uses one fixed sentence instead | None | None |
| 2. Show it | The screen shows the sentence, or its own wording if it has one | None | Reads it and fixes the input or tries again |

## Rules

"App" means it was checked in the web app with sample data. Those checks aren't in the repo. Each was also broken on purpose
in the code, one at a time, and every break was caught.

| # | Rule | Proof |
|---|---|---|
| 1 | A request refused by the server's input checks shows "Some details are missing or aren't in the right format. Nothing was changed." and saves nothing | App: a social post with an image link that isn't a link |
| 2 | A refusal that has a sentence shows that sentence, unchanged, even when the input checks refused it | App: deleting a pipeline's only stage. For an input refusal with a sentence, the page was given that one answer by a stand-in, because no screen reaches one without sending something |
| 3 | No screen shows `[object Object]` for a refused request | App, for the two screens above |

## Outputs

- A message on screen. Nothing is saved.

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| The input checks refused the request | Nothing | Checks what they typed, then tries again |
| The server's answer isn't JSON | Nothing. The message says "request failed" with the status | Tries again, or reports it |

## Check

- Automated: none. The web app has no unit tests. `npm run typecheck` and `npm run build` must pass.
- In the app: on the demo's Social page, start a new post, type "photo.jpg" as the image link and click **Save draft**.
  The composer shows the sentence from rule 1, and no post is saved.
- A person checks: whether each screen's own wording still fits what the server said.

## Known limits

- The sentence doesn't say which detail was wrong. The server's input checks don't send a sentence for each field.
- The mobile app has its own request code with the same problem. It isn't changed here.
- Screens that show their own fixed wording, such as the trigger link screens, never show the server's sentence.
