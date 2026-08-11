# /admin Dashboard 只读后台实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `/admin` 提供单页 Dashboard，列出 11 个彩种当前期数、上次采集时间、原始存档与最近 fetch 批次。纯 server component，零客户端 JS。

**Architecture:** 数据层（`adminListGames` / `recentFetchTimes` / `listArchives`）通过 server-only 包装对外暴露 2-arg 调用，内部委托给纯查询函数（带 db 参数）。组件层（`AdminTable` / `ArchiveList` / `FetchHistory`）全部 server component，原生 `<details>` 折叠。

**Tech Stack:** Next.js 16 App Router、React 19、TypeScript ESM、better-sqlite3、Vitest 2。

**Spec:** `docs/superpowers/specs/2026-08-11-admin-dashboard-design.md`

## Global Constraints

- 本地开发 only：不部署公网，不做身份验证 / API key / RBAC。
- 纯 server component，零客户端 JS（不引 `useState`、不引 `'use client'`、不引 client 组件）。
- 不写 API route / server action（不触发任何写入；采集仍走 `npm run collect`）。
- 不引入新依赖。
- ESM imports only（`.js` 后缀路径、`import type` 区分类型导入）。
- 状态派生规则：基于 `last_fetched_at` 与 `Date.now()` 差值：
  - `null` → `.admin-badge.error` 文案「从未采集」
  - `< 24h` → `.admin-badge.live` 文案「24h 内」
  - 其余 → 默认 `.admin-badge` 文案「N 天前」
- 行内折叠默认收起（`<details>` 原生）。
- ArchiveList 显示前 5 条 + 「共 N 条」；文件名 > 32 字符截首 16 + `…` + 末 12。
- FetchHistory 显示全部传入的 `entries`（调用方限 5 条）；空数组显示「尚无采集记录」。

---

## Task 1: 数据层重构 + 入库 + 单元测试

**Files:**
- Create: `/e/ToolDevelop/lottery/app/lib/admin-queries.ts`
- Modify: `/e/ToolDevelop/lottery/app/lib/db.ts`（删除现有 dirty code 中的 `GameAdminRow` 接口、`adminListGames()`、`recentFetchTimes()`，改为 re-export + 2-arg 委托）
- Create: `/e/ToolDevelop/lottery/test/admin-queries.test.ts`
- Create: `/e/ToolDevelop/lottery/test/admin-archive.test.ts`

**为什么需要重构：** Spec 要求用 `:memory:` 测试 `adminListGames` / `recentFetchTimes`，但这两个函数目前在 `app/lib/db.ts` 中且依赖 `import 'server-only'` + 全局 `cached` 单例。直接测试需要 mock + `vi.resetModules()`。提取纯查询函数（带 `db` 参数）到 `app/lib/admin-queries.ts` 后，单测直接命中 `:memory:`，符合既有 `mainNumberFrequency` core+delegate 模式（Task 7 立的）。

**Interfaces:**
- Consumes:
  - `Db` from `src/lib/db/client.ts`
  - `GameAdminRow`（迁移至此文件）
- Produces:
  - `GameAdminRow` 接口
  - `queryAdminListGames(db): GameAdminRow[]`
  - `queryRecentFetchTimes(db, code, limit?): { fetched_at: string; issues: number }[]`
  - `listArchives(gameCode): ArchiveFile[]`（既有，未变）
  - `adminListGames(): GameAdminRow[]`（app/lib/db.ts 内 2-arg 委托）
  - `recentFetchTimes(code, limit?): ...`（app/lib/db.ts 内 2-arg 委托）

- [ ] **Step 1: 写 adminListGames 单测（TDD 红）**

