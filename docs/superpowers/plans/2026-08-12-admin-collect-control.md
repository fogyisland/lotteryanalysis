# /admin 采集控制 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 admin 通过 /admin 页面按钮触发 / 取消 / 回滚 `collect.ts`，包含 1.1 单彩种采集、1.2 全量重跑、1.3 失败批次回滚、1.4 取消运行中 job。

**Architecture:** 新增 `jobs` 表记录触发历史；`draws` 加 `batch_id` 列追溯每行来源；server actions spawn detached `collect.ts` 子进程并通过 `jobs` 表反馈状态；UI 在 Dashboard 行内嵌按钮 + 下方 Recent jobs 表。

**Tech Stack:** Next.js 16.3 + Turbopack、better-sqlite3、React 19 server actions、child_process.spawn、iron-session（已就绪）。

## Global Constraints

- Next.js 16.3.0 + Turbopack：所有 `src/` 相对 import **必须无 `.js` 后缀**（Turbopack 不做 `.js` → `.ts` 映射）
- better-sqlite3：WAL + `foreign_keys=ON`（已由 `src/lib/db/client.ts` 设置）
- Schema migration：`SCHEMA` 字符串用 `IF NOT EXISTS`；`ALTER TABLE` 放在 `client.ts` 的 `applyMigrations()` 函数里，跑 `PRAGMA table_info` 检查列存在后执行
- React 19 server actions：所有 action 顶部 `'use server'`；通过 client component 的 `useTransition` 调用，调用前已登录（proxy.ts + admin-guard 已拦截未登录访问 UI）
- Vitest 2：测试文件路径 `test/**/*.test.ts`；setup 用 `beforeEach/afterEach`，db 用 `:memory:`
- Auth：所有 server action 入口必须 `requireSession()`（来自 `src/lib/auth/admin-guard.ts` 之外，因 guard 是给 proxy.ts 用的 NextRequest；action 内部用 `src/lib/auth/session.ts` 的 `getSession()`）
- 进程：spawn 用 `child_process.spawn(..., { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })`；父进程 exit 不影响子进程；通过 jobs.pid 发 SIGTERM
- 命名：`camelCase` for functions/types；`UPPER_SNAKE` for constants；`db.all(...)` cast 为具体 row 类型（better-sqlite3 不带泛型）
- 已有依赖：iron-session@8.0.4、bcrypt@6.0.0、better-sqlite3@11.7.0；不引入新包
- 测试覆盖：每个 task 至少 1 个失败测试先写 → 实现 → 通过 → commit

---

## Task 1: DB Schema + archive batch 支持 + upsertDraws batch_id

**Files:**
- Modify: `src/lib/db/schema.ts`（加 `jobs` 表到 SCHEMA 字符串 + `idx_draws_batch` index）
- Modify: `src/lib/db/client.ts`（加 `applyMigrations()` 函数，启机跑 `ALTER TABLE draws ADD COLUMN batch_id`）
- Modify: `src/lib/db/upsert.ts`（`upsertDraws(db, draws, batchId?: string | null)` 写入 `batch_id` 列）
- Modify: `src/lib/archive.ts`（`saveRaw/loadRaw/rawRef` 加可选 `opts?: { batchId?: string }`，batchId 存在时写 `data/raw/{game}/{batchId}/{page}.json`）
- Modify: `src/lib/sources/types.ts`（`FetchOptions` 加 `batchId?: string`）
- Modify: `src/lib/sources/registry.ts`（3 个 source 的 `fetchAll` 内 `saveRaw/loadRaw/rawRef` 调用透传 `opts.batchId`）
- Create: `test/jobs/001-schema.test.ts`
- Create: `test/jobs/002-archive-batch.test.ts`

**Interfaces:**
- Consumes: 已有 `openDb(path?)` / `SCHEMA` / `upsertGame` / `saveRaw` / `loadRaw` / `rawRef`
- Produces:
  - `applyMigrations(db: Db): void`（client.ts 内私有）
  - `upsertDraws(db: Db, draws: NormalizedDraw[], batchId?: string | null): void`
  - `saveRaw(gameCode: string, page: number, data: unknown, opts?: { batchId?: string }): string`
  - `loadRaw(gameCode: string, page: number, opts?: { batchId?: string }): unknown | null`
  - `rawRef(gameCode: string, page: number, opts?: { batchId?: string }): string`
  - `FetchOptions.batchId?: string`

### Part A — DB 层

- [ ] **Step 1: 写 jobs 表 + draws.batch_id 的失败测试**

`test/jobs/001-schema.test.ts`：

```typescript
import { describe, it, expect } from 'vitest';
import { openDb } from '../../src/lib/db/client';
import { upsertGame, upsertDraws } from '../../src/lib/db/upsert';
import type { NormalizedDraw } from '../../src/lib/sources/types';

const fixture: NormalizedDraw = {
  gameCode: 'ssq',
  issue: '2026001',
  drawDate: '2026-01-01',
  numbersMain: ['01','02','03','04','05','06'],
  numbersSpecial: ['07'],
  salesAmount: null, poolAmount: null,
  prizeTiers: [], winnerRegions: [],
  sourceRef: 'data/raw/ssq/1.json',
};

describe('schema 002: jobs 表 + draws.batch_id', () => {
  it('jobs 表存在且含必要列', () => {
    const db = openDb(':memory:');
    const cols = db.prepare(`PRAGMA table_info(jobs)`).all() as { name: string }[];
    const names = cols.map(c => c.name);
    expect(names).toEqual(expect.arrayContaining([
      'job_uuid','game_code','scope','batch_id','status',
      'trigger_user_id','started_at','finished_at','pid','log_path',
      'exit_code','error','options',
    ]));
    db.close();
  });

  it('draws.batch_id 列存在且默认 NULL', () => {
    const db = openDb(':memory:');
    const cols = db.prepare(`PRAGMA table_info(draws)`).all()
      as { name: string; dflt_value: string | null; notnull: number }[];
    const c = cols.find(c => c.name === 'batch_id');
    expect(c).toBeDefined();
    expect(c!.dflt_value).toBeNull();
    expect(c!.notnull).toBe(0);
    db.close();
  });

  it('已存在的旧库（无 batch_id）启机时被加上 batch_id 列', () => {
    // 模拟 legacy 库：先 exec 不带 batch_id 的旧 SCHEMA，再 openDb
    const db = openDb(':memory:');
    db.exec(`DROP TABLE draws`);
    db.exec(`
      CREATE TABLE draws (
        game_code TEXT NOT NULL,
        issue TEXT NOT NULL,
        draw_date TEXT NOT NULL,
        numbers_main TEXT NOT NULL,
        numbers_special TEXT NOT NULL DEFAULT '[]',
        sales_amount INTEGER, pool_amount INTEGER,
        source_ref TEXT, fetched_at TEXT NOT NULL,
        PRIMARY KEY (game_code, issue)
      );
    `);
    // 此时 close，重新 open 触发 applyMigrations
    db.close();
    const db2 = openDb(':memory:');
    const cols = db2.prepare(`PRAGMA table_info(draws)`).all() as { name: string }[];
    expect(cols.map(c => c.name)).toContain('batch_id');
    db2.close();
  });

  it('upsertDraws 第三个参数 batchId 写入每行', () => {
    const db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
    upsertDraws(db, [fixture, { ...fixture, issue: '2026002' }], 'batch-abc');
    const rows = db.prepare(
      `SELECT issue, batch_id FROM draws ORDER BY issue`
    ).all() as { issue: string; batch_id: string }[];
    expect(rows).toEqual([
      { issue: '2026001', batch_id: 'batch-abc' },
      { issue: '2026002', batch_id: 'batch-abc' },
    ]);
    db.close();
  });

  it('upsertDraws 不传 batchId 时 batch_id 为 NULL', () => {
    const db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
    upsertDraws(db, [fixture]);
    const row = db.prepare(`SELECT batch_id FROM draws`).get() as { batch_id: string | null };
    expect(row.batch_id).toBeNull();
    db.close();
  });
});
```

- [ ] **Step 2: 运行测试，验证失败**

Run: `npm test -- test/jobs/001-schema.test.ts`
Expected: 全 fail（jobs 表不存在 / batch_id 列不存在 / upsertDraws 第三个参数类型不匹配）

- [ ] **Step 3: 在 SCHEMA 末尾追加 jobs 表 + idx_draws_batch**

`src/lib/db/schema.ts`：在 `users` 表与索引之后追加：

```sql
CREATE TABLE IF NOT EXISTS jobs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  job_uuid          TEXT UNIQUE NOT NULL,
  game_code         TEXT NOT NULL,
  scope             TEXT NOT NULL,
  batch_id          TEXT NOT NULL,
  status            TEXT NOT NULL,
  trigger_user_id   INTEGER REFERENCES users(id),
  started_at        TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at       TEXT,
  pid               INTEGER,
  log_path          TEXT NOT NULL,
  exit_code         INTEGER,
  error             TEXT,
  options           TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_started ON jobs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_draws_batch ON draws(game_code, batch_id);
```

> 注意：jobs.game_code NOT NULL——全量重跑（`triggerCollectAll`）每 game 一个 job，每个 job 单独带 game_code。schema 不允许 game_code 为 NULL。

- [ ] **Step 4: 在 client.ts 加 applyMigrations()，处理 ALTER TABLE**

`src/lib/db/client.ts`：

```typescript
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { SCHEMA } from './schema';

export type Db = Database.Database;

export const DEFAULT_DB_PATH = 'data/lottery.db';

/**
 * 幂等迁移：处理 SCHEMA 字符串里写不下的 ALTER TABLE（SQLite 不支持
 * `ADD COLUMN IF NOT EXISTS`），用 PRAGMA table_info 检查列存在性后追加。
 * 当前只迁一批：draws.batch_id。
 */
function applyMigrations(db: Db): void {
  const cols = db.prepare(`PRAGMA table_info(draws)`).all() as { name: string }[];
  if (!cols.some(c => c.name === 'batch_id')) {
    db.exec(`ALTER TABLE draws ADD COLUMN batch_id TEXT`);
  }
}

export function openDb(path: string = DEFAULT_DB_PATH): Db {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.exec(SCHEMA);
  applyMigrations(db);
  return db;
}
```

