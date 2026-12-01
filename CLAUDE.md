# CLAUDE.md — Open Level

Start with [AGENTS.md](AGENTS.md) to find the contract for the workflow you are changing.

## Source of Truth
This repo is the source of truth: the code, `README.md`, and `openconnector/CLAUDE.md` for the mobile app.

## Architecture & Routing
This project consists of two main clients that connect to a single backend API (mimicking GoHighLevel).

| Component | Path | Description |
|-----------|------|-------------|
| **Web App** | `src/` | React/Vite front-end for agencies/admins (GoHighLevel equivalent). |
| **Mobile App** | `openconnector/` | Expo/React Native app for users on the go (LeadConnector equivalent). See `openconnector/CLAUDE.md`. |
| **Backend API** | `server/` | Node/Hono API backend and database (shared). |

## Rules
- Run `npm run typecheck`, `npm test` and `npm run build` before committing.
- Keep both clients working against the one API when the API changes.
