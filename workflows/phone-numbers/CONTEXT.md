# Phone numbers: list, assign, buy and port a location's numbers

One job: keep OpenLevel's record of a location's phone numbers, say which team member each belongs to, and run the
flows to buy a number, point it at OpenLevel, and move one in from another carrier. The numbers live in the location's
own Twilio account. Part of [the phone plan](../../docs/phone/PLAN.md).

## Inputs

- This run: one request from an owner
- Every run: the location's Numbers switch (`settings.phone.numbers`), its Twilio keys by name, its own numbers and
  port requests

Do not load: other locations' numbers or requests. The carrier PIN and account number are used for one request and
never saved or logged.

To change this workflow, start with [phone-numbers.ts](../../server/routes/phone-numbers.ts),
[twilio-numbers.ts](../../server/lib/twilio-numbers.ts) and the `phone_numbers` and `port_requests` tables in
[schema.sql](../../db/schema.sql).

## Steps

| Step | Code | AI | Person |
|---|---|---|---|
| 1. Turn on | The Numbers switch starts off. Only an owner turns it on | None | An owner switches Numbers on for the location |
| 2. See and sync | Anyone on the location can read the list. An owner's Sync copies the account's own numbers in (read-only at Twilio) | None | Syncs |
| 3. Search | Lists available numbers by area code. Free, buys nothing | None | Searches |
| 4. Buy | Spends money. Refused unless an owner, Numbers is on, and the exact text `BUY <number>` is sent. Records the number once | None | Types the confirmation |
| 5. Assign | Names a number and assigns it to someone on this location's team. Local only | None | An owner assigns |
| 6. Connect | Points the number's calls and texts at this location's OpenLevel URLs. Changes a live number, so it needs `CONNECT <number>` | None | Types the confirmation |
| 7. Port in | A draft records the numbers, the name on the carrier account, and who to email. Submit sends it to Twilio, needs `SUBMIT PORT`, a draft, and the carrier account number and PIN, which are not saved. A person then records what the carrier says | None | Fills the draft, submits, tracks |

## Rules

Code enforces these. Each proof is a test name in [phone-numbers.test.ts](../../server/routes/phone-numbers.test.ts).

| # | Rule | Proof |
|---|---|---|
| 1 | With Numbers off, every action that calls Twilio is refused and Twilio is not called. The list, port drafts, port notes and assigning a number are local and need only an owner | `with the Numbers switch off, every action is refused` |
| 2 | Only an owner changes anything. The agents login and other team members cannot | `the agents login and other non-owners cannot change anything` |
| 3 | Sync copies the account's numbers once each | `sync copies the account numbers into the list once` |
| 4 | Searching buys nothing | `searching available numbers passes the filters and buys nothing` |
| 5 | A buy needs the exact confirmation, records one number, and the same number cannot be bought twice. A Twilio refusal records nothing | `buying needs the exact confirmation text`, `a confirmed buy records the number once`, `a Twilio refusal when buying records nothing` |
| 6 | A number is assigned only to someone on this location's team | `a number is assigned to a person on the location team` |
| 7 | Connecting needs its exact confirmation and a synced number, and points only at this location's URLs | `connecting a number needs its exact confirmation` |
| 8 | A port draft calls nothing. A submit needs `SUBMIT PORT` and a draft, is claimed before Twilio is called so it cannot run twice, and never saves the account number or PIN. A refusal that proves nothing started returns it to a draft; a timeout or 5xx leaves it submitted for a person to check, and it is never resubmitted | `a port draft is saved without calling Twilio`, `a port Twilio refuses goes back to a draft`, `only a refusal that proves nothing started` |
| 9 | A submitted port is tracked by a person recording what the carrier said. A draft cannot be | `a submitted port is tracked by a person` |
| 10 | The Twilio client sends the documented requests with the account's own token and never puts it in an error | `the Twilio client sends the documented requests` |

## Needs Bryan (never done by this work)

Everything with a confirmation: buying a number (Twilio charges for it), connecting a live number, and submitting a
port. The port request body follows Twilio's Porting API as documented but has not been proven against a real port:
the first real one must be checked by a person.
