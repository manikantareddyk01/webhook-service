import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { inject } from 'vitest';
import { buildApp } from '../../src/app.js';
import { createApiKey } from '../../src/api-keys.js';
import { createPool, type Pool } from '../../src/db.js';
import type { Resolver } from '../../src/lib/url-check.js';

/** Fake DNS so tests never touch the network. Unknown hosts fail to resolve. */
export const fakeDns: Record<string, string[]> = {
  'hooks.example.com': ['93.184.216.34'],
  'receiver.example.org': ['2606:2800:220:1:248:1893:25c8:1946'],
  'internal.example.com': ['10.0.0.5'],
  'metadata.example.com': ['169.254.169.254'],
  'sneaky.example.com': ['93.184.216.34', '127.0.0.1'],
};

export const fakeResolver: Resolver = (hostname) => {
  const addresses = fakeDns[hostname];
  if (addresses === undefined) return Promise.reject(new Error(`ENOTFOUND ${hostname}`));
  return Promise.resolve(addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
};

export interface TestContext {
  app: FastifyInstance;
  pool: Pool;
  apiKey: string;
  encryptionKey: Buffer;
  auth: { authorization: string };
  close: () => Promise<void>;
}

export async function setupTestApp(): Promise<TestContext> {
  const pool = createPool(inject('databaseUrl'));
  const encryptionKey = randomBytes(32);
  const app = await buildApp({ pool, secretEncryptionKey: encryptionKey, resolve: fakeResolver });
  const { key } = await createApiKey(pool, 'test');
  return {
    app,
    pool,
    apiKey: key,
    encryptionKey,
    auth: { authorization: `Bearer ${key}` },
    close: async () => {
      await app.close();
      await pool.end();
    },
  };
}