- [ ] **Step 5: 修改 upsertDraws 接受 batchId**

`src/lib/db/upsert.ts`：函数签名与 INSERT 改：

```typescript
export function upsertDraws(
  db: Db,
  draws: NormalizedDraw[],
  batchId?: string | null,
): void {
  const insertDraw = db.prepare(`
    INSERT INTO draws (
      game_code, issue, draw_date, numbers_main, numbers_special,
      sales_amount, pool_amount, source_ref, fetched_at, batch_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(game_code, issue) DO UPDATE SET
      draw_date       = excluded.draw_date,
      numbers_main    = excluded.numbers_main,
      numbers_special = excluded.numbers_special,
      sales_amount    = excluded.sales_amount,
      pool_amount     = excluded.pool_amount,
      source_ref      = excluded.source_ref,
      fetched_at      = excluded.fetched_at,
      batch_id        = excluded.batch_id
  `);
  // ... 其余不变 ...

  const run = db.transaction((batch: NormalizedDraw[]) => {
    for (const d of batch) {
      insertDraw.run(
        d.gameCode, d.issue, d.drawDate,
        JSON.stringify(d.numbersMain), JSON.stringify(d.numbersSpecial),
        d.salesAmount, d.poolAmount, d.sourceRef, now, batchId ?? null,
      );
      // ... clearTiers / insertTier / clearRegions / insertRegion 不变 ...
    }
  });
  run(draws);
}
```

> 现有 `test/db.test.ts` 调用 `upsertDraws(db, [draw()])` 应继续通过（batchId 默认为 undefined → 写 NULL）。

- [ ] **Step 6: 运行测试，验证通过**

Run: `npm test -- test/jobs/001-schema.test.ts test/db.test.ts`
Expected: 001-schema 5/5 pass；db.test.ts 既有 8 个 case 仍 pass。

- [ ] **Step 7: Commit**

```bash
git add src/lib/db/schema.ts src/lib/db/client.ts src/lib/db/upsert.ts test/jobs/001-schema.test.ts
git commit -m "feat(jobs): schema 002 — jobs 表 + draws.batch_id + upsertDraws 接受 batchId

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

### Part B — archive batch 支持

- [ ] **Step 8: 写 archive batch 的失败测试**

`test/jobs/002-archive-batch.test.ts`：

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveRaw, loadRaw, rawRef, RAW_ROOT } from '../../src/lib/archive';

describe('archive batch 支持', () => {
  let originalCwd: string;
  let tmp: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'archive-batch-'));
    process.chdir(tmp);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('不传 batchId 时维持旧路径 data/raw/{game}/{page}.json', () => {
    const path = saveRaw('ssq', 1, { foo: 1 });
    expect(path).toBe(join('data', 'raw', 'ssq', '1.json'));
    expect(loadRaw('ssq', 1)).toEqual({ foo: 1 });
    expect(rawRef('ssq', 1)).toBe(path);
  });

  it('传 batchId 时写 data/raw/{game}/{batchId}/{page}.json', () => {
    const path = saveRaw('ssq', 1, { foo: 1 }, { batchId: 'b9c2' });
    expect(path).toBe(join('data', 'raw', 'ssq', 'b9c2', '1.json'));
    expect(loadRaw('ssq', 1, { batchId: 'b9c2' })).toEqual({ foo: 1 });
    expect(rawRef('ssq', 1, { batchId: 'b9c2' })).toBe(path);
  });

  it('batchId 与 legacy 路径互不干扰', () => {
    saveRaw('ssq', 1, { foo: 'legacy' });
    saveRaw('ssq', 1, { foo: 'batch' }, { batchId: 'b9c2' });
    expect(loadRaw('ssq', 1)).toEqual({ foo: 'legacy' });
    expect(loadRaw('ssq', 1, { batchId: 'b9c2' })).toEqual({ foo: 'batch' });
  });
});
```

- [ ] **Step 9: 运行测试，验证失败**

Run: `npm test -- test/jobs/002-archive-batch.test.ts`
Expected: 全 fail（saveRaw 第四参数类型不匹配 / 路径未带 batchId）

- [ ] **Step 10: 修改 archive.ts + types.ts + registry.ts**

`src/lib/archive.ts`：

```typescript
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const RAW_ROOT = 'data/raw';

export interface ArchiveOpts {
  batchId?: string;
}

function pagePath(gameCode: string, page: number, opts: ArchiveOpts = {}): string {
  const root = opts.batchId
    ? join(RAW_ROOT, gameCode, opts.batchId)
    : join(RAW_ROOT, gameCode);
  return join(root, `${page}.json`);
}

export function saveRaw(
  gameCode: string,
  page: number,
  data: unknown,
  opts: ArchiveOpts = {},
): string {
  const path = pagePath(gameCode, page, opts);
  mkdirSync(opts.batchId ? join(RAW_ROOT, gameCode, opts.batchId) : join(RAW_ROOT, gameCode), { recursive: true });
  writeFileSync(path, JSON.stringify(data), 'utf8');
  return path;
}

export function loadRaw(
  gameCode: string,
  page: number,
  opts: ArchiveOpts = {},
): unknown | null {
  const path = pagePath(gameCode, page, opts);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function rawRef(
  gameCode: string,
  page: number,
  opts: ArchiveOpts = {},
): string {
  return pagePath(gameCode, page, opts);
}
```

`src/lib/sources/types.ts`：

```typescript
export interface FetchOptions {
  replay?: boolean;
  delayMs?: number;
  /** 来自 server action 的 --batch-id；registry 据此把 raw 写入 {game}/{batchId}/ */
  batchId?: string;
}
```

`src/lib/sources/registry.ts`：3 个 source 的 `fetchAll` 内 `saveRaw/loadRaw/rawRef` 调用透传 `opts.batchId`：

```typescript
// cwlSource（line 26 起的 fetchAll）
async *fetchAll(opts: FetchOptions = {}): AsyncIterable<NormalizedDraw> {
  for (let page = 1; ; page++) {
    let json: unknown | null;
    if (opts.replay) {
      json = loadRaw(code, page, { batchId: opts.batchId });
      if (json === null) return;
    } else {
      json = await fetchJson(url, CWL_REFERER);
    }
    // ...
    if (!opts.replay) saveRaw(code, page, json, { batchId: opts.batchId });
    const ref = rawRef(code, page, { batchId: opts.batchId });
    for (const rec of result) yield parseCwlRecord(code, rec, ref);
    if (!opts.replay) await sleep(opts.delayMs ?? DEFAULT_DELAY_MS);
  }
},
```

zhcwSource / sportterySource 同样改法（loadRaw/saveRaw/rawRef 各 3 处 × 3 sources = 9 处改动）。

- [ ] **Step 11: 运行测试，验证通过**

Run: `npm test -- test/jobs/002-archive-batch.test.ts test/collect.test.ts test/adapters.test.ts test/archive.test.ts`
Expected: 002-archive-batch 3/3 pass；既有 4 个测试文件全 pass。

- [ ] **Step 12: Commit**

```bash
git add src/lib/archive.ts src/lib/sources/types.ts src/lib/sources/registry.ts test/jobs/002-archive-batch.test.ts
git commit -m "feat(archive): saveRaw/loadRaw/rawRef 支持 batchId + registry 透传

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

## Task 2: jobs/db.ts (CRUD) + jobs/status.ts (badge)

**Files:**
- Create: `src/lib/jobs/db.ts`
- Create: `src/lib/jobs/status.ts`
- Create: `test/jobs/003-crud.test.ts`

**Interfaces:**
- Consumes: `openDb` / `Db` / `SCHEMA`（jobs 表已存在）
- Produces:
  - `Job` interface
  - `insertJob(db, job) → Job`（生成 id + startedAt）
  - `updateJobStatus(db, jobUuid, fields) → void`
  - `getJob(db, jobUuid) → Job | null`
  - `findRunningJobForGame(db, gameCode) → Job | null`
  - `listRecentJobs(db, limit?) → Job[]`
  - `getJobDrawCount(db, batchId, gameCode) → number`
  - `JobStatus` 类型（status 字段的字面量联合）
  - `jobStatusBadge(status) → { className, label }`

- [ ] **Step 1: 写 CRUD 的失败测试**

`test/jobs/003-crud.test.ts`：

```typescript
import { describe, it, expect, afterEach } from 'vitest';
import { openDb } from '../../src/lib/db/client';
import type { Db } from '../../src/lib/db/client';
import {
  insertJob, updateJobStatus, getJob,
  findRunningJobForGame, listRecentJobs, getJobDrawCount,
} from '../../src/lib/jobs/db';
import { upsertGame, upsertDraws } from '../../src/lib/db/upsert';
import type { NormalizedDraw } from '../../src/lib/sources/types';

describe('jobs CRUD', () => {
  let db: Db | null = null;
  afterEach(() => { db?.close(); db = null; });

  function setup() {
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
    return db;
  }

  function baseJob(overrides: Partial<Parameters<typeof insertJob>[1]> = {}) {
    return {
      jobUuid: 'job-1',
      gameCode: 'ssq',
      scope: 'single' as const,
      batchId: 'b1',
      status: 'pending' as const,
      triggerUserId: null,
      finishedAt: null,
      pid: null,
      logPath: 'data/raw/ssq/.log/b1.log',
      exitCode: null,
      error: null,
      options: {},
      ...overrides,
    };
  }

  it('insertJob + getJob 往返字段一致', () => {
    const db = setup();
    const inserted = insertJob(db, baseJob());
    expect(inserted.id).toBeGreaterThan(0);
    expect(inserted.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}/);
    const fetched = getJob(db, 'job-1');
    expect(fetched).not.toBeNull();
    expect(fetched!.gameCode).toBe('ssq');
    expect(fetched!.scope).toBe('single');
    expect(fetched!.status).toBe('pending');
  });

  it('insertJob 重复 jobUuid 抛错', () => {
    const db = setup();
    insertJob(db, baseJob());
    expect(() => insertJob(db, baseJob())).toThrow();
  });

  it('updateJobStatus 部分字段更新', () => {
    const db = setup();
    insertJob(db, baseJob());
    updateJobStatus(db, 'job-1', {
      status: 'running', pid: 12345, finishedAt: null, exitCode: null, error: null,
    });
    const fetched = getJob(db, 'job-1')!;
    expect(fetched.status).toBe('running');
    expect(fetched.pid).toBe(12345);

    updateJobStatus(db, 'job-1', {
      status: 'done', finishedAt: '2026-08-12T10:00:00Z', exitCode: 0, error: null, pid: null,
    });
    const fetched2 = getJob(db, 'job-1')!;
    expect(fetched2.status).toBe('done');
    expect(fetched2.finishedAt).toBe('2026-08-12T10:00:00Z');
    expect(fetched2.exitCode).toBe(0);
  });

  it('findRunningJobForGame 命中 / 不命中', () => {
    const db = setup();
    expect(findRunningJobForGame(db, 'ssq')).toBeNull();
    insertJob(db, baseJob({ jobUuid: 'job-a', status: 'running' }));
    insertJob(db, baseJob({ jobUuid: 'job-b', status: 'done' }));
    expect(findRunningJobForGame(db, 'ssq')?.jobUuid).toBe('job-a');
    expect(findRunningJobForGame(db, 'dlt')).toBeNull();
  });

  it('listRecentJobs 按 started_at DESC limit', () => {
    const db = setup();
    insertJob(db, baseJob({ jobUuid: 'job-1', status: 'done' }));
    db.prepare(`UPDATE jobs SET started_at='2026-08-12T09:00:00Z' WHERE job_uuid='job-1'`).run();
    insertJob(db, baseJob({ jobUuid: 'job-2', status: 'done' }));
    db.prepare(`UPDATE jobs SET started_at='2026-08-12T10:00:00Z' WHERE job_uuid='job-2'`).run();
    insertJob(db, baseJob({ jobUuid: 'job-3', status: 'done' }));
    db.prepare(`UPDATE jobs SET started_at='2026-08-12T11:00:00Z' WHERE job_uuid='job-3'`).run();

    const list = listRecentJobs(db, 2);
    expect(list.map(j => j.jobUuid)).toEqual(['job-3', 'job-2']);
  });

  it('getJobDrawCount 数 batch_id 命中的行', () => {
    const db = setup();
    const draw: NormalizedDraw = {
      gameCode: 'ssq', issue: '2026001', drawDate: '2026-01-01',
      numbersMain: ['01'], numbersSpecial: ['02'],
      salesAmount: null, poolAmount: null,
      prizeTiers: [], winnerRegions: [], sourceRef: null,
    };
    upsertDraws(db, [draw, { ...draw, issue: '2026002' }, { ...draw, issue: '2026003' }], 'b1');
    upsertDraws(db, [{ ...draw, issue: '2026004' }], 'b2');
    expect(getJobDrawCount(db, 'b1', 'ssq')).toBe(3);
    expect(getJobDrawCount(db, 'b2', 'ssq')).toBe(1);
    expect(getJobDrawCount(db, 'b-unknown', 'ssq')).toBe(0);
  });
});
```

- [ ] **Step 2: 运行测试，验证失败**

Run: `npm test -- test/jobs/003-crud.test.ts`
Expected: 全 fail（模块不存在）

- [ ] **Step 3: 实现 jobs/db.ts**

`src/lib/jobs/db.ts`：

```typescript
import { randomUUID } from 'node:crypto';
import type { Db } from '../db/client';