```typescript
// test/admin-queries.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openDb, type Db } from '../src/lib/db/client.js';
import { upsertGame } from '../src/lib/db/upsert.js';
import { queryAdminListGames } from '../app/lib/admin-queries.js';
import type { NormalizedDraw } from '../src/lib/sources/types.js';

function draw(overrides: Partial<NormalizedDraw> = {}): NormalizedDraw {
  return {
    gameCode: 'ssq',
    issue: '2024001',
    drawDate: '2024-01-01',
    numbersMain: ['01'],
    numbersSpecial: ['02'],
    salesAmount: 0,
    poolAmount: 0,
    prizeTiers: [],
    winnerRegions: [],
    sourceRef: null,
    ...overrides,
  };
}

describe('queryAdminListGames', () => {
  let db: Db | null = null;
  afterEach(() => { db?.close(); db = null; });

  it('seed 2 games + 各 1 draw，返回 2 行且字段齐全', () => {
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
    upsertGame(db, { code: '3d', name: '福彩3D', source: 'zhcw' });
    db.prepare(`
      INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
      VALUES ('ssq', '2024001', '2024-01-01', '["01"]', '["02"]', '2024-01-01T00:00:00Z'),
             ('3d',  '2024001', '2024-01-02', '["1"]',  '[]',     '2024-01-02T00:00:00Z')
    `).run();
    const rows = queryAdminListGames(db);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      code: '3d',
      name: '福彩3D',
      source: 'zhcw',
      count: 1,
      first_issue_date: null, // 未跑 backfillFirstIssueDate
      last_draw_date: '2024-01-02',
      last_fetched_at: '2024-01-02T00:00:00Z',
    });
    expect(rows[1]).toMatchObject({ code: 'ssq', count: 1 });
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /e/ToolDevelop/lottery && npm test -- admin-queries`
Expected: FAIL，错误信息包含 `Cannot find module '../app/lib/admin-queries.js'` 或 `queryAdminListGames is not a function`。

- [ ] **Step 3: 创建 admin-queries.ts**

```typescript
// app/lib/admin-queries.ts
import type { Db } from '../src/lib/db/client.js';

export interface GameAdminRow {
  code: string;
  name: string;
  source: string;
  first_issue_date: string | null;
  count: number;
  last_draw_date: string | null;
  last_fetched_at: string | null;
}

/** 后台首页列表：每个彩种 + 上次采集时间 + 库内期数 */
export function queryAdminListGames(db: Db): GameAdminRow[] {
  return db.prepare(`
    SELECT
      g.code, g.name, g.source, g.first_issue_date,
      (SELECT count(*) FROM draws d WHERE d.game_code = g.code) AS count,
      (SELECT max(draw_date) FROM draws d WHERE d.game_code = g.code) AS last_draw_date,
      (SELECT max(fetched_at) FROM draws d WHERE d.game_code = g.code) AS last_fetched_at
    FROM games g
    ORDER BY g.code
  `).all() as GameAdminRow[];
}

/** 单彩种最近 N 次采集时间（按 fetched_at 去重取最新一期） */
export function queryRecentFetchTimes(
  db: Db,
  code: string,
  limit = 5,
): { fetched_at: string; issues: number }[] {
  return db.prepare(`
    SELECT fetched_at, count(*) AS issues
    FROM draws WHERE game_code = ?
    GROUP BY fetched_at
    ORDER BY fetched_at DESC LIMIT ?
  `).all(code, limit) as { fetched_at: string; issues: number }[];
}
```

- [ ] **Step 4: 跑测试确认 Step 1 通过**

Run: `cd /e/ToolDevelop/lottery && npm test -- admin-queries`
Expected: 1 passed。

- [ ] **Step 5: 追加 recentFetchTimes 单测（TDD 红）**

```typescript
// 追加到 test/admin-queries.test.ts 末尾，在 describe 块内：

describe('queryRecentFetchTimes', () => {
  let db: Db | null = null;
  afterEach(() => { db?.close(); db = null; });

  beforeEach(() => {
    db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
  });

  it('同 gameCode 多 fetched_at：按 fetched_at DESC 去重', () => {
    db!.prepare(`
      INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
      VALUES
        ('ssq','2024001','2024-01-01','["01"]','["02"]','2024-01-01T10:00:00Z'),
        ('ssq','2024002','2024-01-02','["03"]','["04"]','2024-01-01T10:00:00Z'),
        ('ssq','2024003','2024-01-03','["05"]','["06"]','2024-01-03T10:00:00Z')
    `).run();
    const rows = queryRecentFetchTimes(db!, 'ssq');
    expect(rows).toHaveLength(2); // 两个不同 fetched_at
    expect(rows[0]!.fetched_at).toBe('2024-01-03T10:00:00Z');
    expect(rows[0]!.issues).toBe(1);
    expect(rows[1]!.fetched_at).toBe('2024-01-01T10:00:00Z');
    expect(rows[1]!.issues).toBe(2);
  });

  it('默认 limit = 5：seed 7 次采集只返回 5 条', () => {
    const stmt = db!.prepare(`
      INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
      VALUES (?, ?, '2024-01-01', '["01"]', '["02"]', ?)
    `);
    for (let i = 0; i < 7; i++) stmt.run('ssq', `202400${i}`, `2024-01-0${(i % 9) + 1}T${String(i).padStart(2, '0')}:00:00Z`);
    const rows = queryRecentFetchTimes(db!, 'ssq');
    expect(rows).toHaveLength(5);
    // 第一行 fetched_at 必须最大（latest）
    const maxFetched = rows.map(r => r.fetched_at).reduce((a, b) => (a > b ? a : b));
    expect(rows[0]!.fetched_at).toBe(maxFetched);
  });
});
```

