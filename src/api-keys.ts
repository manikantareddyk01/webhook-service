import type { Pool } from './db.js';
import { generateApiKey, hashApiKey } from './lib/crypto.js';

/** Creates an API key and returns the plain key. It cannot be recovered later. */
export async function createApiKey(pool: Pool, name: string): Promise<{ id: string; key: string }> {
  const key = generateApiKey();
  const { rows } = await pool.query<{ id: string }>(
    'INSERT INTO api_keys (name, key_prefix, key_hash) VALUES ($1, $2, $3) RETURNING id',
    [name, key.slice(0, 12), hashApiKey(key)],
  );
  const row = rows[0];
  if (row === undefined) throw new Error('insert returned no row');
  return { id: row.id, key };
}