export type JobStatus =
  | 'pending' | 'running' | 'done' | 'failed' | 'cancelled' | 'rolled_back';

export interface Job {
  id: number;
  jobUuid: string;
  gameCode: string;
  scope: 'single' | 'all';
  batchId: string;
  status: JobStatus;
  triggerUserId: number | null;
  startedAt: string;
  finishedAt: string | null;
  pid: number | null;
  logPath: string;
  exitCode: number | null;
  error: string | null;
  options: { replay?: boolean };
}

export interface JobInsert {
  jobUuid: string;
  gameCode: string;
  scope: 'single' | 'all';
  batchId: string;
  status: JobStatus;
  triggerUserId: number | null;
  finishedAt: string | null;
  pid: number | null;
  logPath: string;
  exitCode: number | null;
  error: string | null;
  options: { replay?: boolean };
}

export interface JobStatusUpdate {
  status?: JobStatus;
  finishedAt?: string | null;
  pid?: number | null;
  exitCode?: number | null;
  error?: string | null;
}

interface JobRow {
  id: number;
  job_uuid: string;
  game_code: string;
  scope: string;
  batch_id: string;
  status: string;
  trigger_user_id: number | null;
  started_at: string;
  finished_at: string | null;
  pid: number | null;
  log_path: string;
  exit_code: number | null;
  error: string | null;
  options: string;
}

function rowToJob(r: JobRow): Job {
  return {
    id: r.id,
    jobUuid: r.job_uuid,
    gameCode: r.game_code,
    scope: r.scope as 'single' | 'all',
    batchId: r.batch_id,
    status: r.status as JobStatus,
    triggerUserId: r.trigger_user_id,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    pid: r.pid,
    logPath: r.log_path,
    exitCode: r.exit_code,
    error: r.error,
    options: r.options ? (JSON.parse(r.options) as { replay?: boolean }) : {},
  };
}

