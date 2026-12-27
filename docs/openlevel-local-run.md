# How the local demo works

The setup steps are in the [README](../README.md#getting-started). This page explains what runs when you follow them.

## What is real and what is a stand-in

- **Database:** `server/dev-server.ts` starts Postgres in memory with PGlite and applies `db/schema.sql`, the same schema file used for a real Postgres.
- **Demo data:** `db/seed.ts` adds one made-up business with contacts, conversations, deals, calendars and automations. It does nothing if a location already exists.
- **AI replies:** the demo server returns a canned reply, so you do not need an API key.
- **Chatwoot:** the demo server uses a fake sender. Replies are saved in the demo, and no customer gets them. To try a failed send, put `[refused]` in a reply (the provider says no) or `[no answer]` (the provider never replies, so the result is unknown after 15 seconds).
- **Campaigns:** the same fake sender stands in for email and SMS, so nothing is sent. `[refused]` and `[no answer]` work in the message too. To get mixed results, put `{{first_name}}` in the message and use one of those markers as a contact's first name.
- **Site stats:** the demo server returns made-up website numbers for one demo website. Pick it on the Site stats page. A real install reads them from Umami, see [site-stats.md](site-stats.md).
- **Automations:** these run inside the demo server. SMS and email steps are written to the contact's timeline, not delivered.

Other integrations are not replaced with stand-ins. Do not add real keys or accounts to the demo.

The demo data is in memory. Restart `npm run dev:local` to start again with fresh data.
To keep your data, follow "Running against a real Postgres" in the README.

## Where to look first

1. **Conversations:** open a thread and select "Draft from agent". The AI reply appears above the message box. Edit it, then approve or reject it. It is not sent until you approve it. The rules are in [the reply approval contract](../workflows/reply-approval/CONTEXT.md).
2. **Contacts:** open a contact to see their notes, tasks and timeline.
3. **Opportunities:** see the deals on the Cash Offer Pipeline.
4. **Marketing:** select Send on the draft campaign. Its row then shows how many messages were sent, skipped, failed or not confirmed. If any were not sent or not confirmed, select "Show details" to see why. The rules are in [the campaign contract](../workflows/campaign-send/CONTEXT.md).
5. **Calendars and Automations:** see the demo appointments, and the earlier runs of the "New lead welcome" automation.

To have an AI agent make changes you can check in the app, follow [Try it with an agent](../README.md#try-it-with-an-agent).
