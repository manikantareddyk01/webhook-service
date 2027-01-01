import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';

/** Folder with the .sql migrations, resolved from this file so it works from src/ and dist/. */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

/** Apply every pending migration. Used by tests; the CLI (npm run migrate:up) does the same. */
export async function migrateUp(databaseUrl: string): Promise<void> {
  await runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    direction: 'up',
    migrationsTable: 'pgmigrations',
    log: () => {},
  });
}
