-- Up Migration
-- One row per API key. Only a SHA-256 hash of the key is stored; the plain key
-- is shown once when it is created (scripts/create-api-key.ts).
CREATE TABLE api_keys (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  key_prefix  text NOT NULL,                 -- first characters, to recognise a key in logs and lists
  key_hash    bytea NOT NULL UNIQUE,         -- sha256(key)
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at  timestamptz
);

-- Down Migration
DROP TABLE api_keys;