- [ ] **Step 6: 跑测试确认 Step 5 通过**

Run: `cd /e/ToolDevelop/lottery && npm test -- admin-queries`
Expected: 3 passed（Step 4 + Step 5 的两个）。

- [ ] **Step 7: 修改 app/lib/db.ts：删除现有 dirty code 中的 admin 三符号，改为 re-export + 2-arg 委托**

打开 `app/lib/db.ts`，在 `import { mainNumberFrequency as _coreFrequency }` 行下方追加：

```typescript
import { queryAdminListGames as _queryAdminListGames, queryRecentFetchTimes as _queryRecentFetchTimes } from './admin-queries.js';
export type { GameAdminRow } from './admin-queries.js';
```

然后**删除**文件末尾现有的：
- `export interface GameAdminRow { ... }`（整块 interface 定义）
- `export function adminListGames(): GameAdminRow[] { ... }`（整块）
- `export function recentFetchTimes(code: string, limit = 5): ... { ... }`（整块）

在同一位置（文件末尾）替换为：

```typescript
export function adminListGames(): GameAdminRow[] {
  return _queryAdminListGames(open());
}

export function recentFetchTimes(code: string, limit = 5): { fetched_at: string; issues: number }[] {
  return _queryRecentFetchTimes(open(), code, limit);
}
```

- [ ] **Step 8: typecheck 验证**

Run: `cd /e/ToolDevelop/lottery && npx tsc --noEmit 2>&1 | tail -10`
Expected: 无错误。

- [ ] **Step 9: 写 listArchives 单测（TDD 红）**

```typescript
// test/admin-archive.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listArchives } from '../app/lib/archive.js';

describe('listArchives', () => {
  let tmpDir: string;
  let origCwd: string;
  let origEnv: string | undefined;
  const GAME = 'ssq';

  beforeEach(() => {
    origCwd = process.cwd();
    origEnv = process.env.LOTTERY_RAW_ROOT;
    tmpDir = mkdtempSync(join(tmpdir(), 'lottery-archive-'));
    mkdirSync(join(tmpDir, GAME), { recursive: true });
    process.env.LOTTERY_RAW_ROOT = tmpDir;
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(origCwd);
    if (origEnv === undefined) delete process.env.LOTTERY_RAW_ROOT;
    else process.env.LOTTERY_RAW_ROOT = origEnv;
  });

  it('目录存在且有文件：返回按 mtime 倒序的文件列表', () => {
    writeFileSync(join(tmpDir, GAME, '001.json'), 'a');
    // 把 001.json 的 mtime 调早，确保 002.json 的 mtime 更晚
    const earlier = new Date(Date.now() - 1000);
    utimesSync(join(tmpDir, GAME, '001.json'), earlier, earlier);
    writeFileSync(join(tmpDir, GAME, '002.json'), 'b');
    const files = listArchives(GAME);
    expect(files.map(f => f.name)).toEqual(['002.json', '001.json']);
    expect(files[0]!.size).toBeGreaterThan(0);
    expect(files[0]!.mtime).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('目录不存在：返回 []', () => {
    rmSync(join(tmpDir, GAME), { recursive: true });
    expect(existsSync(join(tmpDir, GAME))).toBe(false);
    const files = listArchives(GAME);
    expect(files).toEqual([]);
  });
});
```

- [ ] **Step 10: 跑测试确认两个都通过**

Run: `cd /e/ToolDevelop/lottery && npm test -- admin-archive`
Expected: 2 passed。

- [ ] **Step 11: 全量回归 + typecheck**

Run:
```bash
cd /e/ToolDevelop/lottery && npm test 2>&1 | tail -5
cd /e/ToolDevelop/lottery && npx tsc --noEmit 2>&1 | tail -5
```
Expected: 全量测试通过（新增 5 case，总数 117→122），typecheck 无错误。

