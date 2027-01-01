import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';

const config = loadConfig();
const pool = createPool(config.databaseUrl);
const app = await buildApp({
  pool,
  secretEncryptionKey: config.secretEncryptionKey,
  allowHttpEndpoints: config.allowHttpEndpoints,
  allowPrivateEndpoints: config.allowPrivateEndpoints,
  logger: { level: config.logLevel },
});

// Stop taking new requests, let in-flight ones finish, then close the pool.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, 'shutting down');
    app
      .close()
      .then(() => pool.end())
      .then(() => process.exit(0))
      .catch((err: unknown) => {
        app.log.error({ err }, 'error during shutdown');
        process.exit(1);
      });
  });
}

await app.listen({ port: config.port, host: config.host });
