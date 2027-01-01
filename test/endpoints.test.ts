import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { decryptSecret } from '../src/lib/crypto.js';
import { setupTestApp, type TestContext } from './helpers/app.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setupTestApp();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  // Other test files never touch these tables, so a reset here is safe.
  await ctx.pool.query('TRUNCATE delivery_attempts, deliveries, events, endpoints');
});

interface EndpointJson {
  id: string;
  url: string;
  description: string | null;
  event_types: string[];
  status: string;
  rate_limit_per_sec: number;
  max_in_flight: number;
  created_at: string;
  updated_at: string;
  secret?: string;
}

async function create(body: Record<string, unknown>) {
  return ctx.app.inject({ method: 'POST', url: '/v1/endpoints', headers: ctx.auth, payload: body });
}

async function createOk(body: Record<string, unknown> = {}): Promise<EndpointJson> {
  const res = await create({ url: 'https://hooks.example.com/in', event_types: ['order.created'], ...body });
  expect(res.statusCode).toBe(201);
  return res.json<EndpointJson>();
}

describe('POST /v1/endpoints', () => {
  it('creates an endpoint with defaults and returns the secret once', async () => {
    const ep = await createOk({ description: 'Orders' });
    expect(ep).toMatchObject({
      url: 'https://hooks.example.com/in',
      description: 'Orders',
      event_types: ['order.created'],
      status: 'active',
      rate_limit_per_sec: 10,
      max_in_flight: 5,
    });
    expect(ep.secret).toMatch(/^whsec_/);

    // Stored encrypted, not in plain text.
    const { rows } = await ctx.pool.query<{ secret_ciphertext: string }>(
      'SELECT secret_ciphertext FROM endpoints WHERE id = $1',
      [ep.id],
    );
    expect(rows[0]?.secret_ciphertext).not.toContain(ep.secret);
    expect(decryptSecret(rows[0]!.secret_ciphertext, ctx.encryptionKey)).toBe(ep.secret);

    // Never returned again.
    const read = await ctx.app.inject({ method: 'GET', url: `/v1/endpoints/${ep.id}`, headers: ctx.auth });
    expect(read.json()).not.toHaveProperty('secret');
  });

  it.each([
    [{ event_types: ['a'] }, 'url'],
    [{ url: 'https://hooks.example.com/' }, 'event_types'],
    [{ url: 'https://hooks.example.com/', event_types: [] }, 'event_types'],
    [{ url: 'https://hooks.example.com/', event_types: ['has space'] }, 'event_types'],
    [{ url: 'https://hooks.example.com/', event_types: ['a', 'a'] }, 'event_types'],
    [{ url: 'https://hooks.example.com/', event_types: ['a'], max_in_flight: 0 }, 'max_in_flight'],
    [{ url: 'https://hooks.example.com/', event_types: ['a'], secret: 'mine' }, 'additional'],
  ])('returns 400 for %j', async (body, mention) => {
    const res = await create(body);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: 'validation_error' } });
    expect(res.json<{ error: { message: string } }>().error.message).toContain(mention);
  });

  it.each([
    'http://hooks.example.com/in',
    'https://127.0.0.1/in',
    'https://internal.example.com/in',
    'https://metadata.example.com/',
  ])('returns 422 for the unsafe URL %s', async (url) => {
    const res = await create({ url, event_types: ['a'] });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ error: { code: 'invalid_url' } });
  });
});

describe('GET /v1/endpoints', () => {
  it('lists newest first and pages with a cursor without gaps or repeats', async () => {
    const created: string[] = [];
    for (let i = 0; i < 5; i++) created.push((await createOk({ description: `ep ${i}` })).id);

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const url: string = `/v1/endpoints?limit=2${cursor ? `&cursor=${cursor}` : ''}`;
      const res = await ctx.app.inject({ method: 'GET', url, headers: ctx.auth });
      expect(res.statusCode).toBe(200);
      const body = res.json<{ data: EndpointJson[]; next_cursor: string | null }>();
      seen.push(...body.data.map((e) => e.id));
      cursor = body.next_cursor;
      pages++;
    } while (cursor !== null);

    expect(pages).toBe(3);
    expect(seen).toEqual([...created].reverse());
  });

  it('filters by status and hides deleted endpoints', async () => {
    const a = await createOk();
    const b = await createOk();
    await ctx.app.inject({ method: 'PATCH', url: `/v1/endpoints/${a.id}`, headers: ctx.auth, payload: { status: 'paused' } });
    await ctx.app.inject({ method: 'DELETE', url: `/v1/endpoints/${b.id}`, headers: ctx.auth });

    const paused = await ctx.app.inject({ method: 'GET', url: '/v1/endpoints?status=paused', headers: ctx.auth });
    expect(paused.json<{ data: EndpointJson[] }>().data.map((e) => e.id)).toEqual([a.id]);

    const all = await ctx.app.inject({ method: 'GET', url: '/v1/endpoints', headers: ctx.auth });
    expect(all.json<{ data: EndpointJson[] }>().data.map((e) => e.id)).toEqual([a.id]);
  });
});