- [ ] **Step 12: 提交**

```bash
cd /e/ToolDevelop/lottery && git add app/lib/admin-queries.ts app/lib/db.ts test/admin-queries.test.ts test/admin-archive.test.ts && git commit -m "feat(admin): 入库数据层 + 5 单元测试

重构：把 admin 三符号从 app/lib/db.ts 提取到 app/lib/admin-queries.ts（纯查询函数），
app/lib/db.ts 改为 re-export GameAdminRow + 2-arg 委托。沿用 mainNumberFrequency 的
core+delegate 模式。

测试：admin-queries 3 case (adminListGames 1 + recentFetchTimes 2)，
admin-archive 2 case (listArchives 有文件/空目录)。"
```

---

## Task 2: ArchiveList + FetchHistory 行内组件

**Files:**
- Create: `/e/ToolDevelop/lottery/app/admin/ArchiveList.tsx`
- Create: `/e/ToolDevelop/lottery/app/admin/FetchHistory.tsx`

**Interfaces:**
- Consumes:
  - `ArchiveFile` from `app/lib/archive.ts`（既有）
- Produces:
  - `<ArchiveList files={ArchiveFile[]} limit={number} />` — server component
  - `<FetchHistory entries={Array<{fetched_at: string; issues: number}>} />` — server component

- [ ] **Step 1: 写 ArchiveList.tsx**

```typescript
// app/admin/ArchiveList.tsx
import type { ArchiveFile } from '../lib/archive';

function fmtSize(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function fmtTime(iso: string): string {
  // 截到分钟：YYYY-MM-DDTHH:MM:SS.sssZ → YYYY-MM-DD HH:MM
  return iso.slice(0, 16).replace('T', ' ');
}

function shortName(name: string): string {
  if (name.length <= 32) return name;
  return `${name.slice(0, 16)}…${name.slice(-12)}`;
}

export function ArchiveList({ files, limit }: { files: ArchiveFile[]; limit: number }) {
  if (files.length === 0) {
    return <p className="muted">尚无存档</p>;
  }
  const shown = files.slice(0, limit);
  const remaining = files.length - shown.length;
  return (
    <div>
      <h4 style={{ margin: '8px 0 4px', fontSize: 13 }}>原始存档（前 {limit} 条）</h4>
      <table className="draws" style={{ fontSize: 12 }}>
        <thead>
          <tr><th>文件</th><th style={{ width: 80 }}>大小</th><th style={{ width: 140 }}>修改时间</th></tr>
        </thead>
        <tbody>
          {shown.map((f) => (
            <tr key={f.name}>
              <td><code>{shortName(f.name)}</code></td>
              <td>{fmtSize(f.size)}</td>
              <td>{fmtTime(f.mtime)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {remaining > 0 && <p className="muted" style={{ fontSize: 12 }}>共 {files.length} 条</p>}
    </div>
  );
}
```

- [ ] **Step 2: 写 FetchHistory.tsx**

```typescript
// app/admin/FetchHistory.tsx
function fmtTime(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ');
}

export function FetchHistory({ entries }: { entries: { fetched_at: string; issues: number }[] }) {
  if (entries.length === 0) {
    return <p className="muted">尚无采集记录</p>;
  }
  return (
    <div>
      <h4 style={{ margin: '8px 0 4px', fontSize: 13 }}>最近 {entries.length} 次采集</h4>
      <table className="draws" style={{ fontSize: 12 }}>
        <thead>
          <tr><th>采集时间</th><th style={{ width: 100 }}>写入期数</th></tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.fetched_at}>
              <td>{fmtTime(e.fetched_at)}</td>
              <td>{e.issues.toLocaleString('en-US')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
```

- [ ] **Step 3: typecheck**

Run: `cd /e/ToolDevelop/lottery && npx tsc --noEmit 2>&1 | tail -10`
Expected: 无错误。

- [ ] **Step 4: 提交**

```bash
cd /e/ToolDevelop/lottery && git add app/admin/ArchiveList.tsx app/admin/FetchHistory.tsx && git commit -m "feat(admin): ArchiveList + FetchHistory 行内组件"
```

---

## Task 3: AdminTable（含 `<details>` 折叠）

