// Usage: npm run api-key:create -- "my laptop"
// Prints a new API key once. Only its SHA-256 hash is stored.
import { createApiKey } from '../api-keys.js';
import { createPool } from '../db.js';

const name = process.argv[2] ?? 'default';
const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === '') {
  console.error('Set DATABASE_URL first (see .env.example)');
  process.exit(1);
}

const pool = createPool(databaseUrl);
try {
  const { id, key } = await createApiKey(pool, name);
  console.log(`Created API key "${name}" (${id}). Copy it now, it is not shown again:\n\n  ${key}\n`);
} finally {
  await pool.end();
}
