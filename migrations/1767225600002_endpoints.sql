-- Up Migration
CREATE TABLE endpoints (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  url                text NOT NULL,
  description        text,
  event_types        text[] NOT NULL CHECK (cardinality(event_types) > 0),
  status             text NOT NULL DEFAULT 'active'
                       CHECK (status IN ('active', 'paused', 'disabled')),
  -- Signing secrets are encrypted at rest (AES-256-GCM, key from the environment).
  -- previous_* keeps the old secret signing alongside the new one after a rotation.
  secret_ciphertext           text NOT NULL,
  previous_secret_ciphertext  text,
  previous_secret_expires_at  timestamptz,
  rate_limit_per_sec integer NOT NULL DEFAULT 10 CHECK (rate_limit_per_sec > 0),
  max_in_flight      integer NOT NULL DEFAULT 5  CHECK (max_in_flight > 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz                    -- soft delete keeps delivery history
);

-- Fan-out lookup in week 2: "active endpoints subscribed to this event type".
CREATE INDEX endpoints_event_types_gin ON endpoints USING gin (event_types)
  WHERE deleted_at IS NULL;
-- Keyset pagination for GET /v1/endpoints.
CREATE INDEX endpoints_created_at_id ON endpoints (created_at DESC, id DESC)
  WHERE deleted_at IS NULL;

-- Down Migration
DROP TABLE endpoints;