**Files:**
- Create: `/e/ToolDevelop/lottery/app/admin/AdminTable.tsx`

**Interfaces:**
- Consumes:
  - `GameAdminRow` from `app/lib/admin-queries.ts`（Task 1 提取）
  - `ArchiveList`（Task 2）
  - `FetchHistory`（Task 2）
  - `listArchives(code)` from `app/lib/archive.ts`
  - `recentFetchTimes(code, limit=5)` from `app/lib/db.ts`
- Produces:
  - `<AdminTable rows={GameAdminRow[]} />` — server component，渲染 11 行表 + 每行折叠

- [ ] **Step 1: 写 AdminTable.tsx**

```typescript
// app/admin/AdminTable.tsx
import type { GameAdminRow } from '../lib/admin-queries';
import { listArchives } from '../lib/archive';
import { recentFetchTimes } from '../lib/db';
import { ArchiveList } from './ArchiveList';
import { FetchHistory } from './FetchHistory';

const DAY_MS = 24 * 60 * 60 * 1000;

function fmtCount(n: number): string {
  return n.toLocaleString('en-US');
}

function fmtDate(d: string | null): string {
  return d ?? '—';
}

function fmtFetchedAt(iso: string | null): string {
  if (iso === null) return '—';
  return iso.slice(0, 16).replace('T', ' ');
}

function statusBadge(fetchedAt: string | null): { className: string; label: string } {
  if (fetchedAt === null) {
    return { className: 'admin-badge error', label: '从未采集' };
  }
  const ageMs = Date.now() - new Date(fetchedAt).getTime();
  if (ageMs < DAY_MS) {
    return { className: 'admin-badge live', label: '24h 内' };
  }
  const days = Math.floor(ageMs / DAY_MS);
  return { className: 'admin-badge', label: `${days} 天前` };
}

export function AdminTable({ rows }: { rows: GameAdminRow[] }) {
  if (rows.length === 0) {
    return <p className="empty">数据库无彩种记录</p>;
  }
  return (
    <table className="draws">
      <thead>
        <tr>
          <th>彩种</th>
          <th style={{ width: 80 }}>来源</th>
          <th style={{ width: 100 }}>期数</th>
          <th style={{ width: 110 }}>首次开奖</th>
          <th style={{ width: 140 }}>最近采集</th>
          <th style={{ width: 90 }}>状态</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const badge = statusBadge(r.last_fetched_at);
          const archives = listArchives(r.code);
          const fetches = recentFetchTimes(r.code, 5);
          return (
            <>
              <tr key={r.code}>
                <td>
                  <strong>{r.name}</strong>{' '}
                  <span className="code" style={{ fontSize: 11, color: 'var(--muted)' }}>{r.code}</span>
                </td>
                <td><code>{r.source}</code></td>
                <td>{fmtCount(r.count)}</td>
                <td>{fmtDate(r.first_issue_date)}</td>
                <td>{fmtFetchedAt(r.last_fetched_at)}</td>
                <td><span className={badge.className}>{badge.label}</span></td>
              </tr>
              <tr key={`${r.code}-detail`}>
                <td colSpan={6} style={{ background: 'var(--bg)', padding: '12px 16px' }}>
                  <details>
                    <summary style={{ cursor: 'pointer', fontSize: 13 }}>
                      查看存档与采集记录
                    </summary>
                    <div style={{ marginTop: 8 }}>
                      <ArchiveList files={archives} limit={5} />
                      <FetchHistory entries={fetches} />
                    </div>
                  </details>
                </td>
              </tr>
            </>
          );
        })}
      </tbody>
    </table>
  );
}
```

- [ ] **Step 2: typecheck**

Run: `cd /e/ToolDevelop/lottery && npx tsc --noEmit 2>&1 | tail -10`
Expected: 无错误（React 19 在 `<>...</>` 包裹多个 `tr` 时可能有 key 警告，但不影响 typecheck）。

- [ ] **Step 3: 提交**

```bash
cd /e/ToolDevelop/lottery && git add app/admin/AdminTable.tsx && git commit -m "feat(admin): AdminTable 含 <details> 折叠 + 状态派生"
```

---

## Task 4: app/admin/page.tsx 端到端

**Files:**
- Create: `/e/ToolDevelop/lottery/app/admin/page.tsx`

**Interfaces:**
- Consumes:
  - `adminListGames()` from `app/lib/db.ts`（Task 1 委托）
  - `AdminTable`（Task 3）