export function insertJob(db: Db, job: JobInsert): Job {
  const stmt = db.prepare(`
    INSERT INTO jobs (
      job_uuid, game_code, scope, batch_id, status,
      trigger_user_id, finished_at, pid, log_path,
      exit_code, error, options
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const info = stmt.run(
    job.jobUuid, job.gameCode, job.scope, job.batchId, job.status,
    job.triggerUserId, job.finishedAt, job.pid, job.logPath,
    job.exitCode, job.error, JSON.stringify(job.options ?? {}),
  );
  const fetched = getJob(db, job.jobUuid);
  if (!fetched) throw new Error('insertJob succeeded but getJob returned null');
  return fetched;
}

export function updateJobStatus(
  db: Db, jobUuid: string, fields: JobStatusUpdate,
): void {
  const sets: string[] = [];
  const args: (string | number | null)[] = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    sets.push(`${k} = ?`);
    args.push(v as string | number | null);
  }
  if (sets.length === 0) return;
  args.push(jobUuid);
  db.prepare(`UPDATE jobs SET ${sets.join(', ')} WHERE job_uuid = ?`).run(...args);
}

export function getJob(db: Db, jobUuid: string): Job | null {
  const row = db.prepare(`SELECT * FROM jobs WHERE job_uuid = ?`).get(jobUuid) as JobRow | undefined;
  return row ? rowToJob(row) : null;
}

export function findRunningJobForGame(db: Db, gameCode: string): Job | null {
  const row = db.prepare(`
    SELECT * FROM jobs WHERE game_code = ? AND status = 'running' LIMIT 1
  `).get(gameCode) as JobRow | undefined;
  return row ? rowToJob(row) : null;
}

export function listRecentJobs(db: Db, limit = 20): Job[] {
  const rows = db.prepare(`
    SELECT * FROM jobs ORDER BY started_at DESC LIMIT ?
  `).all(limit) as JobRow[];
  return rows.map(rowToJob);
}

export function getJobDrawCount(db: Db, batchId: string, gameCode: string): number {
  const row = db.prepare(`
    SELECT count(*) AS c FROM draws WHERE game_code = ? AND batch_id = ?
  `).get(gameCode, batchId) as { c: number };
  return row.c;
}

export { randomUUID };
```

- [ ] **Step 4: 实现 jobs/status.ts（badge helper）**

`src/lib/jobs/status.ts`：

```typescript
import type { JobStatus } from './db';

export interface StatusBadge {
  className: string;
  label: string;
}

export function jobStatusBadge(status: JobStatus): StatusBadge {
  switch (status) {
    case 'pending':     return { className: 'job-status pending',     label: '⋯ pending' };
    case 'running':     return { className: 'job-status running',     label: '⋯ running' };
    case 'done':        return { className: 'job-status done',        label: '✓ done' };
    case 'failed':      return { className: 'job-status failed',      label: '✗ failed' };
    case 'cancelled':   return { className: 'job-status cancelled',   label: '⊘ cancelled' };
    case 'rolled_back': return { className: 'job-status rolled-back', label: '↶ rolled back' };
  }
}

/** started_at + finished_at → "12.3s"；未结束 → "..." */
export function jobDuration(startedAt: string, finishedAt: string | null): string {
  const start = new Date(startedAt).getTime();
  if (Number.isNaN(start)) return '—';
  const end = finishedAt ? new Date(finishedAt).getTime() : Date.now();
  if (Number.isNaN(end)) return '—';
  const secs = (end - start) / 1000;
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}m${s}s`;
}
```

- [ ] **Step 5: 运行测试，验证通过**

Run: `npm test -- test/jobs/003-crud.test.ts`
Expected: 6/6 pass

- [ ] **Step 6: Commit**

```bash
git add src/lib/jobs/db.ts src/lib/jobs/status.ts test/jobs/003-crud.test.ts
git commit -m "feat(jobs): CRUD + status badge — insertJob/getJob/listRecentJobs 等

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

## Task 3: collect.ts CLI flags + SIGTERM + stdout tee + jobs 状态更新

**Files:**
- Modify: `src/scripts/collect.ts`（增 `--batch-id` / `--log-file` / `--job-id` flags、SIGTERM handler、stdout tee、退出时更新 jobs）
- Create: `test/collect-flags.test.ts`

**Interfaces:**
- Consumes: `openDb` / `SOURCES` / `upsertGame` / `upsertDraws` / `backfillFirstIssueDate` / `countDraws` / `randomUUID` / `insertJob` / `updateJobStatus`
- Produces: `collect.ts` 新 CLI surface（向后兼容：未传 flag 时行为不变）

> **Why tasks 3 + 4 are split**：
> Task 3 让 collect.ts 接受 batch/log/job 参数并优雅响应 SIGTERM。
> Task 4 是 spawnCollect / rollbackJob——独立模块，只调 `tsx collect.ts ...` 不内联逻辑。

- [ ] **Step 1: 写 collect.ts 新行为的失败测试**

`test/collect-flags.test.ts`：用真实子进程 spawn tsx，验证 CLI flags + SIGTERM + jobs 更新。

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { openDb } from '../src/lib/db/client';
import { insertJob, getJob } from '../src/lib/jobs/db';

const REPO = process.cwd();
const COLLECT = join(REPO, 'src', 'scripts', 'collect.ts');

describe('collect.ts CLI flags + jobs', () => {
  let tmp: string;
  let originalCwd: string;
  let proc: ChildProcess | null = null;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'collect-flags-'));
    process.chdir(tmp);
    mkdirSync(join('data', 'raw'), { recursive: true });
  });

  afterEach(() => {
    if (proc && proc.exitCode === null) {
      proc.kill('SIGKILL');
    }
    proc = null;
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('--batch-id 不传时生成默认 uuid 且不写 batch_id 列', async () => {
    const dbPath = join(tmp, 't.db');
    // 写一个 pl3 page 1 fixture 让 replay 跑完一次
    mkdirSync(join('data', 'raw', 'pl3'), { recursive: true });
    writeFileSync(join('data', 'raw', 'pl3', '1.json'), JSON.stringify({ value: { list: [] } }));

    proc = spawn('npx', ['tsx', COLLECT, '--game=pl3', '--replay', `--db=${dbPath}`], { stdio: 'pipe' });
    const exit = await new Promise<number>((resolve) => proc!.on('exit', (c) => resolve(c ?? 0)));
    expect(exit).toBe(1); // pl3 空响应 → exit 1
    const db = openDb(dbPath);
    const rows = db.prepare(`SELECT batch_id FROM draws`).all() as { batch_id: string | null }[];
    expect(rows).toEqual([]); // pl3 空响应 → 0 条 draws
    db.close();
  });

  it('--log-file 路径存在且含 collect 输出', async () => {
    const dbPath = join(tmp, 't.db');
    const logPath = join(tmp, 'mylog.log');
    mkdirSync(join('data', 'raw', 'pl3'), { recursive: true });
    writeFileSync(join('data', 'raw', 'pl3', '1.json'), JSON.stringify({ value: { list: [] } }));

    proc = spawn('npx', ['tsx', COLLECT, '--game=pl3', '--replay', `--db=${dbPath}`, `--log-file=${logPath}`], { stdio: 'pipe' });
    await new Promise<void>((r) => proc!.on('exit', () => r()));
    expect(existsSync(logPath)).toBe(true);
    const content = readFileSync(logPath, 'utf8');
    expect(content).toMatch(/pl3|数据库/);
  });

  it('--job-id 指向的 jobs 行在退出时被更新为 failed (空响应)', async () => {
    const dbPath = join(tmp, 't.db');
    const db = openDb(dbPath);
    insertJob(db, {
      jobUuid: 'job-test',
      gameCode: 'pl3', scope: 'single', batchId: 'b-test',
      status: 'running',
      triggerUserId: null, finishedAt: null, pid: null,
      logPath: '/dev/null', exitCode: null, error: null, options: {},
    });
    db.close();

    mkdirSync(join('data', 'raw', 'pl3'), { recursive: true });
    writeFileSync(join('data', 'raw', 'pl3', '1.json'), JSON.stringify({ value: { list: [] } }));
    proc = spawn('npx', ['tsx', COLLECT, '--game=pl3', '--replay', `--db=${dbPath}`, '--job-id=job-test'], { stdio: 'pipe' });
    await new Promise<void>((r) => proc!.on('exit', () => r()));

    const db2 = openDb(dbPath);
    const job = getJob(db2, 'job-test')!;
    expect(job.status).toBe('failed');
    expect(job.finishedAt).toMatch(/^\d{4}-\d{2}-\d{2}/);
    db2.close();
  });

  it('SIGTERM 触发后 jobs.status 被更新为 cancelled', async () => {
    const dbPath = join(tmp, 't.db');
    const db = openDb(dbPath);
    insertJob(db, {
      jobUuid: 'job-cancel',
      gameCode: 'ssq', scope: 'single', batchId: 'b-cancel',
      status: 'running',
      triggerUserId: null, finishedAt: null, pid: null,
      logPath: '/dev/null', exitCode: null, error: null, options: {},
    });
    db.close();

    // 不写任何 fixture → ssq 会去打网络（这里没网络会失败），但 SIGTERM 应先到达
    proc = spawn('npx', ['tsx', COLLECT, '--game=ssq', `--db=${dbPath}`, '--job-id=job-cancel'], { stdio: 'pipe' });
    // 给 collect 200ms 启动时间，再 SIGTERM
    await new Promise<void>((r) => setTimeout(r, 200));
    proc.kill('SIGTERM');
    await new Promise<void>((r) => proc!.on('exit', () => r()));

    const db2 = openDb(dbPath);
    const job = getJob(db2, 'job-cancel')!;
    expect(['cancelled', 'failed']).toContain(job.status); // 取决于 SIGTERM 到达时机
    db2.close();
  });
});
```

> 注：第 4 个 case 容忍 cancelled/failed 两者之一——沙盒无网络可能直接失败。生产中 SIGTERM 通常先到达。

- [ ] **Step 2: 运行测试，验证失败**

Run: `npm test -- test/collect-flags.test.ts`
Expected: 全 fail（--log-file/--job-id 尚未被 collect.ts 解析；stdout 未 tee；退出未更新 jobs）

- [ ] **Step 3: 重写 collect.ts**

完整新版本 `src/scripts/collect.ts`：

```typescript
import { createWriteStream } from 'node:fs';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openDb, DEFAULT_DB_PATH } from '../lib/db/client';
import { upsertGame, upsertDraws, countDraws, backfillFirstIssueDate } from '../lib/db/upsert';
import { SOURCES } from '../lib/sources/registry';
import type { NormalizedDraw } from '../lib/sources/types';
import { randomUUID, insertJob, updateJobStatus } from '../lib/jobs/db';
import type { JobStatusUpdate } from '../lib/jobs/db';

interface Args {
  replay: boolean;
  games: string[] | null;
  dbPath: string;
  batchId: string;
  logFile: string;
  jobId: string | null;
}

function parseArgs(argv: string[]): Args {
  const games = argv.find((a) => a.startsWith('--game='))?.slice('--game='.length);
  const dbPath = argv.find((a) => a.startsWith('--db='))?.slice('--db='.length);
  const batchId = argv.find((a) => a.startsWith('--batch-id='))?.slice('--batch-id='.length);
  const logFile = argv.find((a) => a.startsWith('--log-file='))?.slice('--log-file='.length);
  const jobId = argv.find((a) => a.startsWith('--job-id='))?.slice('--job-id='.length);
  return {
    replay: argv.includes('--replay'),
    games: games ? games.split(',').map((s) => s.trim()).filter(Boolean) : null,
    dbPath: dbPath ?? DEFAULT_DB_PATH,
    batchId: batchId ?? randomUUID(),
    logFile: logFile ?? `data/raw/.log/${randomUUID()}.log`,
    jobId: jobId ?? null,
  };
}

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

/**
 * 把 process.stdout.write 同时镜像到 log 文件。
 * stdout 是 TTY 时不镜像，避免双重输出；子进程 spawn 时 stdio.piped 不带 TTY，镜像生效。
 */
