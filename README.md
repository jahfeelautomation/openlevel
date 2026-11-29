# OpenLevel

**The Open-Source, AI-First Alternative to GoHighLevel**

OpenLevel is a lightweight, modern web app and CRM designed specifically to be driven by AI agents. Instead of fighting with legacy interfaces and massive SaaS subscriptions, OpenLevel gives you the core CRM engine (contacts, pipelines, locations, custom fields) on a modern stack that is actually a joy to use and infinitely customizable.

## Demo

![Watch the Demo](docs/assets/demo_video.gif)

## Screenshots

### Dashboard
![Dashboard](docs/assets/01_dashboard.jpg)

### Contacts & CRM
![Contacts](docs/assets/02_contacts.jpg)

### Calendars (Month View)
![Calendars](docs/assets/03_calendars.jpg)

### Automations
![Automations](docs/assets/04_automations.jpg)

## Why OpenLevel?
If you've ever wanted to build your own "Done-For-You" Ops agency without paying massive white-labeling fees to proprietary software companies, OpenLevel is your starting point. It provides the core plumbing you need to run high-ticket bespoke automation services for your clients.

We use a "One API, Two Clients" pattern:
- `server/` - The backend API (Hono, SQLite/Postgres, Drizzle ORM).
- `src/` - The web application SPA (Vite, React, Tailwind).
- `openconnector/` - The mobile application (Expo, React Native, NativeWind).

* **Multi-Tenant:** Built for agencies. Manage multiple locations/clients easily.
* **Modern Stack:** Built on React, Tailwind, and Hono.
* **AI-First:** Native routing for AI Agents (Anthropic, OpenAI) to take actions on behalf of your clients.

## Getting Started

You need [Node.js](https://nodejs.org/) 22 or newer. No database, Docker or API key is needed to try it locally.

1. Clone the repository and install:
    ```bash
    git clone https://github.com/jahfeelautomation/openlevel.git
    cd openlevel
    npm ci
    ```
2. Start the API in one terminal. It runs an in-memory Postgres (PGlite), loads demo data, and stubs the AI and messaging calls so everything works offline:
    ```bash
    npm run dev:local
    ```
3. Start the web app in a second terminal:
    ```bash
    npm run dev
    ```
4. Open http://localhost:5273 and sign in with `admin@acmecorp.com` / `openlevel`.

Demo data resets every time the API restarts.

### Running against a real Postgres

Copy `.env.example` to `.env` and fill it in (`DATABASE_URL`, `SESSION_SECRET`, and the optional Chatwoot and Anthropic keys). Then:

```bash
npm run migrate      # create the schema
npm run seed         # optional: load the demo tenant
npm run dev:server   # API on :8790 with the real integrations
npm run dev          # web app on :5273
```

Change the demo password before putting anything online.

### Running the Mobile App (OpenConnector)

The mobile app talks to the same API, so start `npm run dev:local` first.

```bash
cd openconnector
npm ci
npm start            # then press a for Android, i for iOS, or w for web
```

On the Android emulator the app reaches your computer's API at `10.0.2.2:8790` automatically.

### Checks

```bash
npm run typecheck
npm test
npm run build
```

## Let an AI agent work your CRM (MCP)

`mcp/` is a small MCP server that lets an AI agent (Claude Code, Codex, or any MCP client) work OpenLevel as one operator.
It can find and add contacts, add notes, tags, tasks and custom field values, and build pipelines and move deals through them.
It cannot delete or archive anything and it cannot send a message: those tools do not exist in it.

1. Make an operator for the agent and give it only the locations it should see.
   The agent gets exactly the access that operator has, so a location it is not given answers 403.
2. Put that operator's password alone in a file only you can read.
3. Install and register it:

```bash
cd mcp && npm install
claude mcp add openlevel   -e OPENLEVEL_URL=https://your-openlevel.example.com   -e OPENLEVEL_EMAIL=agent@example.com   -e OPENLEVEL_PASSWORD_FILE=/path/to/password   -- node /path/to/openlevel/mcp/server.mjs
```

The password is read from the file at each login and kept out of the environment, tool arguments and logs.
Sessions last 8 hours and the server logs in again by itself when one runs out.
Run its tests with `npm test` inside `mcp/`.

## License
MIT

---

Built by Bryan Alva. Need an AI agent for your business? [jahfeel.ai](https://jahfeel.ai)
