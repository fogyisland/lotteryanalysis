import { createPool, type Pool } from 'mysql2/promise';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { getPoolConfig } from '../src/lib/db/config.js';
import { loadEnvLocal } from './_lib/env.js';

// Load MYSQL_* env vars from .env.local. Each test worker is a fresh Node
// process spawned by vitest, and globalSetup's env doesn't propagate to it.
// See test/_lib/env.ts for why we don't use `@next/env.loadEnvConfig` here
// (Vite's CJS-require stub breaks its fs access).
loadEnvLocal();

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
  // 优先用环境变量：globalSetup 在主进程里把本次运行建出来的 schema 写进
  // process.env.MYSQL_DATABASE，worker 继承后直接可用。
  //
  // 为什么不用文件优先：test/.test-schema 是**全机共享的一个文件**。两个 vitest
  // 实例并行跑（比如打包门禁在跑、同时又手动跑了一个测试文件）时，后启动的会
  // 覆盖文件，先启动的 worker 于是连到了别人的库；而后启动那个的 teardown 又会
  // 把这个库删掉——于是先启动的实例成片报 "Table ... doesn't exist"。
  // 环境变量是**每个进程独有**的，两个实例各读各的，互不干扰。
  //
  // 安全边界：只有 `lottery_test_` 前缀的值会被采纳，永远不会指到生产库
  // （生产库名来自 .env.local，不带这个前缀）。
  const fromEnv = process.env.MYSQL_DATABASE;
  if (fromEnv && fromEnv.startsWith('lottery_test_')) return fromEnv;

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
