-- Up Migration
CREATE TABLE events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type             text NOT NULL,
  payload          jsonb NOT NULL,
  idempotency_key  text UNIQUE,      -- NULLs do not collide, so the key stays optional
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX events_type_created_at ON events (type, created_at DESC);

-- Down Migration
DROP TABLE events;
