# Campaign send: message each recipient once

One job: send one campaign to its audience, with no more than one message to each email address or phone number.

## Inputs

- This run: one draft campaign, the contacts in its audience, and the location's custom values
- Every run: the location's sending settings (`settings.sending`) and its own provider account

Do not load: other campaigns or another location's data.

To change this workflow, start with these files:

- Claim, Send and Continue: [campaigns.ts](../../server/routes/campaigns.ts) and
  [campaign-send.ts](../../server/lib/sending/campaign-send.ts)
- One provider call with a time limit, shared with replies: [provider-call.ts](../../server/lib/provider-call.ts)
- Providers: [resolve.ts](../../server/lib/sending/resolve.ts),
  [brevo-adapter.ts](../../server/lib/sending/brevo-adapter.ts) and
  [twilio-adapter.ts](../../server/lib/sending/twilio-adapter.ts)
- Saved state: [campaigns-repo.ts](../../server/repos/campaigns-repo.ts),
  [campaign-recipients-repo.ts](../../server/repos/campaign-recipients-repo.ts) and [schema.sql](../../db/schema.sql)
- Screen: [MarketingPage.tsx](../../src/features/marketing/MarketingPage.tsx)
- Tests: [through the API](../../server/routes/campaign-send.test.ts) and
  [the send loop](../../server/lib/sending/campaign-send.test.ts)
- Background: [the original campaign design](../../docs/superpowers/specs/2026-06-03-marketing-campaigns-design.md).
  Where it differs, this contract is current.

Current state is in Postgres, not in files here. Two requests can arrive at once, so claiming the campaign and saving
its recipients must be one database step. Files cannot do that safely.

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Write | Saves the draft | None | Writes the message and picks the audience |
| 2. Start | Checks that a provider is connected. Claims the draft and saves every recipient in one database step | None | Selects Send |
| 3. Send | For each recipient: checks for an opt-out (see [opt-outs](../opt-outs/CONTEXT.md)), saves `sending`, calls the provider once, then saves the result | None | None |
| 4. Continue | Never continues on its own. Sends only to recipients who are still waiting | None | Can select Continue if sending stopped |
| 5. Review | Shows who was skipped, failed or not confirmed, with any saved reason | None | Checks the provider for unconfirmed messages |

## Rules

Each proof names a test. "App" means it was also checked in the web app with sample data and a stand-in sender,
including after a refresh unless the row says otherwise. Only email was checked in the app. Real providers were not used.

| # | Rule | Proof |
|---|---|---|
| 1 | Only one request can start a campaign | `two sends at once start the campaign once` and `if results cannot be saved after messages go out, sending again does not repeat them`. App, with a double-click. Two clicks in the same instant, an old tab and two direct requests at once were also checked, without a refresh |
| 2 | Every recipient is saved before the first provider call | `every recipient is saved, and the current one is sending, before the provider is called` |
| 3 | Each address or number gets at most one message per campaign. Another contact with the same one is skipped | `contacts who share an address get one message between them` and `the database refuses a second message to the same address in one campaign`. App |
| 4 | A recipient is saved as `sending` before the provider is called | `every recipient is saved, and the current one is sending, before the provider is called` |
| 5 | An unconfirmed send becomes `uncertain` and is never resent | `a provider that never answers is uncertain, and the request is cancelled` and `sends to nobody twice and cannot change a result already marked uncertain`. App, for no answer and for a result that could not be saved |
| 6 | Only a clear provider rejection becomes `failed` | `%s is saved as %s and the rest still go out` (four provider answers) and `saves a fixed reason for each problem and still sends the rest`. App, for one rejection |
| 7 | Continue needs an operator login and 2 minutes with no activity. If two arrive together, one is refused | `a stopped campaign is not restarted by Send, and Continue waits for 2 quiet minutes`, `Continue sends only to waiting recipients and never resends one in progress` and `counts each saved step as activity, so a long campaign does not look stopped`. App, with a double-click. The test moved the campaign's last activity back 3 minutes |
| 8 | Continue sends only to waiting recipients. Anything left as `sending` becomes `uncertain` | `Continue sends only to waiting recipients and never resends one in progress`. App |
| 9 | Contacts who opted out or were archived after the campaign started, but before their turn, are skipped | `someone who opts out or is archived after the start, before their turn, is skipped`. App, for changes made before Continue |
| 10 | With no provider connected, the campaign stays a draft and nothing is sent | `with no provider, Send leaves a draft and Continue changes nothing`. Not checked in the app, because the demo always has a stand-in sender |
| 11 | Every read and change is limited to the operator's location | `Continue works on neither a draft nor a campaign in another location`, `move scopes to the location and needs the expected status` and `listWaiting and countsByCampaign scope the read to the location ($1)` |
| 12 | A campaign is not finished while anyone is `waiting` or `sending` | `does not finish while anyone is waiting or being messaged` |