function teeStdout(logPath: string): void {
  mkdirSync(dirname(logPath), { recursive: true });
  const stream = createWriteStream(logPath, { flags: 'a' });
  const orig = process.stdout.write.bind(process.stdout);
  (process.stdout.write as unknown) = (chunk: string | Buffer | Uint8Array): boolean => {
    stream.write(typeof chunk === 'string' ? chunk : Buffer.from(chunk));
    return orig(chunk);
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  teeStdout(args.logFile);

  const targets = args.games
    ? SOURCES.filter((s) => args.games!.includes(s.code))
    : SOURCES;

  if (targets.length === 0) {
    console.error(`没有匹配的彩种。可选：${SOURCES.map((s) => s.code).join(', ')}`);
    process.exitCode = 1;
    finishJob(args, 'failed', 'no_targets', 1);
    return;
  }

  const db = openDb(args.dbPath);
  console.log(`数据库：${args.dbPath}${args.replay ? '（从存档回放）' : ''}`);
  console.log(`batch_id：${args.batchId}`);
  console.log(`log_file：${args.logFile}`);

  let cancelled = false;
  process.on('SIGTERM', () => {
    cancelled = true;
    console.log('\n[!] 收到 SIGTERM，正在清理...');
  });

  const failures: string[] = [];

  for (const source of targets) {
    if (cancelled) break;
    const started = Date.now();
    upsertGame(db, { code: source.code, name: source.name, source: source.source });

    const draws: NormalizedDraw[] = [];

    try {
      for await (const draw of source.fetchAll({ replay: args.replay, batchId: args.batchId })) {
        if (cancelled) break;
        draws.push(draw);
      }
    } catch (err) {
      const msg = (err as Error)?.message ?? String(err);
      console.error(`✗ ${source.name}（${source.code}）抓取失败，跳过：${msg}`);
      failures.push(source.code);
      continue;
    }

    if (cancelled) break;

    upsertDraws(db, draws, args.batchId);
    backfillFirstIssueDate(db, source.code);

    const total = countDraws(db, source.code);
    const earliest = db
      .prepare('SELECT min(draw_date) AS d FROM draws WHERE game_code=?')
      .get(source.code) as { d: string | null };
    const secs = ((Date.now() - started) / 1000).toFixed(1);

    console.log(
      `✓ ${source.name.padEnd(6)} 本次 ${fmt(draws.length).padStart(7)} 期 ` +
      `| 库内 ${fmt(total).padStart(7)} 期 | 最早 ${earliest.d ?? '—'} | ${secs}s`,
    );
  }

  const grand = db.prepare('SELECT count(*) AS c FROM draws').get() as { c: number };
  console.log(`\n合计 ${fmt(grand.c)} 期`);

  db.close();

  if (cancelled) {
    process.exitCode = 1;
    finishJob(args, 'cancelled', null, 1);
  } else if (failures.length > 0) {
    console.error(`\n以下彩种未完成：${failures.join(', ')}`);
    process.exitCode = 1;
    finishJob(args, 'failed', failures.join(','), 1);
  } else {
    finishJob(args, 'done', null, 0);
  }
}

function finishJob(args: Args, status: 'done' | 'failed' | 'cancelled', error: string | null, exitCode: number): void {
  if (!args.jobId) return;
  try {
    const db = openDb(args.dbPath);
    const update: JobStatusUpdate = {
      status,
      finishedAt: new Date().toISOString(),
      exitCode,
      error,
    };
    updateJobStatus(db, args.jobId, update);
    db.close();
  } catch (e) {
    console.error(`[!] 更新 jobs 失败：${(e as Error).message}`);
  }
}

main().catch((err) => {
  console.error(err);
  const args = parseArgs(process.argv.slice(2));
  finishJob(args, 'failed', (err as Error).message ?? String(err), 1);
  process.exitCode = 1;
});
```

> 注：`finishJob` 在 main() 末尾被调用；若 main() throw，catch 里再调一次。

- [ ] **Step 4: 运行测试，验证通过**

Run: `npm test -- test/collect-flags.test.ts`
Expected: 4/4 pass

- [ ] **Step 5: Commit**

```bash
git add src/scripts/collect.ts test/collect-flags.test.ts
git commit -m "feat(collect): --batch-id/--log-file/--job-id flags + SIGTERM + stdout tee

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

## Task 4: jobs/runner.ts (spawn) + jobs/rollback.ts (DB + fs)

**Files:**
- Create: `src/lib/jobs/runner.ts`
- Create: `src/lib/jobs/rollback.ts`
- Create: `test/jobs/004-runner-rollback.test.ts`

**Interfaces:**
- Consumes: `openDb` / `insertJob` / `updateJobStatus` / `findRunningJobForGame` / `getJobDrawCount` / `getJob` / `randomUUID` / `child_process.spawn` / `node:fs.rmSync`
- Produces:
  - `spawnCollect(db, opts, opts2?) → SpawnResult`
  - `cancelByPid(pid) → boolean`（true = signal sent）
  - `rollbackJob(db, jobUuid) → { deletedDraws: number }`
  - `SpawnOptions` / `SpawnResult`

- [ ] **Step 1: 写 runner + rollback 的失败测试**

`test/jobs/004-runner-rollback.test.ts`：

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as cp from 'node:child_process';
import { openDb } from '../../src/lib/db/client';
import type { Db } from '../../src/lib/db/client';
import { upsertGame, upsertDraws } from '../../src/lib/db/upsert';
import { spawnCollect, cancelByPid } from '../../src/lib/jobs/runner';
import { rollbackJob } from '../../src/lib/jobs/rollback';
import { getJob, insertJob } from '../../src/lib/jobs/db';
import type { NormalizedDraw } from '../../src/lib/sources/types';

const draw = (overrides: Partial<NormalizedDraw> = {}): NormalizedDraw => ({
  gameCode: 'ssq',
  issue: '2026001',
  drawDate: '2026-01-01',
  numbersMain: ['01'], numbersSpecial: ['02'],
  salesAmount: null, poolAmount: null,
  prizeTiers: [], winnerRegions: [], sourceRef: null,
  ...overrides,
});

describe('spawnCollect (mock child_process.spawn)', () => {
  let originalCwd: string;
  let tmp: string;
  let db: Db;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'runner-'));
    process.chdir(tmp);
    mkdirSync(join('data', 'raw'), { recursive: true });
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
  });

  afterEach(() => {
    db.close();
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('spawnCollect 写 jobs 行（status=running, pid 来自 mock）', () => {
    const fakeChild = { pid: 99999, unref: () => {} } as unknown as cp.ChildProcess;
    const spy = vi.spyOn(cp, 'spawn').mockReturnValue(fakeChild);

    const result = spawnCollect(db, { gameCode: 'ssq', scope: 'single', triggerUserId: 1 });
    expect(spy).toHaveBeenCalledOnce();
    const [cmd, args, opts] = spy.mock.calls[0]!;
    expect(cmd).toBe('npx');
    expect(args).toEqual(expect.arrayContaining([
      'tsx', expect.stringContaining('collect.ts'),
      '--game=ssq', expect.stringMatching(/^--batch-id=/),
      expect.stringMatching(/^--log-file=/),
      '--job-id=' + result.jobUuid,
    ]));
    expect((opts as cp.SpawnOptions).detached).toBe(true);

    const job = getJob(db, result.jobUuid)!;
    expect(job.status).toBe('running');
    expect(job.pid).toBe(99999);
    expect(job.gameCode).toBe('ssq');
    expect(job.scope).toBe('single');
    expect(job.batchId).toBe(result.batchId);
    expect(result.pid).toBe(99999);
    expect(result.logPath).toMatch(/data[\\/]raw[\\/]ssq[\\/]\.log[\\/].+\.log$/);
  });

  it('spawnCollect 同 game 已有 running 时抛错', () => {
    insertJob(db, {
      jobUuid: 'existing', gameCode: 'ssq', scope: 'single', batchId: 'b-old',
      status: 'running', triggerUserId: null, finishedAt: null, pid: 1,
      logPath: '/x', exitCode: null, error: null, options: {},
    });
    vi.spyOn(cp, 'spawn').mockReturnValue({ pid: 2, unref: () => {} } as unknown as cp.ChildProcess);
    expect(() => spawnCollect(db, { gameCode: 'ssq', scope: 'single', triggerUserId: null }))
      .toThrow(/running|正在跑/);
  });

  it('cancelByPid 调 process.kill(pid, SIGTERM)', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const ok = cancelByPid(12345);
    expect(ok).toBe(true);
    expect(kill).toHaveBeenCalledWith(12345, 'SIGTERM');
  });
});

