# Call words: what was said on a call, written down

One job: when a location turned it on, write down who said what on an answered call, and put it on the call as its
transcript. [Call follow-up](../call-follow-up/CONTEXT.md) then suggests a note and a next step from it.

## Inputs

- This run: one Twilio delivery for one call (a finished sentence, or the end)
- Every run: `transcribe` and the notice in `settings.phoneInbound`, and the location's own Twilio keys

Do not load: other locations, other calls. No sound is kept here. Recording is its own switch
([inbound-calls](../inbound-calls/CONTEXT.md)).

To change this workflow, start with these files:

- The notice and the listening: `ringTwiml`, `beforeTheyJoin` in [inbound-calls.ts](../../server/lib/inbound-calls.ts)
- Sentences arriving: [webhooks-call-words.ts](../../server/routes/webhooks-call-words.ts)
- Saved state: `hear`, `writeDown`, `forgetWords` in [calls-repo.ts](../../server/repos/calls-repo.ts), and `call_lines`
  in [schema.sql](../../db/schema.sql)
- The switch: [answering.tsx](../../mobile/app/(app)/settings/answering.tsx) in the app

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Set up | Off until an owner turns it on and writes a notice | None | An owner writes the notice and turns it on |
| 2. Start | Speaks the notice to the customer, then starts Twilio's live transcription, then connects the call | None | None |
| 3. Listen | Saves each finished sentence once, with its place and who said it | None (Twilio turns speech into text) | The team member talks |
| 4. Write down | At the end, joins the sentences in order as `Customer: ...` and `Business: ...` lines on the call | None | Reads it on the Calls page or the contact |

URL: `POST /api/public/voice/words/twilio/<location id>`, named in the TwiML, never set by hand. Used by incoming calls,
calls from the app, and calls that ring our own phone first.

## Rules

Each proof is a test name in [call-words.test.ts](../../server/routes/call-words.test.ts).

| # | Rule | Proof |
|---|---|---|
| 1 | Off by default, and off without a notice | `nothing is written down until the switch is on and there is a notice to say` |
| 2 | The customer always hears the notice before anything is written down | `a caller hears the notice, then the listening starts`, `a customer called from the app hears the notice before they join`, `a customer called by ringing our own phone hears the notice too` |
| 3 | Sentences are kept once and in order, whatever order they arrive in | `an answered call ends with who said what, in order` |
| 4 | The next step is suggested only once the call is over and the words are in, whichever comes last | `words that finish before the call is reported over` |
| 5 | A call nobody answered keeps only its voicemail | `a call nobody answered stops listening before the greeting` |
| 6 | With the switch off, no signature, or another Twilio account, nothing is saved | `words are refused with the switch off` |
| 7 | Only the customer's lines can be quoted in a suggestion | `on a call written down side by side, only the customer can be quoted` in [call-follow-up.test.ts](../../server/routes/call-follow-up.test.ts) |

## Outputs

- `call_lines`: the sentences. `calls.transcript`: the joined text.

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| Twilio cannot transcribe | Nothing more for that call. Twilio's error code is in the server log | Writes a note by hand |
| The end never arrives | The sentences stay in `call_lines` and the call shows no transcript | Writes a note by hand |

## Check

- Automated: `npx vitest run server/routes/call-words.test.ts`
- A person checks: one real call of each kind. The notice is heard, the ring follows at once, and the names are the
  right way round.

## Known limits

- No real call has been made with this yet. Twilio's documentation does not show this next to `<Dial>`, or the exact
  form of the stop before voicemail.
- A third person brought into a call is written down as the business.
- The team member on a call from the app does not hear the notice.

## Needs Bryan

Turning it on for a location: Twilio charges for it by the minute and has its own AI terms to accept. The notice's
wording: the law on this differs by state.
