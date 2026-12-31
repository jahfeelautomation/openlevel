# Open Level: where to start

Open Level is one API with a web app and a mobile app. This file only points to other files.

| If you need to | Open |
|---|---|
| Follow the repo rules or find a part of the code | [CLAUDE.md](CLAUDE.md) |
| Run the local demo with sample data | [docs/openlevel-local-run.md](docs/openlevel-local-run.md) |
| Change how a deal is moved, marked won or lost, or edited | [workflows/deal-updates/CONTEXT.md](workflows/deal-updates/CONTEXT.md) |
| Change why a deal was lost, or the list of reasons (no AI) | [workflows/deal-lost-reason/CONTEXT.md](workflows/deal-lost-reason/CONTEXT.md) |
| Change how AI replies are drafted, approved or sent | [workflows/reply-approval/CONTEXT.md](workflows/reply-approval/CONTEXT.md) |
| Change how campaigns are sent (no AI) | [workflows/campaign-send/CONTEXT.md](workflows/campaign-send/CONTEXT.md) |
| Change what starts an automation, or how duplicate runs are prevented (no AI) | [workflows/automation-start/CONTEXT.md](workflows/automation-start/CONTEXT.md) |
| Change what an automation step does, or how a run does each step once (no AI) | [workflows/automation-steps/CONTEXT.md](workflows/automation-steps/CONTEXT.md) |
| Change who owns a contact, or the team list it picks from (no AI) | [workflows/contact-owner/CONTEXT.md](workflows/contact-owner/CONTEXT.md) |
| Change how a person edits a contact's name, phone or email (no AI) | [workflows/contact-edit/CONTEXT.md](workflows/contact-edit/CONTEXT.md) |
| Change how duplicate contacts are found and merged (no AI) | [workflows/contact-merge/CONTEXT.md](workflows/contact-merge/CONTEXT.md) |
| Change how a contact's referrer is recorded (no AI) | [workflows/contact-referral/CONTEXT.md](workflows/contact-referral/CONTEXT.md) |
| Change how many contacts are changed at once (no AI) | [workflows/contact-bulk/CONTEXT.md](workflows/contact-bulk/CONTEXT.md) |
| Change how a photo of a business card becomes a contact | [workflows/card-scan/CONTEXT.md](workflows/card-scan/CONTEXT.md) |
| Change how contacts are imported from a CSV file (no AI) | [workflows/contact-import/CONTEXT.md](workflows/contact-import/CONTEXT.md) |
| Change how old messages are searched (no AI) | [workflows/message-search/CONTEXT.md](workflows/message-search/CONTEXT.md) |
| Change text or email opt-outs, STOP and START, or how campaigns skip them (no AI) | [workflows/opt-outs/CONTEXT.md](workflows/opt-outs/CONTEXT.md) |
| Change how a person assigns, closes or reopens a conversation (no AI) | [workflows/conversation-assign/CONTEXT.md](workflows/conversation-assign/CONTEXT.md) |
| Change who owns a task or how urgent it is (no AI) | [workflows/task-owner/CONTEXT.md](workflows/task-owner/CONTEXT.md) |
| Change how a task repeats once it is done (no AI) | [workflows/task-repeat/CONTEXT.md](workflows/task-repeat/CONTEXT.md) |
| Change the look, the side menu, Today or Needs review | [workflows/design/CONTEXT.md](workflows/design/CONTEXT.md) |
| Change the contact page | [workflows/contact-page/CONTEXT.md](workflows/contact-page/CONTEXT.md) |
| Change how a timeline row records and shows who made it | [workflows/who-made-it/CONTEXT.md](workflows/who-made-it/CONTEXT.md) |
| Change how appointments are booked, moved or change status | [workflows/appointments/CONTEXT.md](workflows/appointments/CONTEXT.md) |
| Change how the web app words a refused request (no AI) | [workflows/error-text/CONTEXT.md](workflows/error-text/CONTEXT.md) |
| Change how a started automation runs its steps, waits, retries or stops (no AI) | [workflows/automation-run/CONTEXT.md](workflows/automation-run/CONTEXT.md) |
| Change the dry run that shows what an automation would do (no AI) | [workflows/automation-dry-run/CONTEXT.md](workflows/automation-dry-run/CONTEXT.md) |
| Change whether an automation's text and email steps really send, and what they check first (no AI) | [workflows/automation-send/CONTEXT.md](workflows/automation-send/CONTEXT.md) |
| Change saved contact lists, what their conditions mean, or how campaigns and automations use them (no AI) | [workflows/contact-lists/CONTEXT.md](workflows/contact-lists/CONTEXT.md) |
| Change how a customer's text reaches the inbox, how a reply is sent from the location's own Twilio number, or the phone switches (no AI) | [workflows/two-way-sms/CONTEXT.md](workflows/two-way-sms/CONTEXT.md) |
| Change what the team is alerted about in the app, who gets it, or the reminders and morning summary (no AI) | [workflows/app-notifications/CONTEXT.md](workflows/app-notifications/CONTEXT.md) |
| Change how Instagram and Messenger messages reach the inbox, how the sender is matched to a contact, or the Facebook connection (no AI) | [workflows/social-inbox/CONTEXT.md](workflows/social-inbox/CONTEXT.md) |
| Change how a person's Instagram reply is queued, sent by the relay through Beeper, or shown as sent or failed (no AI) | [workflows/ig-reply-relay/CONTEXT.md](workflows/ig-reply-relay/CONTEXT.md) |
| Send out a new version of the phone app (no AI) | [workflows/app-release/CONTEXT.md](workflows/app-release/CONTEXT.md) |
| Change when an open deal counts as quiet, or where that shows (no AI) | [workflows/quiet-deals/CONTEXT.md](workflows/quiet-deals/CONTEXT.md) |
| Change what the Assistant can look up or prepare, how it shows its sources, or how its texts go out | [workflows/assistant/CONTEXT.md](workflows/assistant/CONTEXT.md) |
| Change when a recap is made ready before a visit, or where "Get ready" shows | [workflows/meeting-prep/CONTEXT.md](workflows/meeting-prep/CONTEXT.md) |
| Change the AI recap on a contact, or how its lines name their sources | [workflows/contact-recap/CONTEXT.md](workflows/contact-recap/CONTEXT.md) |
| Change how what was said on a call is written down, or the notice before it (no AI) | [workflows/call-words/CONTEXT.md](workflows/call-words/CONTEXT.md) |
| Change talking instead of typing in the phone app (no AI) | [workflows/spoken-notes/CONTEXT.md](workflows/spoken-notes/CONTEXT.md) |
| Change the note, next step and field values suggested after a call or messages | [workflows/call-follow-up/CONTEXT.md](workflows/call-follow-up/CONTEXT.md) |
| Change how a contact's empty fields are filled from what they said before | [workflows/find-fields/CONTEXT.md](workflows/find-fields/CONTEXT.md) |
| Change how a finished call is linked to a contact and shown on the contact page (no AI) | [workflows/call-history/CONTEXT.md](workflows/call-history/CONTEXT.md) |
| Change how a call to a location's own number is answered: hours, voicemail, recording notice, missed-call text-back (no AI) | [workflows/inbound-calls/CONTEXT.md](workflows/inbound-calls/CONTEXT.md) |
| Let a team member place a call from the browser or app: token, dial, hold, transfer (no AI) | [workflows/dialer/CONTEXT.md](workflows/dialer/CONTEXT.md) |
| Change what starts an automation from a finished call, a voicemail or a text the carrier could not deliver (no AI) | [workflows/phone-triggers/CONTEXT.md](workflows/phone-triggers/CONTEXT.md) |
| Change a location's phone numbers: list, assign, buy, point at OpenLevel, or port in (no AI) | [workflows/phone-numbers/CONTEXT.md](workflows/phone-numbers/CONTEXT.md) |
| Change texting quiet hours, the HELP reply, or the 10DLC status read-out (no AI) | [workflows/phone-compliance/CONTEXT.md](workflows/phone-compliance/CONTEXT.md) |
| Add a workflow, with or without AI | Copy [workflows/_templates/CONTEXT.md](workflows/_templates/CONTEXT.md) into a new folder under `workflows/` |
| Change how invoice payments are matched, saved or sent to a person (no AI) | [workflows/invoice-payments/CONTEXT.md](workflows/invoice-payments/CONTEXT.md) |

Read the contract for the workflow you are changing. You do not need the others.
If a change breaks a contract, update the contract and its tests in the same change.
