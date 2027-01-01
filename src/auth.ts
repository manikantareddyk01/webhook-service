import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from './db.js';
import { HttpError } from './lib/errors.js';
import { hashApiKey } from './lib/crypto.js';

export interface ApiKeyIdentity {
  id: string;
  name: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    apiKey: ApiKeyIdentity | null;
  }
}

function bearerToken(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  if (header === undefined) return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1];
}

/**
 * Adds an onRequest hook that requires `Authorization: Bearer <api key>`.
 * Keys are looked up by their SHA-256 hash, so the plain key is never stored
 * and the comparison happens inside the database's unique index.
 */
export function registerApiKeyAuth(app: FastifyInstance, pool: Pool): void {
  app.decorateRequest('apiKey', null);

  app.addHook('onRequest', async (request, reply) => {
    const token = bearerToken(request);
    if (token === undefined) {
      void reply.header('www-authenticate', 'Bearer');
      throw new HttpError(401, 'unauthorized', 'Missing API key: send Authorization: Bearer <key>');
    }

    const { rows } = await pool.query<{ id: string; name: string; stale: boolean }>(
      `SELECT id, name,
              (last_used_at IS NULL OR last_used_at < now() - interval '1 minute') AS stale
         FROM api_keys
        WHERE key_hash = $1 AND revoked_at IS NULL`,
      [hashApiKey(token)],
    );
    const key = rows[0];
    if (key === undefined) {
      void reply.header('www-authenticate', 'Bearer error="invalid_token"');
      throw new HttpError(401, 'unauthorized', 'API key is not valid');
    }
    request.apiKey = { id: key.id, name: key.name };

    // Record usage at most once a minute, without making the request wait for it.
    if (key.stale) {
      pool.query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [key.id]).catch((err: unknown) => {
        request.log.warn({ err }, 'could not update api key last_used_at');
      });
    }
  });
}
