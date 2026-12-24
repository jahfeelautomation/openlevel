-- Instagram and Messenger in the inbox (workflows/social-inbox/CONTEXT.md). Adds tables only; nothing existing changes.
-- The Page's access token and the Pages waiting to be picked are stored encrypted, never in the clear.
CREATE TABLE IF NOT EXISTS meta_connections (
  location_id   text PRIMARY KEY REFERENCES locations(id) ON DELETE CASCADE,
  page_id       text NOT NULL UNIQUE,
  page_name     text,
  ig_id         text UNIQUE,
  ig_username   text,
  token         text NOT NULL,
  problem       text CHECK (problem IN ('signin','permission','not_signed_up','token')),
  checked_at    timestamptz,
  last_event_at timestamptz,
  connected_by  text REFERENCES operators(id) ON DELETE SET NULL,
  connected_at  timestamptz NOT NULL DEFAULT now()
);
-- More than one Page came back from the sign-in: an owner picks one before this expires.
CREATE TABLE IF NOT EXISTS meta_page_choices (
  location_id text PRIMARY KEY REFERENCES locations(id) ON DELETE CASCADE,
  pages       text NOT NULL,
  expires_at  timestamptz NOT NULL
);
-- Who Meta says is writing. The contact they are linked to is the conversation's contact_id, and only that.
CREATE TABLE IF NOT EXISTS meta_people (
  conversation_id text PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  location_id     text NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  channel         text NOT NULL CHECK (channel IN ('instagram','messenger')),
  account_id      text NOT NULL,
  person_id       text NOT NULL,
  handle          text,
  name            text,
  lookups         integer NOT NULL DEFAULT 0,
  next_lookup_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (location_id, channel, account_id, person_id)
);
