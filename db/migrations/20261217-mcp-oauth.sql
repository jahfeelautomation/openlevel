-- Hosted MCP connector (Claude / ChatGPT) sign-in: OAuth clients, one-time codes, and tokens.
-- Tokens and codes are stored only as SHA-256 hashes. Deleting a row cuts that connection off.
CREATE TABLE IF NOT EXISTS oauth_clients (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  redirect_uris text[] NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash      text PRIMARY KEY,
  client_id      text NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  operator_id    text NOT NULL REFERENCES operators(id) ON DELETE CASCADE,
  redirect_uri   text NOT NULL,
  code_challenge text NOT NULL,
  expires_at     timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_hash  text PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('access','refresh')),
  grant_id    text NOT NULL,
  client_id   text NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  operator_id text NOT NULL REFERENCES operators(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS oauth_tokens_by_grant ON oauth_tokens(grant_id);
CREATE INDEX IF NOT EXISTS oauth_tokens_by_operator ON oauth_tokens(operator_id);
