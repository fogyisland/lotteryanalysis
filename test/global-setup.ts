import { createPool } from 'mysql2/promise';
import { writeFileSync, readFileSync, unlinkSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { getPoolConfig } from '../src/lib/db/config.js';
import { SCHEMA, applyIndexes, applyMigrations } from '../src/lib/db/schema-mysql.js';
import { loadEnvLocal } from './_lib/env.js';

// Load MYSQL_* env vars from .env.local. vitest spawns globalSetup in a fresh
// Node process — unlike `next dev` / `next test`, we don't inherit Next.js's
// auto-loading. See test/_lib/env.ts for why we don't use `@next/env.loadEnvConfig`
// here (Vite's CJS-require stub breaks its fs access).
loadEnvLocal();

/**
 * Vitest globalSetup entrypoint. Runs once per `vitest` invocation (NOT a test
 * worker), so it has no `describe/it` context.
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
 * State handoff to the workers: **process.env.MYSQL_DATABASE**.
 *   - globalSetup sets it here; the workers inherit the env when they are
 *     forked, so each vitest invocation points at its own schema.
 *   - 这比共享文件可靠：test/.test-schema 是全机共享的一个文件，两个 vitest
 *     实例并行跑时（打包门禁 + 手动跑单个测试文件）会互相覆盖它，
 *     后启动那个的 teardown 还会把先启动那个正在用的库删掉。
 *   - 文件仍然会写：它只是给人看的状态记录（哪个 schema 是本次的）。
 *
 * Why also `process.env.MYSQL_DATABASE = schemaName`:
 *   - `getPoolConfig()` reads `MYSQL_DATABASE` from env. Setting it here means
 *     test/setup.ts can call `getPoolConfig()` without re-deriving the
 *     schema name — the config function stays environment-driven, the
 *     test-specific override is a single env mutation.
 */

const SCHEMA_STATE_FILE = resolve(process.cwd(), 'test', '.test-schema');

/**
 * 本次运行建出来的 schema。
 *
 * teardown 必须用**自己记下来的**名字去删，不能回头读 test/.test-schema——
 * 那个文件是全机共享的，别的 vitest 实例可能已经把它改成了自己的 schema，
 * 照着它删就会误删别人的库。
 */
let createdSchema: string | null = null;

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
    // 只有建库成功才登记名字：建库失败时 teardown 不该去删一个不存在的库。
    createdSchema = schemaName;
    // Set env BEFORE the schema-bound pool is created so `getPoolConfig()` reads
    // the new schema name. Workers inherit it when forked, so each vitest
    // instance points at its own schema (see the note above).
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

  // 给人看的状态记录（worker 不依赖它，见上面的说明）。
  writeFileSync(SCHEMA_STATE_FILE, JSON.stringify({ schema: schemaName }));
}

export async function teardown(): Promise<void> {
  // 用本次运行记下来的 schema 名字，不用文件里的：文件可能被另一个并行的
  // vitest 实例改写，照着它删会误删别人的库。
  const schemaName = createdSchema;
  if (!schemaName) {
    // setup 没跑完（建库就失败了）——没有 schema 要清理。
    return;
  }
  createdSchema = null;

  const admin = createPool(loadAdminPoolConfig());

  try {
    await admin.query(`DROP DATABASE IF EXISTS \`${schemaName}\``);
  } finally {
    await admin.end();
    // 只有当文件指向的还是自己的 schema 时才删，避免删掉别人的记录。
    if (existsSync(SCHEMA_STATE_FILE)) {
      try {
        const { schema } = JSON.parse(readFileSync(SCHEMA_STATE_FILE, 'utf8')) as { schema: string };
        if (schema === schemaName) unlinkSync(SCHEMA_STATE_FILE);
      } catch {
        // 文件坏了就不管了——它只是个给人看的状态文件。
      }
    }
  }
}