describe('GET /v1/endpoints/:id', () => {
  it('returns 404 for an unknown id and 400 for a malformed one', async () => {
    const missing = await ctx.app.inject({
      method: 'GET',
      url: '/v1/endpoints/00000000-0000-4000-8000-000000000000',
      headers: ctx.auth,
    });
    expect(missing.statusCode).toBe(404);
    const bad = await ctx.app.inject({ method: 'GET', url: '/v1/endpoints/nope', headers: ctx.auth });
    expect(bad.statusCode).toBe(400);
  });
});

describe('PATCH /v1/endpoints/:id', () => {
  it('changes only the fields sent', async () => {
    const ep = await createOk({ description: 'keep me' });
    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/v1/endpoints/${ep.id}`,
      headers: ctx.auth,
      payload: { event_types: ['order.created', 'order.paid'], max_in_flight: 2, status: 'paused' },
    });
    expect(res.statusCode).toBe(200);
    const updated = res.json<EndpointJson>();
    expect(updated).toMatchObject({
      url: ep.url,
      description: 'keep me',
      event_types: ['order.created', 'order.paid'],
      max_in_flight: 2,
      status: 'paused',
    });
    expect(new Date(updated.updated_at).getTime()).toBeGreaterThanOrEqual(new Date(ep.updated_at).getTime());
  });

  it('clears the description with an explicit null', async () => {
    const ep = await createOk({ description: 'x' });
    const res = await ctx.app.inject({ method: 'PATCH', url: `/v1/endpoints/${ep.id}`, headers: ctx.auth, payload: { description: null } });
    expect(res.json<EndpointJson>().description).toBeNull();
  });

  it('checks a new URL again', async () => {
    const ep = await createOk();
    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/v1/endpoints/${ep.id}`,
      headers: ctx.auth,
      payload: { url: 'https://internal.example.com/' },
    });
    expect(res.statusCode).toBe(422);
  });

  it('rejects an empty body and status "disabled"', async () => {
    const ep = await createOk();
    const empty = await ctx.app.inject({ method: 'PATCH', url: `/v1/endpoints/${ep.id}`, headers: ctx.auth, payload: {} });
    expect(empty.statusCode).toBe(400);
    const disabled = await ctx.app.inject({ method: 'PATCH', url: `/v1/endpoints/${ep.id}`, headers: ctx.auth, payload: { status: 'disabled' } });
    expect(disabled.statusCode).toBe(400);
  });
});

describe('DELETE /v1/endpoints/:id', () => {
  it('soft-deletes, cancels pending deliveries and keeps finished ones', async () => {
    const ep = await createOk();
    const { rows: events } = await ctx.pool.query<{ id: string }>(
      "INSERT INTO events (type, payload) VALUES ('order.created', '{}'), ('order.created', '{}') RETURNING id",
    );
    await ctx.pool.query(
      `INSERT INTO deliveries (event_id, endpoint_id, status) VALUES ($1, $3, 'pending'), ($2, $3, 'succeeded')`,
      [events[0]!.id, events[1]!.id, ep.id],
    );

    const res = await ctx.app.inject({ method: 'DELETE', url: `/v1/endpoints/${ep.id}`, headers: ctx.auth });
    expect(res.statusCode).toBe(204);

    const { rows } = await ctx.pool.query<{ status: string }>(
      'SELECT status FROM deliveries WHERE endpoint_id = $1 ORDER BY status',
      [ep.id],
    );
    expect(rows.map((r) => r.status)).toEqual(['cancelled', 'succeeded']);

    const again = await ctx.app.inject({ method: 'DELETE', url: `/v1/endpoints/${ep.id}`, headers: ctx.auth });
    expect(again.statusCode).toBe(404);
    const read = await ctx.app.inject({ method: 'GET', url: `/v1/endpoints/${ep.id}`, headers: ctx.auth });
    expect(read.statusCode).toBe(404);
  });
});