## Outputs

- `campaigns`: its status (`draft`, `sending` or `sent`) and counts. `sent` means every recipient has a result. It does
  not mean every message was delivered.
- `campaign_recipients`: one row for each contact in the audience, with the status, the reason and, when there is one,
  the address or number used. Statuses: `waiting`, `sending`, `sent`, `failed`, `uncertain` or `skipped`.

## When something goes wrong

| What happened | What is saved | What a person does |
|---|---|---|
| No provider is connected | Still a draft | Connects one, then selects Send |
| The server stops before the claim is saved | Still a draft. Nothing was sent | Selects Send |
| The server stops partway through | The campaign stays `sending`. The recipient in progress stays `sending`, and the rest stay `waiting` | After 2 minutes, selects Continue |
| The provider clearly rejects a message | `failed`, with the reason | Fixes the cause. The campaign does not try again |
| The provider times out, the connection drops, or its answer is unclear | `uncertain`, with the reason | Checks the provider before messaging that person again |

## Check

- Automated: `npm run typecheck`, `npm test` and `npm run build`
- In the app, with sample data: double-click Send, send at the same time from two tabs, make the provider time out, and
  continue a stopped campaign. Refresh after each one and check that the result is still there.
- A person checks: the message, the audience and whether people agreed to get it

## Known limits

- A person cannot yet record whether an unconfirmed message was sent.
- Sending runs inside the web request. A large campaign can outlast it, so the page may show an error while sending
  carries on. Starting it again is blocked.
- Opt-outs belong to a contact, not to an address or number. If two contacts share one and only one opted out, the
  other contact can still be messaged.
- Each person gets the message at the address saved at the start, even if their contact record changes later. Custom
  values are read again at Continue, so people messaged after it can get different wording.
- A "too many requests" answer (429) becomes `failed` and is not tried again. A "payment required" answer (402) becomes
  `uncertain`.
- Someone who opts out in the instant between the last check and the provider call can still be messaged.
- Messages do not go out in audience order.
- A contact with no first or last name saved gets them from the full name, split at the first space (rule 10 in
  [automation-steps](../automation-steps/CONTEXT.md)).
- Reports, and the totals at the top of the page, count a campaign only once it is `sent`.
- If every recipient has a result but the campaign could not be marked `sent`, Continue finishes it without sending. It
  still needs a connected provider.
- Results from before this change may show `failed` for a message that did go out. The old code saved every provider
  error as `failed`.
- The tests use in-memory Postgres, which runs one query at a time. An old run and Continue working at the same moment
  has not been tested on a real Postgres server. If it cancels one of the updates, that run should stop before its next
  send.
- Old and new versions of the server must not send campaigns at the same time. The old version does not follow these
  rules.
- "All contacts" stops at 5,000 contacts. A tag has no limit. A saved list over 5,000 is refused, not cut short.
- A saved list as the audience is worked out when the send starts. A list that is gone or can't be read sends to no one
  and the campaign stays a draft (workflows/contact-lists).
- Any operator login can start a campaign. The server cannot tell an AI using one from a person.
- Creating a second campaign with the same message can message the same people again.
