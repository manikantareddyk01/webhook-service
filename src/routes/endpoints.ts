import type { FastifyInstance } from 'fastify';
import type { Pool } from '../db.js';
import { withTransaction } from '../db.js';
import { encryptSecret, generateSigningSecret } from '../lib/crypto.js';
import { notFound } from '../lib/errors.js';
import { checkEndpointUrl, type UrlCheckOptions } from '../lib/url-check.js';

export interface EndpointRoutesOptions {
  pool: Pool;
  secretEncryptionKey: Buffer;
  urlCheck: UrlCheckOptions;
}

interface EndpointRow {
  id: string;
  url: string;
  description: string | null;
  event_types: string[];
  status: 'active' | 'paused' | 'disabled';
  rate_limit_per_sec: number;
  max_in_flight: number;
  created_at: Date;
  updated_at: Date;
}

// Columns returned to callers. The secret columns are never selected here.
const PUBLIC_COLUMNS = `id, url, description, event_types, status,
  rate_limit_per_sec, max_in_flight, created_at, updated_at`;

// ---- JSON schemas (Fastify validates requests with Ajv before the handler runs) ----

const eventType = { type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,100}$' } as const;
const eventTypes = { type: 'array', items: eventType, minItems: 1, maxItems: 100, uniqueItems: true } as const;
const description = { type: ['string', 'null'], maxLength: 500 } as const;
const rateLimit = { type: 'integer', minimum: 1, maximum: 1000 } as const;
const maxInFlight = { type: 'integer', minimum: 1, maximum: 100 } as const;
const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', format: 'uuid' } },
} as const;

const endpointResponse = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    url: { type: 'string' },
    description: { type: ['string', 'null'] },
    event_types: { type: 'array', items: { type: 'string' } },
    status: { type: 'string' },
    rate_limit_per_sec: { type: 'integer' },
    max_in_flight: { type: 'integer' },
    created_at: { type: 'string', format: 'date-time' },
    updated_at: { type: 'string', format: 'date-time' },
  },
} as const;

interface CreateBody {
  url: string;
  event_types: string[];
  description?: string | null;
  rate_limit_per_sec?: number;
  max_in_flight?: number;
}

interface UpdateBody {
  url?: string;
  event_types?: string[];
  description?: string | null;
  rate_limit_per_sec?: number;
  max_in_flight?: number;
  status?: 'active' | 'paused';
}

interface ListQuery {
  limit?: number;
  cursor?: string;
  status?: 'active' | 'paused' | 'disabled';
}

