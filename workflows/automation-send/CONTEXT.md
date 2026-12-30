# Automation send: a text or email step that really sends

One job: when a location has turned automation sending on, send an automation's text or email step to the run's
contact once, through the location's own provider, and never to anyone who said no.

## Inputs

- This run: the run, its step (`send_sms` or `send_email`) and its contact, read fresh just before the step
- Every run: the location's automation sending switch, its providers (Settings, Sending), its postal address, and its
  opt-outs

Do not load: the AI, campaigns, other runs, or another location's settings or opt-outs.

To change this workflow, start with these files:

- [server/lib/sending/automation-send.ts](../../server/lib/sending/automation-send.ts): the switch, texting hours,
  the email footer and `planSend`, the one place that decides whether a step may send (the real run and the dry run
  both use it)
- [server/jobs/workflow-runner.ts](../../server/jobs/workflow-runner.ts): `sendStep` and `recordSend`
- [server/repos/workflow-runs-repo.ts](../../server/repos/workflow-runs-repo.ts): `claimSend`, `getSend`, `finishSend`
- [db/schema.sql](../../db/schema.sql): only `automation_sends`
- [server/routes/settings.ts](../../server/routes/settings.ts): `GET` and `PUT /automation-sending`, and the postal
  address on `/sending`
- [server/routes/public-unsubscribe.ts](../../server/routes/public-unsubscribe.ts): automation emails' unsubscribe links
- [src/features/settings/SendingSettingsPage.tsx](../../src/features/settings/SendingSettingsPage.tsx): the switch and
  the postal address

## Steps

No AI takes part. An automation's text is what a person wrote in the step, with merge fields filled in.

| Step | Code | AI | Person |
|---|---|---|---|
| 1. The switch | Off unless an owner turns it on in Settings, Sending. Records who changed it and when. Anyone else, including the agents login, is refused. The assistant and the MCP have no tool for it | None | An owner turns it on or off |
| 2. A run reaches a text or email step | Reads the switch now. Off: logs the message on the timeline as "logged only, not sent", exactly as before. On: goes on to step 3 | None | None |
| 3. Checks | Reads the contact again. Not sent, with the reason as the step's result, when: no contact; archived; tagged `dnd` or `unsubscribed`; no phone or email; any of their numbers texted STOP, or their email unsubscribed; the message is empty; no provider connected. A text also needs the contact's US state; an email needs the business's postal address and the public web address for unsubscribe links (`PUBLIC_APP_URL`) | None | None |
| 4. Texting hours | A text goes only 8am to 9pm in the contact's state (every time zone of a state with two). Outside them the run lets go and comes back at the next allowed quarter hour, without using up an attempt | None | None |
| 5. Save, then send | Saves the send as `sending`, only while this worker holds the run, the workflow may run and the address is not opted out, then makes the one provider call | None | None |
| 6. Record | `sent`, `failed` (the provider clearly refused) or `uncertain` (no clear answer), with a timeline row saying which. The run goes on to its next step either way | None | Reads the timeline or Recent runs |

## Rules

| # | Rule | Proof (`server/jobs/automation-send.test.ts`) |
|---|---|---|
| 1 | Off by default. With it off, nothing is sent and nothing is saved in `automation_sends`, even with providers connected | `off by default...` |
| 2 | On, each step sends at most once. Another pass of the sweeper sends nothing more | `on: each step sends once...` |
| 3 | A run that stops after the provider call is never sent again; the send is marked uncertain | `a run that stops after the provider call...` |
| 4 | No answer is uncertain and is never retried; a clear refusal is failed. The run goes on | `a provider that never answers...` |
| 5 | A STOP on any of the contact's numbers blocks the text | `a STOP on any of the contact’s numbers...` |
| 6 | An unsubscribed email address blocks the email | `an unsubscribed email address...` |
| 7 | A `dnd` or `unsubscribed` tag, in any letter case, blocks every send | `a "dnd" or "unsubscribed" tag...` |
| 8 | Texts wait for 8am to 9pm in the contact's state, then go once | `outside texting hours...` |
| 9 | A contact with no state gets no automation text | `a contact with no state...` |
| 10 | Turning sending off stops the next send of every run already going | `turning sending off...` |
| 11 | Another location's switch has no effect | `another location's switch...` |
| 12 | Every email ends with the business name, its postal address and its own unsubscribe link, with one-click unsubscribe headers. The link only works with its own location; opening it only asks; the button opts the address out, and later emails skip it | `on: each step sends once...`, `an automation email's unsubscribe link...` |
| 13 | The dry run says what would really be sent, with the same checks, and changes nothing | `the dry run says what would really be sent...` |
| 14 | Only an owner can change the switch; saving the Sending page never changes it | `only an owner can turn automation sending on or off...` |
| 15 | A step whose send was saved before sending was turned off is still recorded as that send (uncertain if unconfirmed), never as logged only, and is not sent again | `a send saved before sending was turned off...` |
| 16 | A location may save `settings.emailLimits` (zone, fromHour, untilHour, dailyCap). Outside those local hours, or once the day's emails reach the cap, an email step holds the run until the next opening instead of sending or skipping. Nothing saved means no limit. It lives in its own key, so the on/off switch never touches it | "outside the sending hours the email waits for the next morning, then goes once", "the daily cap holds the rest until the next day, and nobody is skipped", "without limits saved, an email goes at any hour, as before" (`server/jobs/email-series-limits.test.ts`) |

Tests use stand-in providers only, block every network call, and use made-up numbers (555-01xx) and `example.test`
addresses.

## Check

- Automated: `npx vitest run server/jobs/automation-send.test.ts`
- A person checks, before turning it on for a real business: the providers show Connected, the postal address is
  right, and one test automation sends to their own number and email.

## Known limits

- Texts do not add "Reply STOP to opt out". A STOP reply always works (workflows/opt-outs).
- The texting window uses the contact's saved state. A contact without one is never texted by an automation.
- An email says what the person wrote; marking it as an ad, where the law needs that, is up to them.
- Turning sending on sends at the next text or email step of runs already waiting. Steps already passed are not sent.
- A message whose run stops after the provider call is shown as uncertain. Nobody is told; Recent runs and the
  timeline show it.
17. An email step may carry an `html` body beside its text `body`. It is filled with the same tokens, every value HTML-escaped, plus `{{unsubscribe_url}}` (the send's own address). The provider gets both: the page, with the text as its fallback. A step with no `html` sends text only, exactly as before.
