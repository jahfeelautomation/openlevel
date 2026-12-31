# Instagram reply relay

A person replies to an Instagram thread in Conversations, and a relay on the computer that reads Beeper sends it as a real Instagram message.
OpenLevel itself never talks to Instagram here.
It only keeps the reply until the relay takes it, then shows what the relay saw.

It works only on Instagram threads copied in by [dm-import](../dm-import/CONTEXT.md) (provider `meta`, external id `import|<Beeper chat id>`).
A Messenger thread, or an Instagram thread from the Meta webhook, still says "Reply in the Instagram app".

## The path

1. A person presses Send. `POST /api/loc/:loc/conversations/:id/messages` saves the reply as `queued` and answers 202.
2. The relay, signed in as the agents login, lists `GET /api/loc/:loc/ig-relay/queued`. Each row has the Beeper chat id, the handle the chat must be with, and the text.
3. It claims one: `POST /api/loc/:loc/ig-relay/:messageId/claim` turns `queued` into `sending` once. A second claim is a 409.
4. It sends once through Beeper Desktop (`ig_beeper.py`, the feedlock tools), then reports `POST /api/loc/:loc/ig-relay/:messageId/result` with `{ outcome: "sent" | "failed" | "uncertain", reason, beeperMessageId }`.
5. The thread shows the reply as sent, "Not sent: <reason>", or "Not confirmed: <reason>" with the usual "It was sent / It was not sent" buttons.

The relay command is `python ig_to_openlevel.py --send-queued` in the feedlock tools, run by the same 5-minute job that imports the threads.
`ig_openlevel_replies.py --dry-run` lists what is waiting and claims nothing.

## Rules

Code enforces these. Each proof is a test name in [ig-relay.test.ts](../../server/routes/ig-relay.test.ts), or in the relay's own `test_ig_openlevel_replies.py`.

| # | Rule | Proof |
|---|---|---|
| 1 | Only a person's Send queues a reply. The agents login, the assistant, an approved draft and automations cannot | `an em dash, a photo, an over-long reply and the agents login are refused`, `the assistant and the shared send path still refuse Instagram` |
| 2 | Only the agents login lists, claims or reports, and only in a location it belongs to | `only the agents login can list, claim or report` |
| 3 | A reply is claimed once, so it can be sent at most once; a repeat Send press saves it once | `claims once`, `the reply waits as queued, a repeat press saves it once` |
| 4 | A result changes only a reply still being sent, so a person's answer is never overwritten | `a failed or unconfirmed send keeps its reason` |
| 5 | A failed or unconfirmed send keeps its plain reason and is never sent again by itself; unconfirmed asks a person to check | `a failed or unconfirmed send keeps its reason`, relay: `maybe sent is reported uncertain and never retried` |
| 6 | A reply is shown once. It takes Beeper's message id when reported, the import matches Beeper's copy to it by its text, and a copy the import saved first is replaced by the reply | `claims once, then a sent result shows it sent`, `Beeper copy imported before the report`, `a Beeper copy the import saved as its own row is replaced`, `an unconfirmed reply that Beeper later shows takes its id` |
| 7 | A person can cancel a reply until the relay takes it; the agents login cannot | `a person can cancel a reply until the relay takes it`, `the agents login cannot cancel` |
| 8 | No em dash and no photos; at most 1000 characters | `an em dash, a photo, an over-long reply and the agents login are refused` |
| 9 | A queued, cancelled or failed reply never closes the thread when the import runs | `a queued, cancelled or failed reply does not close the thread` |

## The relay's own rules (feedlock `_tools`)

- It sends only what a person queued. It never writes text of its own.
- At most 3 sends a run, 45 seconds apart, and only one run at a time (a lock file; a lock older than 30 minutes was left by a crash).
- A refusal by `ig_beeper` (for example the last message in the chat is already ours, or the same text was already sent there) fails that reply in plain words and the run goes on. Nothing was sent.
- It stops the run after a reply Instagram or Beeper did not take, so a limited account is not hit again and again.
- When Beeper shows Instagram refused or may have refused the message, it reports the reason in plain words and never retries. "Instagram may be limiting messages from this account" is said only when Beeper shows Instagram's "unexpected error".
- A reply that waited more than a day is failed, never sent late.
- A write-back that fails is kept in a local file and sent again on the next run, so a sent reply is never left as `sending`.

## Rollback

Code: `deploy/deploy.sh --rollback <TS>`.
Replies still waiting at that time would never be sent, so mark them first:
`UPDATE messages SET status='failed', delivery_error='Instagram replies from OpenLevel were turned off.' WHERE status='queued';`
The relay half: run the 5-minute job without `--send-queued`.