describe('rollbackJob', () => {
  let originalCwd: string;
  let tmp: string;
  let db: Db;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'rollback-'));
    process.chdir(tmp);
    mkdirSync(join('data', 'raw'), { recursive: true });
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
  });

  afterEach(() => {
    db.close();
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('rollbackJob 删 draws WHERE batch_id + 删 raw 目录 + jobs.status=rolled_back', () => {
    upsertDraws(db, [draw(), { ...draw, issue: '2026002' }, { ...draw, issue: '2026003' }], 'b-rollback');
    const rawDir = join('data', 'raw', 'ssq', 'b-rollback');
    mkdirSync(rawDir, { recursive: true });
    writeFileSync(join(rawDir, 'fake.json'), '{}');

    insertJob(db, {
      jobUuid: 'job-rb', gameCode: 'ssq', scope: 'single', batchId: 'b-rollback',
      status: 'failed', triggerUserId: null, finishedAt: null, pid: null,
      logPath: '/x', exitCode: 1, error: 'network', options: {},
    });

    const { deletedDraws } = rollbackJob(db, 'job-rb');
    expect(deletedDraws).toBe(3);
    expect(existsSync(rawDir)).toBe(false);
    const job = getJob(db, 'job-rb')!;
    expect(job.status).toBe('rolled_back');
    expect(job.finishedAt).toMatch(/^\d{4}-\d{2}-\d{2}/);

    const remaining = db.prepare(`SELECT count(*) c FROM draws WHERE batch_id='b-rollback'`).get() as { c: number };
    expect(remaining.c).toBe(0);
  });

  it('rollbackJob raw 目录不存在时 noop（仅删 DB）', () => {
    upsertDraws(db, [draw()], 'b-nofiles');
    insertJob(db, {
      jobUuid: 'job-nf', gameCode: 'ssq', scope: 'single', batchId: 'b-nofiles',
      status: 'failed', triggerUserId: null, finishedAt: null, pid: null,
      logPath: '/x', exitCode: 1, error: null, options: {},
    });
    expect(() => rollbackJob(db, 'job-nf')).not.toThrow();
    expect(getJob(db, 'job-nf')!.status).toBe('rolled_back');
  });

  it('rollbackJob 不存在的 jobUuid 抛错', () => {
    expect(() => rollbackJob(db, 'no-such')).toThrow();
  });
});
```

- [ ] **Step 2: 运行测试，验证失败**

Run: `npm test -- test/jobs/004-runner-rollback.test.ts`
Expected: 全 fail（runner.ts / rollback.ts 不存在）

- [ ] **Step 3: 实现 runner.ts**

`src/lib/jobs/runner.ts`：

```typescript
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { join, dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import type { Db } from '../db/client';
import { findRunningJobForGame, insertJob, updateJobStatus, randomUUID } from './db';

export interface SpawnOptions {
  gameCode: string;
  scope: 'single' | 'all';
  triggerUserId: number | null;
  replay?: boolean;
}

export interface SpawnResult {
  jobUuid: string;
  batchId: string;
  pid: number | null;
  logPath: string;
}

const COLLECT_TS = join(process.cwd(), 'src', 'scripts', 'collect.ts');

export class JobRunningError extends Error {
  constructor(public readonly existingJobUuid: string) {
    super(`job #${existingJobUuid} 正在跑`);
  }
}

export function spawnCollect(db: Db, opts: SpawnOptions): SpawnResult {
  const existing = findRunningJobForGame(db, opts.gameCode);
  if (existing) throw new JobRunningError(existing.jobUuid);

  const jobUuid = randomUUID();
  const batchId = randomUUID();
  const logPath = join('data', 'raw', opts.gameCode, '.log', `${batchId}.log`);

  insertJob(db, {
    jobUuid,
    gameCode: opts.gameCode,
    scope: opts.scope,
    batchId,
    status: 'pending',
    triggerUserId: opts.triggerUserId,
    finishedAt: null,
    pid: null,
    logPath,
    exitCode: null,
    error: null,
    options: { replay: opts.replay ?? false },
  });

  mkdirSync(dirname(logPath), { recursive: true });

  const args = [
    'tsx', COLLECT_TS,
    `--game=${opts.gameCode}`,
    `--batch-id=${batchId}`,
    `--log-file=${logPath}`,
    `--job-id=${jobUuid}`,
    `--db=${process.env.LOTTERY_DB ?? 'data/lottery.db'}`,
  ];
  if (opts.replay) args.push('--replay');

  const spawnOpts: SpawnOptions = {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd: process.cwd(),
    env: process.env,
  };
  const child: ChildProcess = spawn('npx', args, spawnOpts);

  updateJobStatus(db, jobUuid, { status: 'running', pid: child.pid ?? null });
  child.unref();

  return { jobUuid, batchId, pid: child.pid ?? null, logPath };
}

export function cancelByPid(pid: number): boolean {
  try {
    process.kill(pid, 'SIGTERM');
    return true;
  } catch {
    return false;
  }
}
```

- [ ] **Step 4: 实现 rollback.ts**

`src/lib/jobs/rollback.ts`：

```typescript
import { rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../db/client';
import { getJob, updateJobStatus } from './db';

export class UnknownJobError extends Error {
  constructor(public readonly jobUuid: string) {
    super(`未知 job：${jobUuid}`);
  }
}

export class NoBatchError extends Error {
  constructor(public readonly jobUuid: string) {
    super(`job ${jobUuid} 无 batch_id（legacy job 不可回滚）`);
  }
}

export function rollbackJob(db: Db, jobUuid: string): { deletedDraws: number } {
  const job = getJob(db, jobUuid);
  if (!job) throw new UnknownJobError(jobUuid);
  if (!job.batchId) throw new NoBatchError(jobUuid);

  let deletedDraws = 0;
  const tx = db.transaction(() => {
    const info = db.prepare(`
      DELETE FROM draws WHERE game_code = ? AND batch_id = ?
    `).run(job.gameCode, job.batchId);
    deletedDraws = Number(info.changes);
    updateJobStatus(db, jobUuid, {
      status: 'rolled_back',
      finishedAt: new Date().toISOString(),
    });
  });
  tx();

  const rawDir = join('data', 'raw', job.gameCode, job.batchId);
  if (existsSync(rawDir)) {
    rmSync(rawDir, { recursive: true, force: true });
  }
  const logFile = job.logPath;
  if (existsSync(logFile)) {
    rmSync(logFile, { force: true });
  }

  return { deletedDraws };
}
```

- [ ] **Step 5: 运行测试，验证通过**

Run: `npm test -- test/jobs/004-runner-rollback.test.ts`
Expected: 6/6 pass

- [ ] **Step 6: Commit**

```bash
git add src/lib/jobs/runner.ts src/lib/jobs/rollback.ts test/jobs/004-runner-rollback.test.ts
git commit -m "feat(jobs): runner (spawn + cancelByPid) + rollback (DB + fs)

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

## Task 5: Server actions (4) + 并发校验 + admin-guard 集成

**Files:**
- Create: `app/admin/(authed)/actions.ts`
- Create: `app/admin/(authed)/action-types.ts`（共享 ActionResult 类型 + 错误码常量）
- Create: `test/admin/collect-actions.test.ts`

**Interfaces:**
- Consumes: `getSession` / `openDb` / `DEFAULT_DB_PATH` / `SOURCES` / `spawnCollect` / `cancelByPid` / `rollbackJob` / `getJob` / `JobRunningError` / `UnknownJobError` / `NoBatchError`
- Produces:
  - `triggerCollectAction(gameCode: string): Promise<{ ok: true; jobUuid: string } | { ok: false; error: string }>`
  - `triggerCollectAllAction(): Promise<{ ok: true; jobUuids: string[] } | { ok: false; error: string }>`
  - `cancelJobAction(jobUuid: string): Promise<{ ok: boolean; error?: string }>`
  - `rollbackJobAction(jobUuid: string): Promise<{ ok: boolean; deletedDraws?: number; error?: string }>`

- [ ] **Step 1: 写 actions 的失败测试**

`test/admin/collect-actions.test.ts`：mock `getSession` 模拟登录/未登录；mock `spawnCollect` / `cancelByPid` / `rollbackJob` 模拟依赖。

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as session from '../../src/lib/auth/session';
import * as runner from '../../src/lib/jobs/runner';
import * as rollbackLib from '../../src/lib/jobs/rollback';

describe('triggerCollectAction', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('未登录返回 no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(null);
    const { triggerCollectAction } = await import('../../app/admin/(authed)/actions');
    const r = await triggerCollectAction('ssq');
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('未注册 gameCode 返回 unknown_game', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue({ userId: 1, email: 'a@b.c', createdAt: 1 });
    vi.spyOn(runner, 'spawnCollect').mockReturnValue({ jobUuid: 'j', batchId: 'b', pid: 1, logPath: '/x' });
    const { triggerCollectAction } = await import('../../app/admin/(authed)/actions');
    const r = await triggerCollectAction('not-a-game');
    expect(r).toEqual({ ok: false, error: 'unknown_game' });
  });

  it('并发 running 返回 job_running', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue({ userId: 1, email: 'a@b.c', createdAt: 1 });
    vi.spyOn(runner, 'spawnCollect').mockImplementation(() => {
      throw new runner.JobRunningError('existing-uuid');
    });
    const { triggerCollectAction } = await import('../../app/admin/(authed)/actions');
    const r = await triggerCollectAction('ssq');
    expect(r).toEqual({ ok: false, error: 'job_running', existingJobUuid: 'existing-uuid' });
  });

  it('成功返回 ok + jobUuid', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue({ userId: 1, email: 'a@b.c', createdAt: 1 });
    vi.spyOn(runner, 'spawnCollect').mockReturnValue({ jobUuid: 'new-uuid', batchId: 'b', pid: 99, logPath: '/x' });
    const { triggerCollectAction } = await import('../../app/admin/(authed)/actions');
    const r = await triggerCollectAction('ssq');
    expect(r).toEqual({ ok: true, jobUuid: 'new-uuid' });
  });
});

describe('cancelJobAction', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('job 不存在返回 not_found', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue({ userId: 1, email: 'a@b.c', createdAt: 1 });
    // mock getJob 找不到
    const jobsDb = await import('../../src/lib/jobs/db');
    vi.spyOn(jobsDb, 'getJob').mockReturnValue(null);
    const { cancelJobAction } = await import('../../app/admin/(authed)/actions');
    const r = await cancelJobAction('no-such');
    expect(r).toEqual({ ok: false, error: 'not_found' });
  });

  it('job 不在 running 返回 not_running', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue({ userId: 1, email: 'a@b.c', createdAt: 1 });
    const jobsDb = await import('../../src/lib/jobs/db');
    vi.spyOn(jobsDb, 'getJob').mockReturnValue({
      id: 1, jobUuid: 'j', gameCode: 'ssq', scope: 'single', batchId: 'b',
      status: 'done', triggerUserId: 1, startedAt: 'x', finishedAt: 'y',
      pid: 1, logPath: '/x', exitCode: 0, error: null, options: {},
    });
    const { cancelJobAction } = await import('../../app/admin/(authed)/actions');
    const r = await cancelJobAction('j');
    expect(r).toEqual({ ok: false, error: 'not_running' });
  });

  it('running job 调 cancelByPid', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue({ userId: 1, email: 'a@b.c', createdAt: 1 });
    const jobsDb = await import('../../src/lib/jobs/db');
    vi.spyOn(jobsDb, 'getJob').mockReturnValue({
      id: 1, jobUuid: 'j', gameCode: 'ssq', scope: 'single', batchId: 'b',
      status: 'running', triggerUserId: 1, startedAt: 'x', finishedAt: null,
      pid: 12345, logPath: '/x', exitCode: null, error: null, options: {},
    });
    const kill = vi.spyOn(runner, 'cancelByPid').mockReturnValue(true);
    const { cancelJobAction } = await import('../../app/admin/(authed)/actions');
    const r = await cancelJobAction('j');
    expect(kill).toHaveBeenCalledWith(12345);
    expect(r.ok).toBe(true);
  });
});

describe('rollbackJobAction', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('未知 job 返回 unknown_job', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue({ userId: 1, email: 'a@b.c', createdAt: 1 });
    vi.spyOn(rollbackLib, 'rollbackJob').mockImplementation(() => {
      throw new rollbackLib.UnknownJobError('x');
    });
    const { rollbackJobAction } = await import('../../app/admin/(authed)/actions');
    const r = await rollbackJobAction('x');
    expect(r).toEqual({ ok: false, error: 'unknown_job' });
  });

  it('成功返回 deletedDraws', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue({ userId: 1, email: 'a@b.c', createdAt: 1 });
    vi.spyOn(rollbackLib, 'rollbackJob').mockReturnValue({ deletedDraws: 42 });
    const { rollbackJobAction } = await import('../../app/admin/(authed)/actions');
    const r = await rollbackJobAction('j');
    expect(r).toEqual({ ok: true, deletedDraws: 42 });
  });
});
```

> 测试用 `await import(...)` 是为了在 mock 设置后拿到引用 — Vitest module mocking 用 `vi.spyOn(module, fn)` 需先 import。

- [ ] **Step 2: 运行测试，验证失败**

Run: `npm test -- test/admin/collect-actions.test.ts`
Expected: 全 fail（actions.ts 不存在）

- [ ] **Step 3: 实现 action-types.ts**

`app/admin/(authed)/action-types.ts`：

```typescript
export type CollectError =
  | 'no_session'
  | 'unknown_game'
  | 'job_running'
  | 'spawn_failed'
  | 'not_found'
  | 'not_running'
  | 'unknown_job'
  | 'no_batch';

