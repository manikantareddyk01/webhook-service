import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Starts one real Postgres in Docker (Testcontainers) for the whole run.
    globalSetup: ['./test/global-setup.ts'],
    include: ['test/**/*.test.ts'],
    hookTimeout: 120_000,
    testTimeout: 20_000,
  },
});
