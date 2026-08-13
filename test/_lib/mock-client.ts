// test/_lib/mock-client.ts
//
// Production `src/lib/db/client.ts` exports a module-level `pool` and `tx()`
// that are bound to MYSQL_DATABASE from .env.local — i.e. the production
// `lottery` schema. Tests need to redirect those to the test schema instead.
//
// Why we can't just pass a different `Db` to functions like `upsertDraws`:
// its `db: Db` parameter is unused (Task 4 deferred it as `_db`); the function
// calls `tx(async (conn) => ...)` which internally grabs a connection from
// the module-level `pool`. So whatever production code calls `tx()` ends up
// talking to the production schema regardless of which `Db` we pass in.
//
// This mock replaces `tx()` with a version that uses the test pool, AND
// replaces the `pool` export with the test pool — so any code path that does
// `import { pool } from '../db/client'` (rollback.ts, log-stream.ts,
// collect.ts, route handlers, etc.) also routes to the test schema.
//
// The `query` helper that discards `fields` is kept as a passthrough; tests
// that need rows go through `getTestPool()` directly.
//
// Usage: `import './_lib/mock-client.js'` at the top of any test that calls
// production code paths reaching `tx()`/`pool`. Must be a side-effect import
// (no symbol binding) so vi.mock's hoisting sees it before the production
// imports run.

import { vi } from 'vitest';
import { getTestPool } from '../setup.js';

vi.mock('../../src/lib/db/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/db/client')>();
  const testPool = getTestPool();
  return {
    ...actual,
    pool: testPool,
    async tx<T>(fn: (conn: import('mysql2/promise').PoolConnection) => Promise<T>): Promise<T> {
      const conn = await testPool.getConnection();
      try {
        await conn.beginTransaction();
        try {
          const result = await fn(conn);
          await conn.commit();
          return result;
        } catch (err) {
          await conn.rollback();
          throw err;
        }
      } finally {
        conn.release();
      }
    },
  };
});
