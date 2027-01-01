import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { registerApiKeyAuth } from './auth.js';
import type { Pool } from './db.js';
import { HttpError } from './lib/errors.js';
import { UrlRejectedError, systemResolver, type Resolver } from './lib/url-check.js';
import { endpointRoutes } from './routes/endpoints.js';

export interface AppOptions {
  pool: Pool;
  secretEncryptionKey: Buffer;
  allowHttpEndpoints?: boolean;
  allowPrivateEndpoints?: boolean;
  /** DNS resolver for the SSRF check; tests pass a fake one. */
  resolve?: Resolver;
  logger?: boolean | { level: string };
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      opts.logger === false || opts.logger === undefined
        ? false
        : {
            ...(typeof opts.logger === 'object' ? opts.logger : {}),
            // Never log API keys. Payloads and secrets are never logged either.
            redact: ['req.headers.authorization'],
          },
    // Events are capped at 256 KB (week 2); leave room for the JSON envelope.
    bodyLimit: 300 * 1024,
    ajv: {
      // Reject unknown fields instead of silently dropping them.
      customOptions: { removeAdditional: false, allErrors: false },
    },
  });

  app.setErrorHandler((error: FastifyError | HttpError | UrlRejectedError, request, reply) => {
    if (error instanceof HttpError) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof UrlRejectedError) {
      return reply.code(422).send({ error: { code: 'invalid_url', message: error.message } });
    }
    if (error.validation !== undefined) {
      return reply.code(400).send({ error: { code: 'validation_error', message: error.message } });
    }
    // Fastify's own client errors, e.g. a body that is too large or is not valid JSON.
    if (error.statusCode !== undefined && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }
    request.log.error({ err: error }, 'unhandled error');
    return reply.code(500).send({ error: { code: 'internal_error', message: 'Something went wrong' } });
  });

  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: { code: 'not_found', message: 'Route not found' } }),
  );

  // Liveness check for Docker Compose. Full health and readiness endpoints come in week 6.
  app.get('/healthz', async () => {
    await opts.pool.query('SELECT 1');
    return { ok: true };
  });

  // Everything under /v1 needs an API key. register() gives the auth hook its own scope.
  await app.register(
    async (v1) => {
      registerApiKeyAuth(v1, opts.pool);
      await v1.register(endpointRoutes, {
        pool: opts.pool,
        secretEncryptionKey: opts.secretEncryptionKey,
        urlCheck: {
          allowHttp: opts.allowHttpEndpoints ?? false,
          allowPrivate: opts.allowPrivateEndpoints ?? false,
          resolve: opts.resolve ?? systemResolver,
        },
      });
    },
    { prefix: '/v1' },
  );

  return app;
}
