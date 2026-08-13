import { createPool } from 'mysql2/promise';
import { writeFileSync, readFileSync, unlinkSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { getPoolConfig } from '../src/lib/db/config.js';
import { SCHEMA, applyIndexes, applyMigrations } from '../src/lib/db/schema-mysql.js';

// Load MYSQL_* env vars from .env.local. vitest spawns globalSetup in a fresh
// Node process — unlike `next dev` / `next test`, we don't inherit Next.js's
// auto-loading. We deliberately do NOT use `@next/env.loadEnvConfig`: its
// IIFE bundle relies on `require("fs")` resolving to a real fs module, but
// Vite (vitest's loader) stubs CJS require calls in transformed modules and
// `loadEnvConfig` returns `loadedEnvFiles: []` in this environment. A 10-line
// parser is the lowest-risk fix; the file format we need (KEY=VALUE, #
// comments, optional single/double-quoted value) is what `.env.local` in
// this project actually uses — see `.env.example` for the shape.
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
    // Don't override vars already set in the shell — same precedence rule
    // `@next/env` uses (process.env wins). Lets CI set MYSQL_HOST=db and
    // override .env.local without editing files.
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

/**
 * Vitest globalSetup entrypoint. Runs once per `vitest` invocation in a separate
 * Node process (NOT a test worker), so it has no `describe/it` context.
 *
 * Why a fresh schema per run, not a fixed one:
 *   - Test workers run in parallel; sharing one schema invites cross-test
 *     interference (leftover rows, transaction interleaving).
 *   - Leftover state from a crashed run (`process.exit` mid-test) would be
 *     near-impossible to diagnose. A timestamped, randomized name makes leaks
 *     obvious (`lottery_test_<when>_<rand6>` shows up in `SHOW DATABASES`).
 *   - Fresh on every CI run also catches schemas that depend on prior state
 *     (e.g. a missing `CREATE TABLE` that wouldn't error because the table
 *     already existed).
 *
 * State handoff: `test/.test-schema` (JSON `{schema: "lottery_test_..."}`).
 *   - globalSetup writes it; test/setup.ts reads it.
 *   - vitest spawns globalSetup in a separate Node process, so the only state
 *     that survives between them is the filesystem + process.env. We use
 *     both, with the file as the single source of truth and process.env as
 *     a convenience for `getPoolConfig()`.
 *
 * Why also `process.env.MYSQL_DATABASE = schemaName`:
 *   - `getPoolConfig()` reads `MYSQL_DATABASE` from env. Setting it here means
 *     test/setup.ts can call `getPoolConfig()` without re-deriving the
 *     schema name — the config function stays environment-driven, the
 *     test-specific override is a single env mutation, and Task 11's tests
 *     never touch `getPoolConfig()` directly.
 */

const SCHEMA_STATE_FILE = resolve(process.cwd(), 'test', '.test-schema');

function loadAdminPoolConfig() {
  // Drop the `database` field so we can connect to the server without a
  // pre-selected schema (needed for CREATE/DROP DATABASE). All other fields
  // (host / user / password / port / poolSize / multipleStatements) are
  // inherited from getPoolConfig() so tests can't drift from production.
  const { database: _database, ...admin } = getPoolConfig();
  return admin;
}

function generateSchemaName(): string {
  const ts = Date.now();
  const rand = Math.floor(Math.random() * 1_000_000)
    .toString(36)
    .padStart(6, '0')
    .slice(-6);
  return `lottery_test_${ts}_${rand}`;
}

export async function setup(): Promise<void> {
  const schemaName = generateSchemaName();
  const admin = createPool(loadAdminPoolConfig());

  try {
    // CREATE DATABASE uses a literal identifier — no user input — so an
    // interpolated backtick is safe. Same reasoning as schema-mysql.ts note 8.
    await admin.query(`CREATE DATABASE \`${schemaName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    // Set env BEFORE the schema-bound pool is created so `getPoolConfig()` reads
    // the new schema name. This env var also flows through to the test pool
    // created later in `getTestPool()` — but that's overridden in setup.ts by
    // spreading `getPoolConfig()` and substituting `database: schema` from the
    // state file. The env-mutation here is belt-and-suspenders so workers that
    // happen to call `getPoolConfig()` without a substitution also get the
    // right schema (Task 11 may want to do that for connection-shared tests).
    process.env.MYSQL_DATABASE = schemaName;
    // Pool bound to the new schema. Now pool.query(SCHEMA) targets it.
    const pool = createPool(getPoolConfig());
    try {
      await pool.query(SCHEMA);
      await applyMigrations(pool);
      await applyIndexes(pool);
    } finally {
      await pool.end();
    }
  } finally {
    await admin.end();
  }

  // Persist for teardown + for setupFiles to read.
  writeFileSync(SCHEMA_STATE_FILE, JSON.stringify({ schema: schemaName }));
}

export async function teardown(): Promise<void> {
  if (!existsSync(SCHEMA_STATE_FILE)) {
    // No state file means setup never ran (e.g. setup failed before writing);
    // nothing to clean up. This is the safe no-op rather than a crash.
    return;
  }

  const { schema: schemaName } = JSON.parse(readFileSync(SCHEMA_STATE_FILE, 'utf8')) as { schema: string };
  const admin = createPool(loadAdminPoolConfig());

  try {
    await admin.query(`DROP DATABASE \`${schemaName}\``);
  } finally {
    await admin.end();
    unlinkSync(SCHEMA_STATE_FILE);
  }
}