- Produces:
  - `GET /admin` 路由

- [ ] **Step 1: 写 page.tsx**

```typescript
// app/admin/page.tsx
import { adminListGames } from '../lib/db';
import { AdminTable } from './AdminTable';

export const dynamic = 'force-dynamic'; // 每次访问重新查询，避免 stale

export default function AdminPage() {
  const rows = adminListGames();
  return (
    <>
      <p className="muted">
        本地调试用 Dashboard。采集仍走 <code>npm run collect</code>；后续子项目将加入手动触发与实时日志。
      </p>
      <AdminTable rows={rows} />
    </>
  );
}
```

- [ ] **Step 2: typecheck + 全量测试**

Run:
```bash
cd /e/ToolDevelop/lottery && npx tsc --noEmit 2>&1 | tail -5
cd /e/ToolDevelop/lottery && npm test 2>&1 | tail -5
```
Expected: typecheck 无错误；测试 122 passed + 2 skipped (live smoke)。

- [ ] **Step 3: 起 dev server 端到端目测（人工）**

Run: `cd /e/ToolDevelop/lottery && npm run dev`
然后打开 `http://localhost:3000/admin`，验证：
- 11 行彩种表渲染（按 code 升序）
- 状态 badge 文案合理（24h 内 / N 天前 / 从未采集）
- 点 `<summary>` 行内折叠展开，显示 ArchiveList + FetchHistory
- 文件名截断、大小格式化、采集时间格式化都正确
- 空彩种（如果库内有）显示「尚无存档」「尚无采集记录」

如目测发现问题，回到对应 task 修改。

- [ ] **Step 4: 提交**

```bash
cd /e/ToolDevelop/lottery && git add app/admin/page.tsx && git commit -m "feat(admin): /admin 路由端到端打通"
```

---

## Self-Review

**1. Spec coverage:**

| Spec 要求 | Task | 状态 |
|---|---|---|
| `GameAdminRow` 接口入库 | Task 1 | ✅ 提取到 admin-queries.ts |
| `adminListGames()` 入库 | Task 1 | ✅ 委托给 queryAdminListGames |
| `recentFetchTimes()` 入库 | Task 1 | ✅ 委托给 queryRecentFetchTimes |
| `listArchives()` 入库 | Task 1 | ✅（既有，未改） |
| `ArchiveList` 组件 | Task 2 | ✅ |
| `FetchHistory` 组件 | Task 2 | ✅ |
| `AdminTable` + `<details>` | Task 3 | ✅ |
| `app/admin/page.tsx` | Task 4 | ✅ |
| 6 列定义 + 状态派生 | Task 3 | ✅ |
| 折叠默认收起 | Task 3 | ✅（`<details>` 原生） |
| 文件名 > 32 截断 | Task 2 | ✅（`shortName`） |
| 24h 内 / N 天前 / 从未采集 | Task 3 | ✅（`statusBadge`） |
| 测试：archive 2 case | Task 1 | ✅ |
| 测试：admin 3 case | Task 1 | ✅ |

**2. Placeholder scan:** 未发现 TBD / TODO / "implement later" / "fill in details"。

**3. Type consistency:**
- `GameAdminRow` 在 `app/lib/admin-queries.ts` 定义，`app/lib/db.ts` `export type` 再导出，`AdminTable` 从 `admin-queries` 直接 import 类型。三处签名一致。
- `ArchiveFile` 在 `app/lib/archive.ts`，`ArchiveList` 从同路径 import 类型 — 一致。
- `queryAdminListGames(db: Db)` ↔ `adminListGames(): GameAdminRow[]`（委托）— 一致。
- `queryRecentFetchTimes(db, code, limit=5)` ↔ `recentFetchTimes(code, limit=5)`（委托）— 一致。

**4. 风险:**
- React 19 在 fragment 中多个 sibling `<tr>` 各带 `key` 是合法但偶发 lint warning（如有，配 eslint-plugin-react 即可，本次不引入）。
- `process.chdir` + `process.env.LOTTERY_RAW_ROOT` 在 vitest 并行 worker 下不会冲突（每个 test file 独立进程），但同一 file 内 beforeEach/afterEach 必须配对（已写）。
- `data/raw/` 目录在用户机器上可能为空，Task 1 Step 9 测试用 `tmpDir` 隔离不依赖真实目录。