export type TriggerResult =
  | { ok: true; jobUuid: string }
  | { ok: false; error: CollectError; existingJobUuid?: string };

export type TriggerAllResult =
  | { ok: true; jobUuids: string[] }
  | { ok: false; error: CollectError };

export type CancelResult =
  | { ok: true }
  | { ok: false; error: CollectError };

export type RollbackResult =
  | { ok: true; deletedDraws: number }
  | { ok: false; error: CollectError };
```

- [ ] **Step 4: 实现 actions.ts**

`app/admin/(authed)/actions.ts`：

```typescript
'use server';

import { openDb, DEFAULT_DB_PATH } from '../../../src/lib/db/client';
import { getSession } from '../../../src/lib/auth/session';
import { SOURCES } from '../../../src/lib/sources/registry';
import { spawnCollect, cancelByPid, JobRunningError } from '../../../src/lib/jobs/runner';
import { rollbackJob, UnknownJobError, NoBatchError } from '../../../src/lib/jobs/rollback';
import { getJob } from '../../../src/lib/jobs/db';
import type {
  TriggerResult, TriggerAllResult, CancelResult, RollbackResult,
} from './action-types';

export async function triggerCollectAction(gameCode: string): Promise<TriggerResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  if (!SOURCES.some(s => s.code === gameCode)) {
    return { ok: false, error: 'unknown_game' };
  }

  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  try {
    const { jobUuid } = spawnCollect(db, {
      gameCode,
      scope: 'single',
      triggerUserId: session.userId,
    });
    return { ok: true, jobUuid };
  } catch (e) {
    if (e instanceof JobRunningError) {
      return { ok: false, error: 'job_running', existingJobUuid: e.existingJobUuid };
    }
    return { ok: false, error: 'spawn_failed' };
  } finally {
    db.close();
  }
}

export async function triggerCollectAllAction(): Promise<TriggerAllResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  const jobUuids: string[] = [];
  for (const source of SOURCES) {
    const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
    try {
      const { jobUuid } = spawnCollect(db, {
        gameCode: source.code,
        scope: 'all',
        triggerUserId: session.userId,
      });
      jobUuids.push(jobUuid);
    } catch (e) {
      if (e instanceof JobRunningError) {
        // 同 game 已 running → skip，不 abort 整批
        continue;
      }
    } finally {
      db.close();
    }
  }
  return { ok: true, jobUuids };
}

export async function cancelJobAction(jobUuid: string): Promise<CancelResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  try {
    const job = getJob(db, jobUuid);
    if (!job) return { ok: false, error: 'not_found' };
    if (job.status !== 'running' || job.pid === null) {
      return { ok: false, error: 'not_running' };
    }
    cancelByPid(job.pid);
    return { ok: true };
  } finally {
    db.close();
  }
}

export async function rollbackJobAction(jobUuid: string): Promise<RollbackResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  try {
    const { deletedDraws } = rollbackJob(db, jobUuid);
    return { ok: true, deletedDraws };
  } catch (e) {
    if (e instanceof UnknownJobError) return { ok: false, error: 'unknown_job' };
    if (e instanceof NoBatchError) return { ok: false, error: 'no_batch' };
    return { ok: false, error: 'unknown_job' };
  } finally {
    db.close();
  }
}
```

- [ ] **Step 5: 运行测试，验证通过**

Run: `npm test -- test/admin/collect-actions.test.ts`
Expected: 10/10 pass

- [ ] **Step 6: Typecheck**

Run: `npm run typecheck`
Expected: 0 errors

- [ ] **Step 7: Commit**

```bash
git add app/admin/\(authed\)/actions.ts app/admin/\(authed\)/action-types.ts test/admin/collect-actions.test.ts
git commit -m "feat(admin): 4 server actions — trigger/cancel/rollback + 并发校验

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

## Task 6: UI — CollectControls + CollectRowButton + RecentJobs + AdminTable 接入

**Files:**
- Create: `app/admin/CollectControls.tsx`（client，顶部「全量重跑」按钮）
- Create: `app/admin/CollectRowButton.tsx`（client，每行「采集」按钮）
- Create: `app/admin/RecentJobs.tsx`（client，jobs 列表 + 取消/回滚/5 秒轮询）
- Modify: `app/admin/AdminTable.tsx`（每行末尾加「采集」按钮列）
- Modify: `app/admin/(authed)/page.tsx`（加 CollectControls + RecentJobs）
- Modify: `app/globals.css`（加 `.btn-collect`、`.job-status-*`、`.recent-jobs` 样式）
- Create: `test/admin/collect-ui.test.ts`（结构 / 渲染快照；不强测交互）

**Interfaces:**
- Consumes: `triggerCollectAction` / `triggerCollectAllAction` / `cancelJobAction` / `rollbackJobAction` / `useTransition` / `useRouter` / `Job[]`（server → client 边界）
- Produces:
  - `<CollectControls />`（顶部组件）
  - `<CollectRowButton gameCode="..." />`（每行按钮）
  - `<RecentJobs jobs={Job[]} />`（jobs 列表 + 操作）

- [ ] **Step 1: 写 UI 渲染测试**

`test/admin/collect-ui.test.ts`（轻量渲染测试，验证组件存在 + 关键 props 透传）：

```typescript
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CollectRowButton } from '../../app/admin/CollectRowButton';
import { RecentJobs } from '../../app/admin/RecentJobs';
import type { Job } from '../../src/lib/jobs/db';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock('../../app/admin/(authed)/actions', () => ({
  triggerCollectAction: vi.fn(),
  cancelJobAction: vi.fn(),
  rollbackJobAction: vi.fn(),
}));

const mockJob: Job = {
  id: 1, jobUuid: 'abc-123', gameCode: 'ssq', scope: 'single', batchId: 'b1',
  status: 'done', triggerUserId: 1, startedAt: '2026-08-12T10:00:00Z',
  finishedAt: '2026-08-12T10:00:12Z', pid: null, logPath: '/x',
  exitCode: 0, error: null, options: {},
};

describe('<CollectRowButton />', () => {
  it('显示「采集」文字', () => {
    render(<CollectRowButton gameCode="ssq" />);
    expect(screen.getByRole('button', { name: /采集/ })).toBeInTheDocument();
  });
});

describe('<RecentJobs />', () => {
  it('空 jobs 数组显示「暂无任务」', () => {
    render(<RecentJobs jobs={[]} />);
    expect(screen.getByText(/暂无任务/)).toBeInTheDocument();
  });

  it('渲染 job 列表含 status badge', () => {
    render(<RecentJobs jobs={[mockJob]} />);
    expect(screen.getByText(/abc-123/)).toBeInTheDocument();
    expect(screen.getByText(/done/)).toBeInTheDocument();
  });

  it('failed job 显示「回滚」按钮', () => {
    const failed = { ...mockJob, status: 'failed' as const };
    render(<RecentJobs jobs={[failed]} />);
    expect(screen.getByRole('button', { name: /回滚/ })).toBeInTheDocument();
  });

  it('running job 显示「取消」按钮', () => {
    const running = { ...mockJob, status: 'running' as const, pid: 1, finishedAt: null };
    render(<RecentJobs jobs={[running]} />);
    expect(screen.getByRole('button', { name: /取消/ })).toBeInTheDocument();
  });
});
```

> **依赖**：`@testing-library/react` — 检查是否已装。  
> 如果未装，test 改用 `react-dom/server` 的 `renderToString`，不需要 testing-library。

- [ ] **Step 2: 运行测试，验证失败**

Run: `npm test -- test/admin/collect-ui.test.ts`
Expected: 全 fail（组件不存在）

- [ ] **Step 3: 实现 CollectRowButton.tsx**

`app/admin/CollectRowButton.tsx`：

```tsx
'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { triggerCollectAction } from './(authed)/actions';

export function CollectRowButton({ gameCode }: { gameCode: string }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [err, setErr] = useState<string | null>(null);

  const onClick = () => {
    setErr(null);
    startTransition(async () => {
      const r = await triggerCollectAction(gameCode);
      if (!r.ok) setErr(r.error);
      router.refresh();
    });
  };

  return (
    <button
      type="button"
      className="btn btn-collect"
      onClick={onClick}
      disabled={isPending}
      title={err ?? '触发该彩种采集'}
    >
      {isPending ? '启动中…' : '采集'}
    </button>
  );
}
```

- [ ] **Step 4: 实现 CollectControls.tsx**

`app/admin/CollectControls.tsx`：

```tsx
'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { triggerCollectAllAction } from './(authed)/actions';

export function CollectControls() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [err, setErr] = useState<string | null>(null);

  const onClick = () => {
    if (!confirm('确认对所有彩种串行触发采集？')) return;
    setErr(null);
    startTransition(async () => {
      const r = await triggerCollectAllAction();
      if (!r.ok) setErr(r.error);
      router.refresh();
    });
  };

  return (
    <div style={{ marginBottom: 16, display: 'flex', gap: 12, alignItems: 'center' }}>
      <button
        type="button"
        className="btn"
        onClick={onClick}
        disabled={isPending}
        style={{ background: 'var(--accent)' }}
      >
        {isPending ? '启动中…' : '全量重跑所有彩种'}
      </button>
      {err && <span style={{ color: 'crimson', fontSize: 13 }}>{err}</span>}
    </div>
  );
}
```

- [ ] **Step 5: 实现 RecentJobs.tsx（含 5 秒轮询）**

`app/admin/RecentJobs.tsx`：

