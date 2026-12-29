# Spoken notes: talk instead of type

One job: in the phone app, turn what a person says into text in the note box they are looking at, so they can check it
and save it.

## Inputs

- This run: the person's voice, and what is already in the box
- Every run: nothing

Do not load: the contact, other notes. Nothing goes to our server until the person saves.

To change this workflow, start with these files:

- [talk.ts](../../mobile/lib/talk.ts): puts the spoken words after what is there, and the wording of problems
- [listening.ts](../../mobile/lib/listening.ts): who has the microphone, and when it stops
- [this-mic.ts](../../mobile/lib/this-mic.ts): the phone's own speech service
- [talk-field.tsx](../../mobile/components/talk-field.tsx): the box with the Talk button. Used for a contact's note, a
  suggested call note, a task's details and an appointment's notes

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Talk | Asks for the microphone the first time | None | Presses Talk |
| 2. Listen | Shows the words in the box as they are said | None of ours (the phone's own speech service) | Talks, then presses Stop |
| 3. Save | The usual save for that box | None | Checks the words, changes any, saves |

## Rules

Proofs are test names in [talk.test.ts](../../mobile/lib/talk.test.ts) and
[listening.test.ts](../../mobile/lib/listening.test.ts).

| # | Rule | Proof |
|---|---|---|
| 1 | What was already typed is never changed | `goes after what was already typed` |
| 2 | Words heard before the phone stops early are kept | `keeps the last words when the phone stops` |
| 3 | One box listens at a time | `listens for one box at a time` |
| 4 | Closing the box, typing in it, or leaving the app stops it at once, and nothing is written after that | `stops at once when the box closes` |
| 5 | It never listens during a call | `stays off during a call` |
| 6 | Nothing is saved by talking. Only the person's Save does that | By design: the box only gets text |

## Outputs

- Text in the box. No sound is kept, on the phone or on our server.

## Check

- Automated: `npx vitest run mobile/lib/talk.test.ts mobile/lib/listening.test.ts`
- A person checks, on a real phone: say two sentences with a pause between them, press Stop, and read them back

## Known limits

- English only.
- An iPhone turns speech into text on the phone itself when it can. On Android the phone's speech service, usually
  Google's, may send the sound to its maker to do it.
- Android 12 and older stop at the first pause. Press Talk again to go on.
- The website has no Talk button.