// eslint-disable-next-line @typescript-eslint/require-await -- Fastify expects plugins to be async functions
export async function endpointRoutes(app: FastifyInstance, opts: EndpointRoutesOptions): Promise<void> {
  const { pool, secretEncryptionKey, urlCheck } = opts;

  // POST /v1/endpoints: register an endpoint. The signing secret is returned once, here only.
  app.post<{ Body: CreateBody }>(
    '/endpoints',
    {
      schema: {
        body: {
          type: 'object',
          required: ['url', 'event_types'],
          additionalProperties: false,
          properties: {
            url: { type: 'string', minLength: 1 },
            event_types: eventTypes,
            description,
            rate_limit_per_sec: rateLimit,
            max_in_flight: maxInFlight,
          },
        },
        response: {
          201: { ...endpointResponse, properties: { ...endpointResponse.properties, secret: { type: 'string' } } },
        },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const url = await checkEndpointUrl(body.url, urlCheck);
      const secret = generateSigningSecret();

      const { rows } = await pool.query<EndpointRow>(
        `INSERT INTO endpoints (url, description, event_types, secret_ciphertext, rate_limit_per_sec, max_in_flight)
         VALUES ($1, $2, $3, $4, COALESCE($5, 10), COALESCE($6, 5))
         RETURNING ${PUBLIC_COLUMNS}`,
        [
          url,
          body.description ?? null,
          body.event_types,
          encryptSecret(secret, secretEncryptionKey),
          body.rate_limit_per_sec ?? null,
          body.max_in_flight ?? null,
        ],
      );
      return reply.code(201).send({ ...rows[0], secret });
    },
  );

  // GET /v1/endpoints: newest first, keyset pagination. next_cursor is the id of the last row.
  app.get<{ Querystring: ListQuery }>(
    '/endpoints',
    {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
            cursor: { type: 'string', format: 'uuid' },
            status: { type: 'string', enum: ['active', 'paused', 'disabled'] },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              data: { type: 'array', items: endpointResponse },
              next_cursor: { type: ['string', 'null'] },
            },
          },
        },
      },
    },
    async (request) => {
      const limit = request.query.limit ?? 20;
      const { cursor, status } = request.query;

      // Row-value comparison walks the (created_at DESC, id DESC) index and never skips
      // or repeats a row, unlike OFFSET, even while rows are being inserted.
      const { rows } = await pool.query<EndpointRow>(
        `SELECT ${PUBLIC_COLUMNS}
           FROM endpoints
          WHERE deleted_at IS NULL
            AND ($1::text IS NULL OR status = $1)
            AND ($2::uuid IS NULL OR (created_at, id) < (SELECT created_at, id FROM endpoints WHERE id = $2))
          ORDER BY created_at DESC, id DESC
          LIMIT $3`,
        [status ?? null, cursor ?? null, limit + 1],
      );
      const hasMore = rows.length > limit;
      const data = hasMore ? rows.slice(0, limit) : rows;
      return { data, next_cursor: hasMore ? (data.at(-1)?.id ?? null) : null };
    },
  );

  // GET /v1/endpoints/:id
  app.get<{ Params: { id: string } }>(
    '/endpoints/:id',
    { schema: { params: idParams, response: { 200: endpointResponse } } },
    async (request) => {
      const { rows } = await pool.query<EndpointRow>(
        `SELECT ${PUBLIC_COLUMNS} FROM endpoints WHERE id = $1 AND deleted_at IS NULL`,
        [request.params.id],
      );
      const row = rows[0];
      if (row === undefined) throw notFound('Endpoint');
      return row;
    },
  );

  // PATCH /v1/endpoints/:id: change any subset of fields. "disabled" is set by the system, not callers.
  app.patch<{ Params: { id: string }; Body: UpdateBody }>(
    '/endpoints/:id',
    {
      schema: {
        params: idParams,
        body: {
          type: 'object',
          additionalProperties: false,
          minProperties: 1,
          properties: {
            url: { type: 'string', minLength: 1 },
            event_types: eventTypes,
            description,
            rate_limit_per_sec: rateLimit,
            max_in_flight: maxInFlight,
            status: { type: 'string', enum: ['active', 'paused'] },
          },
        },
        response: { 200: endpointResponse },
      },
    },
    async (request) => {
      const body = request.body;
      const url = body.url === undefined ? undefined : await checkEndpointUrl(body.url, urlCheck);

      // Build "SET col = $n" only for the fields that were sent, so a missing field
      // keeps its value and an explicit null (description) clears it.
      const updates: Record<string, unknown> = {
        url,
        event_types: body.event_types,
        description: body.description,
        rate_limit_per_sec: body.rate_limit_per_sec,
        max_in_flight: body.max_in_flight,
        status: body.status,
      };
      const sets: string[] = [];
      const values: unknown[] = [];
      for (const [column, value] of Object.entries(updates)) {
        if (value === undefined) continue;
        values.push(value);
        sets.push(`${column} = $${values.length}`);
      }
      values.push(request.params.id);

      const { rows } = await pool.query<EndpointRow>(
        `UPDATE endpoints SET ${sets.join(', ')}, updated_at = now()
          WHERE id = $${values.length} AND deleted_at IS NULL
          RETURNING ${PUBLIC_COLUMNS}`,
        values,
      );
      const row = rows[0];
      if (row === undefined) throw notFound('Endpoint');
      return row;
    },
  );

  // DELETE /v1/endpoints/:id: soft delete, so past deliveries keep their history.
  // Pending deliveries are cancelled in the same transaction.
  app.delete<{ Params: { id: string } }>(
    '/endpoints/:id',
    { schema: { params: idParams } },
    async (request, reply) => {
      const deleted = await withTransaction(pool, async (client) => {
        const { rowCount } = await client.query(
          `UPDATE endpoints SET deleted_at = now(), updated_at = now()
            WHERE id = $1 AND deleted_at IS NULL`,
          [request.params.id],
        );
        if (rowCount === 0) return false;
        await client.query(
          `UPDATE deliveries SET status = 'cancelled', updated_at = now()
            WHERE endpoint_id = $1 AND status = 'pending'`,
          [request.params.id],
        );
        return true;
      });
      if (!deleted) throw notFound('Endpoint');
      return reply.code(204).send();
    },
  );
}