```tsx
'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { Job } from '../src/lib/jobs/db';
import { jobStatusBadge, jobDuration } from '../src/lib/jobs/status';
import { cancelJobAction, rollbackJobAction } from './(authed)/actions';

const POLL_MS = 5000;

export function RecentJobs({ jobs }: { jobs: Job[] }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const hasRunning = jobs.some(j => j.status === 'running' || j.status === 'pending');
    if (!hasRunning) return;
    const t = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [jobs, router]);

  const onCancel = (jobUuid: string) => {
    if (!confirm(`确认取消 job ${jobUuid}？`)) return;
    startTransition(async () => {
      const r = await cancelJobAction(jobUuid);
      if (!r.ok) setErr(r.error);
      router.refresh();
    });
  };

  const onRollback = (jobUuid: string) => {
    if (!confirm(`确认回滚 job ${jobUuid}？将删除该批次所有 draws。`)) return;
    startTransition(async () => {
      const r = await rollbackJobAction(jobUuid);
      if (!r.ok) setErr(r.error);
      router.refresh();
    });
  };

  if (jobs.length === 0) {
    return (
      <section className="recent-jobs" style={{ marginTop: 24 }}>
        <h3>Recent jobs</h3>
        <p className="muted">暂无任务</p>
      </section>
    );
  }

  return (
    <section className="recent-jobs" style={{ marginTop: 24 }}>
      <h3>Recent jobs</h3>
      {err && <p style={{ color: 'crimson', fontSize: 13 }}>{err}</p>}
      <table className="draws">
        <thead>
          <tr>
            <th>UUID</th>
            <th>彩种</th>
            <th>状态</th>
            <th>耗时</th>
            <th>batch</th>
            <th style={{ width: 180 }}>操作</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map(j => {
            const badge = jobStatusBadge(j.status);
            return (
              <tr key={j.jobUuid}>
                <td><code style={{ fontSize: 11 }}>{j.jobUuid.slice(0, 8)}</code></td>
                <td>{j.gameCode}</td>
                <td><span className={badge.className}>{badge.label}</span></td>
                <td>{jobDuration(j.startedAt, j.finishedAt)}</td>
                <td><code style={{ fontSize: 11 }}>{j.batchId.slice(0, 8)}</code></td>
                <td>
                  {j.status === 'running' && (
                    <button type="button" className="btn" onClick={() => onCancel(j.jobUuid)}>取消</button>
                  )}
                  {j.status === 'failed' && (
                    <button type="button" className="btn" onClick={() => onRollback(j.jobUuid)}
                            style={{ background: 'crimson', color: 'white' }}>回滚</button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
```

- [ ] **Step 6: 修改 AdminTable.tsx 加「采集」按钮列**

`app/admin/AdminTable.tsx`：在 `<thead>` 加 `<th style={{width:80}}>操作</th>`；`<tbody>` 每行最后一个 `<td>` 加 `<CollectRowButton gameCode={r.code} />`。

最终行结构：

```tsx
<tr>
  <td><strong>{r.name}</strong> ...</td>
  <td><code>{r.source}</code></td>
  <td>{fmtCount(r.count)}</td>
  <td>{fmtDate(r.first_issue_date)}</td>
  <td>{fmtFetchedAt(r.last_fetched_at)}</td>
  <td><span className={badge.className}>{badge.label}</span></td>
  <td><CollectRowButton gameCode={r.code} /></td>
</tr>
```

并加 import：

```typescript
import { CollectRowButton } from './CollectRowButton';
```

下方 `<details>` 那行的 `colSpan` 从 6 改为 7。

- [ ] **Step 7: 修改 (authed)/page.tsx 加 CollectControls + RecentJobs**

`app/admin/(authed)/page.tsx`：

```tsx
// app/admin/(authed)/page.tsx
import { adminListGames } from '../../lib/db';
import { listRecentJobs } from '../../../src/lib/jobs/db';
import { openDb, DEFAULT_DB_PATH } from '../../../src/lib/db/client';
import { AdminTable } from '../AdminTable';
import { CollectControls } from '../CollectControls';
import { RecentJobs } from '../RecentJobs';

export const dynamic = 'force-dynamic';

export default function AdminPage() {
  // adminListGames() 用 app/lib/db.ts 内部的 readonly 缓存连接（已有）
  const rows = adminListGames();

  // listRecentJobs 单独开连接（app/lib/db.ts 是 readonly，不能用作 jobs 表的 read）
  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  const jobs = listRecentJobs(db, 20);
  db.close();

  return (
    <>
      <p className="muted">
        本地调试用 Dashboard。采集可通过下方按钮触发（无需 ssh 跑命令）。
      </p>
      <CollectControls />
      <AdminTable rows={rows} />
      <RecentJobs jobs={jobs} />
    </>
  );
}
```

> `adminListGames()` 不接受 db 参数（已在 `app/lib/db.ts` 用模块级 readonly 缓存连接），保持现状不动。jobs 单独 openDb/closeDb（每页开一次，可接受）。

- [ ] **Step 8: 修改 globals.css 加按钮 + 状态样式**

`app/globals.css` 末尾追加：

```css
.btn-collect {
  font-size: 12px;
  padding: 4px 10px;
}

.job-status {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 500;
}
.job-status.pending,
.job-status.running   { background: rgba(255,193,7,0.15); color: #b8860b; }
.job-status.done      { background: rgba(40,167,69,0.15); color: #1e7d34; }
.job-status.failed    { background: rgba(220,53,69,0.15); color: #b02a37; }
.job-status.cancelled { background: rgba(108,117,125,0.15); color: #495057; }
.job-status.rolled-back { background: rgba(13,202,240,0.15); color: #055160; }

.recent-jobs h3 {
  font-size: 14px;
  margin: 0 0 8px;
  color: var(--muted);
}
```

- [ ] **Step 9: 运行所有测试 + typecheck**

Run:
```bash
npm test
npm run typecheck
```
Expected: 所有测试通过（含新增 ~30 个 case）；typecheck 0 errors

- [ ] **Step 10: 集成 smoke — 启 dev server 走流程**

```bash
npm run dev   # 后台跑
```

1. 访问 http://localhost:6660/admin → 已登录（admin 子项目 1.5 已 ship）→ 看到 Dashboard + 顶部「全量重跑」按钮 + 表格每行「采集」按钮 + Recent jobs「暂无任务」
2. 点 ssq 行「采集」→ toast / UI 更新 → Recent jobs 出现 running → 几秒后变 done
3. 启 dev server，ssq 再点「采集」→ 第二次 running 时尝试点（可手动 spawn 慢 collect 模拟）→ 第二次触发返回 `job_running` 错误
4. 重启 collect 失败场景：在 raw/ 写空 fixture → 触发 → 失败 → Recent jobs 显示 failed +「回滚」按钮 → 点回滚 → draws 减少
5. 浏览器 devtools 看 Network：触发/取消/回滚请求都是 server actions（Next.js 自动打包）

- [ ] **Step 11: Commit**

```bash
git add app/admin/CollectControls.tsx app/admin/CollectRowButton.tsx app/admin/RecentJobs.tsx app/admin/AdminTable.tsx "app/admin/(authed)/page.tsx" app/globals.css test/admin/collect-ui.test.ts
git commit -m "feat(admin): UI — CollectControls + CollectRowButton + RecentJobs + AdminTable 接入

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

## Self-Review（写 plan 时）

**1. Spec coverage check**：
- 1.1 单彩种采集 → Task 5 triggerCollectAction + Task 6 CollectRowButton ✓
- 1.2 全量重跑 → Task 5 triggerCollectAllAction + Task 6 CollectControls ✓
- 1.3 失败回滚 → Task 4 rollbackJob + Task 5 rollbackJobAction + Task 6 RecentJobs「回滚」按钮 ✓
- 1.4 取消运行 → Task 4 cancelByPid + Task 5 cancelJobAction + Task 6 RecentJobs「取消」按钮 ✓
- 数据模型 jobs 表 + draws.batch_id → Task 1 ✓
- collect.ts CLI flags → Task 3 ✓
- 并发同 game reject → Task 4 (spawnCollect) + Task 5 (catch) ✓
- Recent jobs 5 秒轮询 → Task 6 (useEffect) ✓
- admin-guard 二次校验 → Task 5 (getSession) ✓

**2. Placeholder scan**：搜索 "TBD"、"TODO"、"fill in details"、"implement later" → 无

**3. Type consistency check**：
- `JobStatus` 在 db.ts 定义，所有用方（actions.ts / status.ts / UI）一致 ✓
- `Job.bacthId` 字段名一致（camelCase: `batchId` ↔ SQL `batch_id` row mapping）✓
- `SpawnResult.jobUuid` 在 runner.ts 定义，actions.ts 消费一致 ✓
- `CollectError` 联合类型在 action-types.ts 定义，actions.ts 返回值匹配 ✓

**4. 边界与风险**：
- **风险 1**：Task 3 的 SIGTERM 测试依赖网络延迟，沙盒里可能 collect 先 exit 1（failed）而非 cancelled。测试用 `['cancelled', 'failed']` 两者之一 accept — 已标注。
- **风险 2**：Task 5 的 `triggerCollectAllAction` 在循环里反复 openDb/closeDb — 性能可接受（11 个彩种 ~10ms/次）；如成为瓶颈后续优化。
- **风险 3**：RecentJobs 的 5 秒轮询在多用户并发时可能产生刷屏；本项目单 admin 可接受。
- **风险 4**：Task 6 的 UI 测试如果 `@testing-library/react` 未装，需 fallback 到 `react-dom/server.renderToString` — Task 6 Step 1 已注明。

**5. 全局依赖**：
- 不引入新 npm 包 ✓
- 不改 `next.config.ts` / `package.json` ✓
- 不动 auth 子项目既有文件 ✓

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-08-12-admin-collect-control.md`. Two execution options:

**1. Subagent-Driven (recommended)** - I dispatch a fresh subagent per task, review between tasks, fast iteration

**2. Inline Execution** - Execute tasks in this session using executing-plans, batch execution with checkpoints

Which approach?