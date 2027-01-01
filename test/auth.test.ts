import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestApp, type TestContext } from './helpers/app.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setupTestApp();
});
afterAll(async () => {
  await ctx.close();
});

describe('API-key auth', () => {
  it('rejects a request with no key', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/v1/endpoints' });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer');
    expect(res.json()).toMatchObject({ error: { code: 'unauthorized' } });
  });

  it('rejects an unknown key', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/v1/endpoints',
      headers: { authorization: 'Bearer whk_not-a-real-key' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('rejects a malformed Authorization header', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/v1/endpoints',
      headers: { authorization: `Basic ${ctx.apiKey}` },
    });
    expect(res.statusCode).toBe(401);
  });

  it('accepts a valid key and records when it was used', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/v1/endpoints', headers: ctx.auth });
    expect(res.statusCode).toBe(200);
    await expect
      .poll(async () => {
        const { rows } = await ctx.pool.query<{ last_used_at: Date | null }>(
          "SELECT last_used_at FROM api_keys WHERE key_prefix = $1",
          [ctx.apiKey.slice(0, 12)],
        );
        return rows[0]?.last_used_at;
      })
      .toBeInstanceOf(Date);
  });

  it('rejects a revoked key', async () => {
    await ctx.pool.query('UPDATE api_keys SET revoked_at = now() WHERE key_prefix = $1', [ctx.apiKey.slice(0, 12)]);
    const res = await ctx.app.inject({ method: 'GET', url: '/v1/endpoints', headers: ctx.auth });
    expect(res.statusCode).toBe(401);
  });

  it('leaves /healthz open', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
  });
});
