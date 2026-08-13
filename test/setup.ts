import { createPool, type Pool } from 'mysql2/promise';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { getPoolConfig } from '../src/lib/db/config.js';

// Load MYSQL_* env vars from .env.local. Each test worker is a fresh Node
// process spawned by vitest, and globalSetup's env doesn't propagate to it.
// See test/global-setup.ts for why we don't use `@next/env.loadEnvConfig`
// here (Vite's CJS-require stub breaks its fs access).
loadEnvLocal();

function loadEnvLocal(): void {
  const envPath = resolve(process.cwd(), '.env.local');
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, 'utf8');
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

/**
 * Per-test-file worker setup. Runs in each vitest worker process, after
 * globalSetup has finished. Reads the schema name from `test/.test-schema`
 * (written by globalSetup) and exposes a single lazy-initialized pool bound
 * to it via `getTestPool()`.
 *
 * Why lazy + module-level cache:
 *   - Each test file runs in its own worker process; the cache is per-process,
 *     so no cross-file sharing risk.
 *   - Lazy initialization defers the file read until the first test call, so
 *     a typo / missing file surfaces with a clear stack pointing at the
 *     offending test rather than at module-load.
 *
 * Why NOT modify `getPoolConfig()` to read from `test/.test-schema`:
 *   - `getPoolConfig()` is the production config: it reads env, fails fast on
 *     missing MYSQL_HOST etc. Tests are a *separate* concern — they need a
 *     schema name that isn't in `.env.local`. Keeping test-specific concerns
 *     out of `getPoolConfig()` preserves the single-responsibility that tests
 *     can verify with `npx tsc --noEmit`.
 */

const SCHEMA_STATE_FILE = resolve(process.cwd(), 'test', '.test-schema');

export interface SchemaState {
  schema: string;
}

function readSchemaName(): string {
  if (!existsSync(SCHEMA_STATE_FILE)) {
    throw new Error(
      `test/.test-schema not found — vitest globalSetup did not run or failed. ` +
        `Run \`npx vitest\` (not \`npx vitest run --no-setup\` or similar).`,
    );
  }
  const { schema } = JSON.parse(readFileSync(SCHEMA_STATE_FILE, 'utf8')) as SchemaState;
  return schema;
}

let testPool: Pool | null = null;

export function getTestPool(): Pool {
  if (testPool) return testPool;
  const schema = readSchemaName();
  // Recreate the full production pool config and substitute schema — keeps
  // host/user/password/port/multipleStatements locked to whatever
  // `getPoolConfig()` returns (so a misconfigured env is caught here, not
  // deep in a test assertion).
  testPool = createPool({
    ...getPoolConfig(),
    database: schema,
  });
  return testPool;
}
