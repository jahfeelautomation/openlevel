# DM import

Copies a direct-message thread read somewhere else (Beeper on one computer) into the matching contact's conversation, so the thread shows on the contact timeline and in Conversations.

`POST /api/loc/:loc/conversations/import` with `{ contactId, channel: "instagram" | "sms", threadId, messages: [{ id, direction, body, at }] }`.

1. It only saves history. It never sends, drafts, starts an automation, texts or notifies anyone.
2. The conversation uses provider `meta`. A person's reply from OpenLevel is not sent by OpenLevel: it waits as `queued` for the relay on the computer that reads Beeper ([ig-reply-relay](../ig-reply-relay/CONTEXT.md)). A message the relay sent comes back on the next import and is matched to that reply (by Beeper id, or by its text before the id is known), so it is not shown twice. A queued, cancelled or failed reply does not change the thread's open or closed state.
3. A message is saved once per `id`. A repeat run saves nothing new.
4. A new thread is open only when the customer wrote last. When new messages arrive, the thread is open if the newest is the customer's, closed if it is ours.
5. The contact must already exist in the location. Matching a person to a contact is the caller's job.

6. `channel: "sms"` is a Google Voice text thread read through Beeper (`sms_to_openlevel.py`). It is history only, same provider `meta` and the same rules 1 to 5, but it never gets a reply box: the web and mobile screens show "Reply from Beeper for now", the send route answers 409, no draft is made, and the Twilio text helpers (`latestText`, start a text) never pick it. It is labelled "Google Voice text". Its contact is created with `quiet: true` on `POST /contacts`, which skips the "New contact created" automation and the new-lead alert.
