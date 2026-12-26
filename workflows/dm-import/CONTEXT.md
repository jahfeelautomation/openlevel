# DM import

Copies a direct-message thread read somewhere else (Beeper on one computer) into the matching contact's conversation, so the thread shows on the contact timeline and in Conversations.

`POST /api/loc/:loc/conversations/import` with `{ contactId, channel: "instagram", threadId, messages: [{ id, direction, body, at }] }`.

1. It only saves history. It never sends, drafts, starts an automation, texts or notifies anyone.
2. The conversation uses provider `meta`, so replying from OpenLevel is refused ("reply in the Instagram app").
3. A message is saved once per `id`. A repeat run saves nothing new.
4. A new thread is open only when the customer wrote last. When new messages arrive, the thread is open if the newest is the customer's, closed if it is ours.
5. The contact must already exist in the location. Matching a person to a contact is the caller's job.
