# OpenLevel

[![License: MIT](https://img.shields.io/github/license/jahfeelautomation/openlevel)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/jahfeelautomation/openlevel)](https://github.com/jahfeelautomation/openlevel/releases)
[![Last commit](https://img.shields.io/github/last-commit/jahfeelautomation/openlevel/master)](https://github.com/jahfeelautomation/openlevel/commits/master)
[![Discussions](https://img.shields.io/github/discussions/jahfeelautomation/openlevel)](https://github.com/jahfeelautomation/openlevel/discussions)

**The open source CRM your AI agent can work.**

OpenLevel is for people who run follow-up for one or more service businesses and want an AI agent to do the CRM data entry.
Tell your agent what happened. It adds the contact, writes the note, sets the follow-up task and moves the deal. You open OpenLevel and check the work.

You host it, you can change any part of it, and it is an open source alternative to GoHighLevel.

[Try it with an agent](#try-it-with-an-agent) on made-up data, on your own computer.

**Status:** actively developed. See the [CHANGELOG](CHANGELOG.md) and [Releases](https://github.com/jahfeelautomation/openlevel/releases) for what changed and when. Latest release: v0.6.1.

### Recent updates
- **v0.6.1 (Jan 2027):** the assistant keeps legal texting hours, automations no longer wait in a queue, and only an owner can let the assistant reply by itself.
- **v0.6.0 (Jan 2027):** reply to Instagram threads from Conversations, import Google Voice texts as history, and an All sites tab on Site stats.
- **v0.5.0 (Dec 2026):** one OpenLevel phone app with alerts, AI follow-up and calling, plus the Instagram and Messenger inbox and the Site stats page.
- **v0.4.0 (Dec 2026):** sign in with Google, a hosted MCP connector with no saved password, and a text to the owner for each new website lead.
- **v0.3.0 (Dec 2026):** scripted deploys with automatic rollback, and phone calling and texting built in parts, off by default.
- **v0.2.0 (Dec 2026):** automation texts and emails that really send behind an owner-only switch, saved contact lists, opt-outs and a new design.

## Demo

[![Claude uses the OpenLevel MCP server to add a contact, a note and a task, and to move a deal. Each change then shows in the app.](docs/assets/openlevel-demo.gif)](https://github.com/jahfeelautomation/openlevel/raw/master/docs/assets/openlevel-demo.mp4)

A real Claude run on made-up demo data, sped up with details shortened. Click it to download the full-quality video (38 seconds, no sound, 1.5 MB).

## Screenshots

These show the app a person uses, with the same demo data.

### Conversations
![Conversations inbox with a Sam Smith thread open](docs/assets/conversations.jpg)

### Deals
![Deals board with the 482 Oakland Ave deal in Contacted](docs/assets/deals.jpg)

### Calendar
![Calendar agenda with the next booking](docs/assets/calendar.jpg)

### Automations
![The New lead welcome automation in the workflow builder, with its recent runs](docs/assets/automations.jpg)

## What is in it

One API with two clients:
- `server/` is the API (Hono and Postgres).
- `src/` is the web app (Vite, React and Tailwind).
- `mobile/` is the mobile app (Expo, React Native and NativeWind).

An MCP server in `mcp/` lets an AI agent use the same API, with its own login.

Each business is its own location. Every signed-in location route (`/api/loc/...`) checks that the operator has access to that location.

## Getting Started

You need [Node.js](https://nodejs.org/) 22 or newer. No database, Docker or API key is needed to try it locally.

1. Clone the repository and install:
    ```bash
    git clone https://github.com/jahfeelautomation/openlevel.git
    cd openlevel
    npm ci
    ```
2. Start the API in one terminal. It runs an in-memory Postgres (PGlite), loads demo data, and uses stand-ins for the AI, Chatwoot and campaign messages ([how the demo works](docs/openlevel-local-run.md)):
    ```bash
    npm run dev:local
    ```
3. Start the web app in a second terminal:
    ```bash
    npm run dev
    ```
4. Open http://localhost:5273 and sign in with `admin@acmecorp.com` / `openlevel`.

Demo data resets every time the API restarts.

## Try it with an agent

This uses the made-up demo data on your own computer. Keep both terminals from Getting Started running.

1. In a third terminal, from the `openlevel` folder, install the MCP server and save the published demo password to a file outside the repo:
    ```bash
    npm install --prefix mcp
    node -e "require('fs').writeFileSync(require('path').join(require('os').homedir(),'openlevel-demo-password.txt'),'openlevel')"
    ```
2. Connect it to your agent. For Claude Code, replace both full paths:
    ```bash
    claude mcp add openlevel-demo -e OPENLEVEL_URL=http://localhost:8790 -e OPENLEVEL_EMAIL=admin@acmecorp.com -e OPENLEVEL_PASSWORD_FILE=/full/path/to/openlevel-demo-password.txt -- node /full/path/to/openlevel/mcp/server.mjs
    ```
    Any other MCP client needs the same command (`node` and the path to `server.mjs`) and the same three settings.
3. Start a new agent session in that folder and paste this:

    > Use the openlevel-demo tools. Riley Carter (riley@example.com, 404-555-0119) called. Riley co-owns 482 Oakland Ave with Sam Smith and wants an offer this week. Add Riley as a contact. Add a note with what Riley said. Add a task to call Riley back tomorrow. Move the 482 Oakland Ave deal to Contacted and keep Sam as its contact. Then list what you changed.

**It worked if**, in the web app:
- Contacts has one Riley Carter, with the email, phone number, the note and a call back task due tomorrow.
- 482 Oakland Ave is in Contacted, still open, with the same value and Sam Smith still linked.
- Nothing else changed, and the agent's list matches what you see.

**It did not work if** there are two Riley Carters, another deal moved, or the agent says it did something you cannot find in the app.
When that happens, trust the app and not the agent's summary. Restart the API to reset the demo data.

## What the agent can and cannot do

| | |
|---|---|
| **Can read** | Locations its operator can access, and their contacts, notes, tasks, pipelines and deals |
| **Can add or edit** | Contacts (add only), notes (add only), tasks, tags, custom field values, pipelines (add only) and deals |
| **Has no tool for** | Deleting or archiving records, or sending messages |

- Taking off a tag and clearing a custom field count as edits, so the agent can do both.
- A deal update changes one kind of thing at a time: the stage, the status, or the details. The MCP server refuses a mixed update before anything changes.
- Creating a deal can start an automation you have turned on for new deals. Automation text and email steps can really send, but only when an owner turns on automation sending for that location. It is off by default, and while it is off those steps are only written to the contact's timeline. Texts go out on the location's own Twilio number and stop for a contact who has texted STOP and are held to texting hours (8am to 9pm in the contact's state). The agent itself still has no send tool.
- These limits are for the MCP server. OpenLevel itself can send messages, for example when you reply in Conversations or send a campaign with a sender connected.

The tests in `mcp/server.test.mjs` call every tool and check that none of them calls a delete, archive or send route. The one exception is the route that takes a tag off a contact.

## Where your data goes

- **Your records** are in the Postgres database you connect. With `npm run dev:local` they are in memory and are gone when the API stops.
- **How long they are kept** is up to you. OpenLevel has no scheduled cleanup of CRM records, and archiving a contact does not erase it.
- **Who can reach them:** operators you give access to, and anyone with access to your server or database. Location access is checked in the API. There are no Postgres row-level security rules, so keep database access private.
- **Without an operator login:** pages you share, such as forms, booking pages, proposals, courses and communities, use public routes that need no operator login. Treat what you put on them as something anyone with the link could see. Connected services use webhooks. The optional `/federation` routes are off unless you set `FEDERATION_SERVICE_TOKEN`. Whoever holds that token picks the location, so treat it like a master key.
- **Your own agent** runs wherever you run it. What its tools return goes to the AI provider that agent uses, under your account with them.
- **OpenLevel's built-in AI** (reply drafts and the assistant) is separate from your own agent. It sends what it needs to Anthropic, with a key you set for each business. Automatic replies are saved as drafts for your approval by default. If you change a location to autonomous replies, its AI can change records and try to send replies without approval.
- **`npm run dev:local`** uses a canned AI reply and fake senders for Chatwoot and campaigns. Your own agent in the test above is still real, so use only the demo data.
- **Anything else you connect**, such as Chatwoot, an email or SMS sender, social accounts or payments, gets the data it needs to do its job.

### Running against a real Postgres

Copy `.env.example` to `.env` and fill it in (`DATABASE_URL`, `SESSION_SECRET`, `CHATWOOT_WEBHOOK_SECRET`, and an optional Anthropic key for each business). Then:

```bash
npm run migrate      # create the schema
npm run seed         # optional: load the demo tenant
npm run dev:server   # API on :8790 with the real integrations
npm run dev          # web app on :5273
```

Change the demo password before putting anything online.

Website visit numbers on the Site stats page are optional. They come from a self-hosted Umami database: see [docs/site-stats.md](docs/site-stats.md).

### Running the Mobile App (OpenLevel)

The mobile app talks to the live server unless `EXPO_PUBLIC_API_URL` says otherwise. For local work start
`npm run dev:local` first and point the app at it.

```bash
cd mobile
npm ci
EXPO_PUBLIC_API_URL=http://localhost:8790 npm start   # then press a for Android, i for iOS, or w for web
```

On the Android emulator use `http://10.0.2.2:8790` instead.

`npm start` without that setting uses real customer data.

### Checks

```bash
npm run typecheck
npm test
npm run build
```

## Connect an agent to your own OpenLevel

Do this after the local test above works.

1. Make an operator for the agent and give it only the locations it should see.
   The agent gets exactly the access that operator has, so a location it is not given answers 403.
2. Put that operator's password alone in a file only you can read.
3. Register the server with your own address, login and full paths:

```bash
claude mcp add openlevel -e OPENLEVEL_URL=https://your-openlevel.example.com -e OPENLEVEL_EMAIL=agent@example.com -e OPENLEVEL_PASSWORD_FILE=/full/path/to/password -- node /full/path/to/openlevel/mcp/server.mjs
```

The password is read from the file at each login and kept out of the environment, tool arguments and logs.
Sessions last 8 hours and the server logs in again by itself when one runs out.
Run its tests with `npm test` inside `mcp/`.

## How OpenLevel compares

OpenLevel learns first from the AI CRMs, [Lightfield](https://lightfield.com/), [Attio](https://attio.com/) and [folk](https://www.folk.app/), and then from [GoHighLevel](https://www.gohighlevel.com/).
All four are hosted, commercial products.
OpenLevel is a small, pre-1.0 project, so any release can change how things work.

Where OpenLevel is different:
- The code is open source under the MIT license. You can read it, host it yourself and change any part of it.
- Your records live in the Postgres database you run. [Where your data goes](#where-your-data-goes) lists what connected services and AI providers receive.
- An AI agent works it through the MCP server in `mcp/`, with its own operator login that only sees the locations you give it.
- Features that send messages or touch outside accounts ship off by default.

If you want a polished hosted CRM today, those products are good choices.
If you want to own the code and the data and let your own agent do the CRM work, try OpenLevel.

## Roadmap

This is the direction, not a promise, and the order can change.
Tell us what matters to you in [Discussions](https://github.com/jahfeelautomation/openlevel/discussions).

- **Learning from Lightfield:** keep each contact's record up to date from the conversations OpenLevel can see, so less depends on someone typing notes. Lightfield describes doing this from every email, meeting and call.
- **Learning from Attio and folk:** short summaries of a contact or deal, and more that an agent can do in one step through MCP. Both publish changelogs showing this kind of work ([Attio](https://attio.com/changelog), [folk](https://www.folk.app/changelog)).
- **Learning from GoHighLevel:** more automation triggers and actions, and the rest of its everyday feature list, written as original code.
- **Every release:** a dated entry in the [CHANGELOG](CHANGELOG.md) and a GitHub release.

## License
MIT

---

Built by Bryan Alva. Need an AI agent for your business? [jahfeel.ai](https://jahfeel.ai)
