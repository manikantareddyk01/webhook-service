# Webhook delivery service

A webhook delivery service in TypeScript, Fastify and PostgreSQL: register endpoints, publish events,
and deliver each event to every subscribed endpoint at least once, with signed payloads, retries and
replayable dead letters. PostgreSQL is the queue (`FOR UPDATE SKIP LOCKED`), so publishing an event
and queueing its deliveries happen in one transaction.

> Status: **week 1 of 9 (foundations)**. Endpoint CRUD, API-key auth, the full schema, tests and CI.
> Publishing events starts in week 2, the delivery worker in week 3.

## Run it

You need Docker, and Node 22 for the local scripts.

```bash
cp .env.example .env
# put a key in .env:  SECRET_ENCRYPTION_KEY=$(openssl rand -base64 32)
docker compose up --build            # Postgres, migrations, then the API on :3000
docker compose exec api node dist/cli/create-api-key.js "my laptop"   # prints a key once
```

Try it:

```bash
KEY=whk_...   # the key printed above

curl -s localhost:3000/v1/endpoints -H "Authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  -d '{"url":"https://example.com/hooks","event_types":["order.created"]}'
# 201 with the endpoint and its signing secret (whsec_...), shown only this once

curl -s localhost:3000/v1/endpoints -H "Authorization: Bearer $KEY"
```

Working without Docker for the API (Postgres still from Compose):

```bash
npm install
docker compose up -d postgres
npm run migrate:up
npm run api-key:create -- "my laptop"
npm run dev
```

## Tests

```bash
npm test          # Vitest; Testcontainers starts a throwaway Postgres in Docker
npm run lint
npm run typecheck
```

CI (`.github/workflows/ci.yml`) runs lint, typecheck, tests against real Postgres and the build on every
push, and checks that the Docker image builds.

## API so far

All routes are under `/v1` and need `Authorization: Bearer <api key>`. Errors look like
`{ "error": { "code": "...", "message": "..." } }`.

| Method and path | What it does |
| --- | --- |
| `POST /v1/endpoints` | Register an endpoint (`url`, `event_types`, optional `description`, `rate_limit_per_sec`, `max_in_flight`). Returns the signing secret once. |
| `GET /v1/endpoints` | Newest first. `?limit=` (1 to 100), `?cursor=` from `next_cursor`, `?status=` |
| `GET /v1/endpoints/:id` | One endpoint. The secret is never returned again. |
| `PATCH /v1/endpoints/:id` | Change any of `url`, `event_types`, `description`, limits, `status` (`active` or `paused`). |
| `DELETE /v1/endpoints/:id` | Soft delete. Pending deliveries are cancelled; history is kept. |
| `GET /healthz` | Liveness, no key needed. |

Status codes: `400` invalid request, `401` missing or bad key, `404` not found, `422` unsafe URL.

## Design notes (week 1)

- **API keys** are random 32-byte tokens (`whk_...`). Only their SHA-256 hash is stored, and requests
  are matched by looking the hash up in a unique index, so the plain key never sits in the database.
  A fast hash is fine here because the key is random, not a password a person chose.
- **Signing secrets** (`whsec_` + 24 random bytes, as in the Standard Webhooks spec) are encrypted at
  rest with AES-256-GCM using `SECRET_ENCRYPTION_KEY`. The stored form has a version prefix (`v1.`)
  so the scheme can change later. `previous_secret_*` columns are ready for secret rotation.
- **SSRF check**: endpoint URLs must be `https` and every address their host resolves to must be
  public. Loopback, private ranges, link-local (including the cloud metadata address
  169.254.169.254), carrier-grade NAT, multicast and IPv4-mapped IPv6 forms of all of these are
  rejected. A host with one public and one private record is rejected too. The worker will repeat
  the check at send time, because DNS can change after an endpoint is registered.
  `ALLOW_HTTP_ENDPOINTS` and `ALLOW_PRIVATE_ENDPOINTS` relax this for local development only and
  are refused when `NODE_ENV=production`.
- **Pagination** is keyset (`(created_at, id) < cursor row`), not `OFFSET`, so pages never skip or
  repeat rows while new endpoints are being added.
- **Deletes are soft** so that delivery history survives; the `deliveries.status` check also allows
  `cancelled` for that reason.

## Schema

Migrations are plain SQL in `migrations/` (node-pg-migrate).

- `api_keys`: name, prefix, SHA-256 hash, last used, revoked
- `endpoints`: URL, event types, status, encrypted secret(s), rate limit, in-flight cap
- `events`: type, JSONB payload, optional unique idempotency key
- `deliveries`: the queue. Status, attempt count, `next_attempt_at`, lease (`locked_until`), last error;
  indexed on `(status, next_attempt_at)` for the claim query
- `delivery_attempts`: one row per attempt with status code, duration, the first 1 KB of the response

## Layout

```
src/
  app.ts            Fastify app: error format, auth scope, routes
  server.ts         entry point, graceful shutdown
  auth.ts           Bearer API-key hook
  routes/endpoints.ts
  lib/url-check.ts  SSRF protection
  lib/crypto.ts     API keys, signing secrets, AES-GCM
  cli/create-api-key.ts
migrations/         SQL migrations
test/               Vitest + Testcontainers
```

## Next

Week 2: `POST /v1/events` with single-transaction fan-out and `Idempotency-Key` handling, including two
identical requests racing.
