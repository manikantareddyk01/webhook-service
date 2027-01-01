-- Up Migration
-- This table is the queue. Workers claim due rows with FOR UPDATE SKIP LOCKED.
CREATE TABLE deliveries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id         uuid NOT NULL REFERENCES events (id),
  endpoint_id      uuid NOT NULL REFERENCES endpoints (id),
  status           text NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'in_flight', 'succeeded', 'dead', 'cancelled')),
  attempt_count    integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  locked_until     timestamptz,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, endpoint_id)
);

-- The claim query: WHERE status = 'pending' AND next_attempt_at <= now() ORDER BY next_attempt_at
CREATE INDEX deliveries_status_next_attempt_at ON deliveries (status, next_attempt_at);
-- Dead-letter view and per-endpoint lookups.
CREATE INDEX deliveries_endpoint_status ON deliveries (endpoint_id, status);

CREATE TABLE delivery_attempts (
  delivery_id      uuid NOT NULL REFERENCES deliveries (id),
  attempt_no       integer NOT NULL,
  started_at       timestamptz NOT NULL,
  duration_ms      integer,
  response_status  integer,
  response_body    text,             -- first 1 KB only
  error            text,
  PRIMARY KEY (delivery_id, attempt_no)
);

-- Down Migration
DROP TABLE delivery_attempts;
DROP TABLE deliveries;
