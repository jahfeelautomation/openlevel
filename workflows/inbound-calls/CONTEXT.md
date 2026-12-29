# Inbound calls: ring the team in open hours, otherwise take a message

One job: answer a call to a location's own Twilio number. In open hours it rings the team's number; after hours, on
a closed day, with no number to ring or when nobody answers, it takes a voicemail, keeps the recording and Twilio's
transcript, and may send the caller one text. The finished call reaches the contact through
[call-history](../call-history/CONTEXT.md). Part of [the phone plan](../../docs/phone/PLAN.md).

## Inputs

- This run: one Twilio delivery for a call (comes in, ring ended, message left, transcript, recording)
- Every run: the location's `inbound calls` switch (`settings.phone`), its answering settings (`settings.phoneInbound`:
  ring-to number, time zone and hours, greeting, recording notice, text-back) and its own Twilio keys

Do not load: other locations, other calls.

To change this workflow, start with these files:

- Webhooks: [webhooks-voice-inbound.ts](../../server/routes/webhooks-voice-inbound.ts), shared checks in
  [twilio-webhook.ts](../../server/lib/twilio-webhook.ts)
- Hours, answers and TwiML: [inbound-calls.ts](../../server/lib/inbound-calls.ts), settings routes `/phone-inbound` in
  [settings.ts](../../server/routes/settings.ts)
- Text-back: [missed-call-textback.ts](../../server/lib/missed-call-textback.ts)

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Set up | Every switch starts off. Only an owner turns on Inbound calls, or changes how calls are answered | None | An owner sets the ring-to number, hours, greeting, optional recording notice and text-back, points the number's "a call comes in" at the URL below, then turns it on |
| 2. A call comes in | Checks the switch, the signature over the exact URL and body, and that the Twilio account is the location's. Saves the call as ringing. Rings the team's number and the app of each person who asked for it in open hours, else goes to voicemail | None | The team answers |
| 3. Not answered | Falls through to voicemail. A caller who hangs up with no message is saved as no-answer | None | None |
| 4. Voicemail | Saves the recording address (Twilio hosts only) and length, then Twilio's transcript when it arrives | None | Listens or reads |
| 5. Text-back | One text to the caller, only when Texting is on, text-back is on with words to send, the caller has not texted STOP, and it is inside 8am to 9pm where they are (the business's time zone when their state is unknown). An unknown caller becomes a contact | None | None |

URL: `POST /api/public/voice/inbound/twilio/<location id>`. The other four paths under it (`/dial-done`,
`/voicemail-done`, `/transcription`, `/recording`) are named in the TwiML Twilio is given, never set by hand.

## Rules

Code enforces these. Each proof is a test name in [inbound-calls.test.ts](../../server/routes/inbound-calls.test.ts).

| # | Rule | Proof |
|---|---|---|
| 1 | With Inbound calls off every inbound webhook is a 404 and saves nothing, even when signed. A bad signature is a 401 and another Twilio account a 403 | `with inbound calls off every inbound webhook is a 404`, `a bad signature is 401` |
| 2 | Open hours are read in the business's own time zone. No hours set means always open. An unreadable time zone never opens the phone | `open hours are read in the business time zone` |
| 3 | In open hours the call rings the ring-to number and the app of each person who turned it on (Dialer on, at most ten places, never the agents login), and tells the app who is calling. With nowhere to ring it goes to voicemail, with the greeting escaped | `in open hours the call rings`, `after hours, on a closed day, or with no number to ring` |
| 4 | An unanswered ring falls to voicemail, and an answered one just hangs up | `an unanswered ring falls through to voicemail` |
| 5 | A call is recorded only when the switch is on AND the owner wrote a notice, which is spoken before the ring. A recording callback is kept only while recording is on and only from Twilio hosts | `recording is off by default`, `a recording callback is kept only while recording is on` |
| 6 | A left message is saved as voicemail with its length, linked to a known caller, and lands once on the timeline. Hanging up without a message is no-answer with no recording | `a left message is saved as voicemail`, `a caller who hangs up without leaving a message` |
| 7 | The transcript is saved on the call and shown in the timeline row | `the transcript is saved on the call` |
| 8 | Text-back sends at most one text per call, even on a repeated or racing delivery, and a refusal is saved as failed and never retried | `text-back sends one text`, `a Twilio refusal saves the text-back as failed` |
| 9 | Text-back sends nothing when it is off, Texting is off, the caller texted STOP, or it is outside texting hours | `text-back sends nothing when` |
| 10 | An answered call is saved completed with its length and reaches the timeline. A voicemail stays a voicemail, with its own length, whatever status callback arrives before or after | `an answered call is saved completed`, `a status callback arriving before or after` |
| 11 | A follow-up that throws never stops the history row or the hang-up. An unknown caller becomes a contact and their message is on the timeline even with text-back off | `a follow-up that throws still hangs up`, `an unknown caller is a contact` |
| 12 | Answering settings are owner-only and validated (a real time zone, hours that close after they open, forbidden control characters dropped), and saving them never turns calls on | `how calls are answered is owner-only` |
| 13 | Staff play a voicemail or recording through OpenLevel, never from a Twilio link | `a voicemail comes back as an mp3` in [twilio-files.test.ts](../../server/routes/twilio-files.test.ts) |

A voicemail is always recorded: the caller chose to leave a message and the greeting says so. The recording switch and notice govern recording a live conversation only.
The same notice is spoken when calls are turned into text ([call-words](../call-words/CONTEXT.md)).

## Needs Bryan (never done by this work)

Pointing a real number's voice webhook here, turning Inbound calls on for a location, and the recording notice's
wording for any location that records (call-recording consent law differs by state).
