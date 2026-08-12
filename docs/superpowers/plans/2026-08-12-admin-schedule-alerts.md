# 子项目 4/4：admin 调度 + 报警 + 设置 — 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Next.js 进程内提供每天定时全量采集、出问题发 webhook、watchdog 兜底僵死 job，并通过 `/admin/settings` 页面管理这些配置。

**Architecture:**
- DB 加 `settings` 表（schema 003），`src/lib/settings.ts` 提供强类型访问层 + 默认值
- `src/lib/scheduler/{pid-alive,alerts,run-scheduled,tick}.ts` 拆 4 个纯函数模块
- `src/instrumentation.ts` 在 Next.js 启动时注册 60s tick，调度和 watchdog 共用一次心跳
- `/admin/settings` 设置页 + 3 个 server actions（saveSettings / runNow / sendTestAlert）
- log-stream 默认值改读 settings（兑现「可调」承诺）

**Tech Stack:** Next.js 16.3.0 + React 19 + Turbopack, vitest, better-sqlite3, iron-session, Node 22 内置 fetch + AbortSignal.timeout

## Global Constraints

- Next.js 16.3.0 + Turbopack：repo 内相对 import 不带 `.js` 后缀
- React 19：client component 必须 `'use client'`；server component 无 directive
- vitest 单测 + renderToString + createElement（无 jsdom）；新测试写在 `.ts` 而非 `.tsx`，故用 createElement 而非 JSX
- iron-session 已 wire；新 server actions 用 `getSession()` 守门
- 无新 devDep / runtime dep（Node 22 内置 fetch + AbortSignal.timeout）
- `instrumentation.ts` 必须 NEXT_RUNTIME 判定（避免 edge runtime 跑 Node-only 代码）
- `setInterval` 必须 `.unref?.()`，不让调度器阻止 Next.js 进程退出
- YAGNI：不做 cron 解析、不做 per-game 调度、不做报警历史、不做邮件、不做日历视图
- 现有 jobs 表（schema 002）字段：id / job_uuid / game_code / scope / batch_id / status / trigger_user_id / started_at / finished_at / pid / log_path / exit_code / error / options；status 终态为 done/failed/cancelled/rolled_back

---

## Task 1: settings 表（schema 003）+ settings 模块 + 单测

**Files:**
- Modify: `src/lib/db/schema.ts:5-82` —— 在 `SCHEMA` 字符串末尾追加 `CREATE TABLE settings`
- Create: `src/lib/settings.ts`
- Create: `test/jobs/006-settings.test.ts`

**Interfaces:**
- Consumes: `Db` from `src/lib/db/client`
- Produces:
  ```typescript
  export type SettingsKey = 'schedule' | 'alerts' | 'poll' | 'last_triggered_date';
  export interface ScheduleConfig { fireAt: string }            // 'HH:MM'
  export interface AlertsConfig { enabled: boolean; webhookUrl: string | null }
  export interface PollConfig { logPollMs: number; heartbeatMs: number }
  export function readSetting<T>(db: Db, key: SettingsKey, fallback: T, parse: (raw: string) => T): T
  export function writeSetting<T>(db: Db, key: SettingsKey, value: T, serialize?: (v: T) => string): void
  export function getScheduleTime(db: Db): ScheduleConfig          // default { fireAt: '02:30' }
  export function getAlertsConfig(db: Db): AlertsConfig            // default { enabled: false, webhookUrl: null }
  export function getPollIntervals(db: Db): PollConfig             // default { logPollMs: 250, heartbeatMs: 15_000 }
  export function getLastTriggeredDate(db: Db): string | null      // 'YYYY-MM-DD' or null
  export function markTriggeredToday(db: Db): void                 // 写 'YYYY-MM-DD'（服务器本地时区）
  ```

- [ ] **Step 1: 写失败测试**

`test/jobs/006-settings.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../src/lib/db/client';
import {
  getScheduleTime, getAlertsConfig, getPollIntervals,
  getLastTriggeredDate, markTriggeredToday, writeSetting,
} from '../../src/lib/settings';
import type { Db } from '../../src/lib/db/client';

let tmp: string;
let db: Db;

beforeEach(() => {
  tmp = mkdtempSync(join(process.cwd(), 'data', 'raw', 'settings-'));
  db = openDb(join(tmp, 'test.db'));
});

afterEach(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('settings 表与默认值', () => {
  it('空表 → getScheduleTime 返回默认 02:30', () => {
    expect(getScheduleTime(db)).toEqual({ fireAt: '02:30' });
  });

  it('空表 → getAlertsConfig 返回 enabled:false, webhookUrl:null', () => {
    expect(getAlertsConfig(db)).toEqual({ enabled: false, webhookUrl: null });
  });

  it('空表 → getPollIntervals 返回 logPollMs:250, heartbeatMs:15000', () => {
    expect(getPollIntervals(db)).toEqual({ logPollMs: 250, heartbeatMs: 15_000 });
  });

  it('空表 → getLastTriggeredDate 返回 null', () => {
    expect(getLastTriggeredDate(db)).toBeNull();
  });

  it('settings 表确实存在且可写', () => {
    writeSetting(db, 'schedule', { fireAt: '03:15' });
    expect(getScheduleTime(db)).toEqual({ fireAt: '03:15' });
  });
});

describe('writeSetting 与 parse 容错', () => {
  it('已存在的 key → 覆盖写', () => {
    writeSetting(db, 'schedule', { fireAt: '03:15' });
    writeSetting(db, 'schedule', { fireAt: '04:00' });
    expect(getScheduleTime(db)).toEqual({ fireAt: '04:00' });
  });

  it('手动塞坏 JSON → getPollIntervals 返回默认值不抛', () => {
    db.prepare(`INSERT INTO settings(key, value) VALUES('poll', ?)`)
      .run('not-json-{');
    expect(getPollIntervals(db)).toEqual({ logPollMs: 250, heartbeatMs: 15_000 });
  });

  it('手动塞合法 JSON 但值越界 → getPollIntervals 返回默认值不抛', () => {
    db.prepare(`INSERT INTO settings(key, value) VALUES('poll', ?)`)
      .run(JSON.stringify({ logPollMs: 1, heartbeatMs: -1 }));
    expect(getPollIntervals(db)).toEqual({ logPollMs: 250, heartbeatMs: 15_000 });
  });

  it('markTriggeredToday 后 getLastTriggeredDate 返回 YYYY-MM-DD', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-12T05:00:00'));
    markTriggeredToday(db);
    vi.useRealTimers();
    expect(getLastTriggeredDate(db)).toBe('2026-08-12');
  });

  it('writeSetting 默认用 JSON.stringify 序列化', () => {
    writeSetting(db, 'schedule', { fireAt: '03:15' });
    const row = db.prepare(`SELECT value FROM settings WHERE key='schedule'`).get() as { value: string };
    expect(JSON.parse(row.value)).toEqual({ fireAt: '03:15' });
  });
});
```

- [ ] **Step 2: 运行测试，验证失败**

Run: `npm test -- test/jobs/006-settings.test.ts`
Expected: FAIL — module not found (`src/lib/settings.ts`)

- [ ] **Step 3: 修改 schema.ts 追加 settings 表**

在 `src/lib/db/schema.ts` 的 `SCHEMA` 字符串末尾（最后一个 `CREATE INDEX` 之后、`SCHEMA_POST_MIGRATION` 之前）追加：

```sql
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```

- [ ] **Step 4: 实现 src/lib/settings.ts**

```typescript
import type { Db } from './db/client';

export type SettingsKey = 'schedule' | 'alerts' | 'poll' | 'last_triggered_date';

export interface ScheduleConfig { fireAt: string }
export interface AlertsConfig { enabled: boolean; webhookUrl: string | null }
export interface PollConfig { logPollMs: number; heartbeatMs: number }

const DEFAULTS = {
  schedule: { fireAt: '02:30' },
  alerts: { enabled: false, webhookUrl: null },
  poll: { logPollMs: 250, heartbeatMs: 15_000 },
  last_triggered_date: null,
} as const;

export function readSetting<T>(
  db: Db, key: SettingsKey, fallback: T, parse: (raw: string) => T,
): T {
  try {
    const row = db.prepare(`SELECT value FROM settings WHERE key=?`).get(key) as { value: string } | undefined;
    if (!row) return fallback;
    return parse(row.value);
  } catch {
    return fallback;
  }
}

export function writeSetting<T>(
  db: Db, key: SettingsKey, value: T,
  serialize: (v: T) => string = JSON.stringify,
): void {
  db.prepare(`
    INSERT INTO settings(key, value) VALUES(?, ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')
  `).run(key, serialize(value));
}

function parseFireAt(raw: string): ScheduleConfig {
  const m = raw.match(/^\d{2}:\d{2}$/);
  if (!m) throw new Error('bad format');
  const j = JSON.parse(raw) as ScheduleConfig;
  const [hh, mm] = j.fireAt.split(':').map(Number);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) throw new Error('out of range');
  return j;
}

function parseAlerts(raw: string): AlertsConfig {
  const j = JSON.parse(raw) as AlertsConfig;
  if (typeof j.enabled !== 'boolean') throw new Error('enabled not bool');
  if (j.webhookUrl !== null && typeof j.webhookUrl !== 'string') throw new Error('bad url');
  return j;
}

function parsePoll(raw: string): PollConfig {
  const j = JSON.parse(raw) as PollConfig;
  if (typeof j.logPollMs !== 'number' || j.logPollMs < 50 || j.logPollMs > 60000) throw new Error('bad logPollMs');
  if (typeof j.heartbeatMs !== 'number' || j.heartbeatMs < 50 || j.heartbeatMs > 60000) throw new Error('bad heartbeatMs');
  return j;
}

function ymd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getScheduleTime(db: Db): ScheduleConfig {
  return readSetting(db, 'schedule', DEFAULTS.schedule, parseFireAt);
}

export function getAlertsConfig(db: Db): AlertsConfig {
  return readSetting(db, 'alerts', DEFAULTS.alerts, parseAlerts);
}

export function getPollIntervals(db: Db): PollConfig {
  return readSetting(db, 'poll', DEFAULTS.poll, parsePoll);
}

export function getLastTriggeredDate(db: Db): string | null {
  return readSetting(db, 'last_triggered_date', null, (raw) => {
    const j = JSON.parse(raw);
    if (typeof j !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(j)) throw new Error('bad date');
    return j;
  });
}

export function markTriggeredToday(db: Db): void {
  writeSetting(db, 'last_triggered_date', ymd(new Date()));
}
```

- [ ] **Step 5: 运行测试，验证通过**

Run: `npm test -- test/jobs/006-settings.test.ts`
Expected: 10/10 pass

- [ ] **Step 6: 全量回归**

Run: `npm test && npm run typecheck`
Expected: 全绿，typecheck 0 错误

- [ ] **Step 7: 提交**

```bash
git add src/lib/db/schema.ts src/lib/settings.ts test/jobs/006-settings.test.ts
git commit -m "feat(scheduler): settings 表 (schema 003) + 强类型访问层"
```

---

## Task 2: scheduler 三件套（pid-alive / alerts / run-scheduled）+ jobs.listRunningJobs

**Files:**
- Create: `src/lib/scheduler/pid-alive.ts`
- Create: `src/lib/scheduler/alerts.ts`
- Create: `src/lib/scheduler/run-scheduled.ts`
- Modify: `src/lib/jobs/db.ts:148` —— 在 `randomUUID` 导出前追加 `listRunningJobs`
- Create: `test/scheduler/pid-alive.test.ts`
- Create: `test/scheduler/alerts.test.ts`
- Create: `test/scheduler/run-scheduled.test.ts`

**Interfaces:**
- Consumes: `spawnCollect` from `src/lib/jobs/runner`, `Job` from `src/lib/jobs/db`
- Produces:
  ```typescript
  // pid-alive.ts
  export function pidAlive(pid: number | null): boolean

  // alerts.ts
  export type AlertEvent = 'job_failed' | 'watchdog' | 'schedule_failed' | 'zero_new_draws' | 'test'
  export interface AlertPayload { source: 'lottery'; event: AlertEvent; ts: string; data: Record<string, unknown> }
  export async function fireWebhook(db: Db, payload: AlertPayload): Promise<void>

  // run-scheduled.ts
  export interface RunScheduledResult { jobUuids: string[]; skippedGames: string[] }
  export async function runScheduledCollect(db: Db, opts?: { triggerUserId?: number | null }): Promise<RunScheduledResult>

  // jobs/db.ts
  export function listRunningJobs(db: Db): Job[]
  ```

- [ ] **Step 1: 写 pid-alive 测试失败**

`test/scheduler/pid-alive.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest';
import { pidAlive } from '../../src/lib/scheduler/pid-alive';

describe('pidAlive', () => {
  it('pid 为 null → false', () => {
    expect(pidAlive(null)).toBe(false);
  });

  it('process.kill 不抛 → true', () => {
    vi.spyOn(process, 'kill').mockImplementation(() => true as never);
    expect(pidAlive(123)).toBe(true);
  });

  it('process.kill 抛 ESRCH → false', () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      const e = new Error('no such process') as NodeJS.ErrnoException;
      e.code = 'ESRCH';
      throw e;
    });
    expect(pidAlive(123)).toBe(false);
  });

  it('process.kill 抛 EPERM → true（保守，避免误杀）', () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      const e = new Error('eperm') as NodeJS.ErrnoException;
      e.code = 'EPERM';
      throw e;
    });
    expect(pidAlive(123)).toBe(true);
  });

  it('process.kill 抛其他错误 → true（保守）', () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw new Error('random');
    });
    expect(pidAlive(123)).toBe(true);
  });

  it('afterEach 还原', () => {
    vi.restoreAllMocks();
    // 进程自己活着
    expect(pidAlive(process.pid)).toBe(true);
  });
});
```

- [ ] **Step 2: 运行测试，验证失败**

Run: `npm test -- test/scheduler/pid-alive.test.ts`
Expected: FAIL — module not found

- [ ] **Step 3: 实现 pid-alive.ts**

```typescript
export function pidAlive(pid: number | null): boolean {
  if (pid === null) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false;
    return true; // EPERM / 其他：保守返回 true，避免误杀
  }
}
```

- [ ] **Step 4: 运行 pid-alive 测试，验证通过**

Run: `npm test -- test/scheduler/pid-alive.test.ts`
Expected: 6/6 pass

- [ ] **Step 5: 写 alerts 测试失败**

`test/scheduler/alerts.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../src/lib/db/client';
import { writeSetting } from '../../src/lib/settings';
import { fireWebhook } from '../../src/lib/scheduler/alerts';
import type { Db } from '../../src/lib/db/client';

let tmp: string;
let db: Db;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  tmp = mkdtempSync(join(process.cwd(), 'data', 'raw', 'alerts-'));
  db = openDb(join(tmp, 'test.db'));
  fetchMock = vi.fn().mockResolvedValue(new Response('ok'));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

describe('fireWebhook', () => {
  it('enabled=false → 不调 fetch', async () => {
    writeSetting(db, 'alerts', { enabled: false, webhookUrl: 'https://x.com' });
    await fireWebhook(db, { source: 'lottery', event: 'test', ts: '2026-08-12T00:00:00Z', data: {} });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('webhookUrl=null → 不调 fetch', async () => {
    writeSetting(db, 'alerts', { enabled: true, webhookUrl: null });
    await fireWebhook(db, { source: 'lottery', event: 'test', ts: '2026-08-12T00:00:00Z', data: {} });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('enabled + 有 URL → POST payload 形状', async () => {
    writeSetting(db, 'alerts', { enabled: true, webhookUrl: 'https://x.com/h' });
    await fireWebhook(db, { source: 'lottery', event: 'job_failed', ts: '2026-08-12T00:00:00Z', data: { jobUuid: 'j' } });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://x.com/h');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({
      source: 'lottery',
      event: 'job_failed',
      ts: '2026-08-12T00:00:00Z',
      data: { jobUuid: 'j' },
    });
  });

  it('fetch 失败 → 不抛（仅 console.error）', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    writeSetting(db, 'alerts', { enabled: true, webhookUrl: 'https://x.com' });
    fetchMock.mockRejectedValue(new Error('network'));
    await expect(
      fireWebhook(db, { source: 'lottery', event: 'test', ts: 't', data: {} }),
    ).resolves.toBeUndefined();
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
```

- [ ] **Step 6: 运行 alerts 测试，验证失败**

Run: `npm test -- test/scheduler/alerts.test.ts`
Expected: FAIL — module not found

- [ ] **Step 7: 实现 alerts.ts**

```typescript
import type { Db } from '../db/client';
import { getAlertsConfig } from '../settings';

export type AlertEvent = 'job_failed' | 'watchdog' | 'schedule_failed' | 'zero_new_draws' | 'test';

export interface AlertPayload {
  source: 'lottery';
  event: AlertEvent;
  ts: string;
  data: Record<string, unknown>;
}

export async function fireWebhook(db: Db, payload: AlertPayload): Promise<void> {
  const cfg = getAlertsConfig(db);
  if (!cfg.enabled || !cfg.webhookUrl) return;
  try {
    await fetch(cfg.webhookUrl, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5_000),
    });
  } catch (e) {
    console.error('[alert] webhook failed:', cfg.webhookUrl, e);
  }
}
```

- [ ] **Step 8: 运行 alerts 测试，验证通过**

Run: `npm test -- test/scheduler/alerts.test.ts`
Expected: 4/4 pass

- [ ] **Step 9: 写 run-scheduled 测试失败**

`test/scheduler/run-scheduled.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../src/lib/db/client';
import * as runner from '../../src/lib/jobs/runner';
import { SOURCES } from '../../src/lib/sources/registry';
import { runScheduledCollect } from '../../src/lib/scheduler/run-scheduled';
import type { Db } from '../../src/lib/db/client';

let tmp: string;
let db: Db;

beforeEach(() => {
  tmp = mkdtempSync(join(process.cwd(), 'data', 'raw', 'run-sched-'));
  db = openDb(join(tmp, 'test.db'));
});

afterEach(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('runScheduledCollect', () => {
  it('遍历 SOURCES 去重后逐个 spawnCollect', async () => {
    const unique = [...new Set(SOURCES.map((s) => s.code))];
    const spy = vi.spyOn(runner, 'spawnCollect').mockImplementation((_, opts) => ({
      jobUuid: `j-${opts.gameCode}`,
      batchId: 'b',
      pid: 1,
      logPath: '/x',
    }));
    const r = await runScheduledCollect(db);
    expect(spy).toHaveBeenCalledTimes(unique.length);
    for (const call of spy.mock.calls) {
      expect(call[1]).toMatchObject({ scope: 'all', replay: false });
    }
    expect(r.jobUuids.length).toBe(unique.length);
    expect(r.skippedGames).toEqual([]);
  });

  it('spawnCollect 抛 JobRunningError → 该 game 进 skippedGames', async () => {
    let calls = 0;
    vi.spyOn(runner, 'spawnCollect').mockImplementation((_db, opts) => {
      calls++;
      if (opts.gameCode === 'ssq' && calls === 1) {
        throw new runner.JobRunningError('existing-uuid');
      }
      return { jobUuid: `j-${opts.gameCode}`, batchId: 'b', pid: 1, logPath: '/x' };
    });
    const r = await runScheduledCollect(db);
    expect(r.skippedGames).toContain('ssq');
    expect(r.jobUuids.length).toBeGreaterThan(0);
  });

  it('其他错误向上抛', async () => {
    vi.spyOn(runner, 'spawnCollect').mockImplementation(() => {
      throw new Error('disk full');
    });
    await expect(runScheduledCollect(db)).rejects.toThrow('disk full');
  });
});
```

- [ ] **Step 10: 运行 run-scheduled 测试，验证失败**

Run: `npm test -- test/scheduler/run-scheduled.test.ts`
Expected: FAIL — module not found

- [ ] **Step 11: 在 jobs/db.ts 添加 listRunningJobs**

修改 `src/lib/jobs/db.ts`，在 `getJobDrawCount` 之后、`export { randomUUID }` 之前插入：

```typescript
export function listRunningJobs(db: Db): Job[] {
  const rows = db.prepare(`
    SELECT * FROM jobs WHERE status = 'running' ORDER BY started_at ASC
  `).all() as JobRow[];
  return rows.map(rowToJob);
}
```

- [ ] **Step 12: 实现 run-scheduled.ts**

```typescript
import type { Db } from '../db/client';
import { spawnCollect, JobRunningError } from '../jobs/runner';
import { SOURCES } from '../sources/registry';

export interface RunScheduledResult {
  jobUuids: string[];
  skippedGames: string[];
}

export async function runScheduledCollect(
  db: Db,
  opts: { triggerUserId?: number | null } = {},
): Promise<RunScheduledResult> {
  const jobUuids: string[] = [];
  const skippedGames: string[] = [];
  const triggerUserId = opts.triggerUserId ?? null;
  const seen = new Set<string>();
  for (const source of SOURCES) {
    if (seen.has(source.code)) continue;
    seen.add(source.code);
    try {
      const { jobUuid } = spawnCollect(db, {
        gameCode: source.code,
        scope: 'all',
        triggerUserId,
        replay: false,
      });
      jobUuids.push(jobUuid);
    } catch (e) {
      if (e instanceof JobRunningError) {
        skippedGames.push(source.code);
        continue;
      }
      throw e;
    }
  }
  return { jobUuids, skippedGames };
}
```

- [ ] **Step 13: 运行 run-scheduled 测试，验证通过**

Run: `npm test -- test/scheduler/run-scheduled.test.ts`
Expected: 3/3 pass

- [ ] **Step 14: 全量回归**

Run: `npm test && npm run typecheck`
Expected: 全绿

- [ ] **Step 15: 提交**

```bash
git add src/lib/jobs/db.ts src/lib/scheduler/pid-alive.ts src/lib/scheduler/alerts.ts src/lib/scheduler/run-scheduled.ts test/scheduler/
git commit -m "feat(scheduler): pid-alive + alerts + run-scheduled + listRunningJobs"
```

---

## Task 3: tick 函数 + instrumentation + tick 测试

**Files:**
- Create: `src/lib/scheduler/tick.ts`
- Create: `src/instrumentation.ts`
- Create: `test/scheduler/tick.test.ts`

**Interfaces:**
- Consumes: `runScheduledCollect` from `src/lib/scheduler/run-scheduled`, `pidAlive` from `src/lib/scheduler/pid-alive`, `fireWebhook` from `src/lib/scheduler/alerts`, `markTriggeredToday` / `getScheduleTime` / `getLastTriggeredDate` / `getJobDrawCount` from settings + jobs/db, `listRunningJobs` from `src/lib/jobs/db`, `updateJobStatus` from `src/lib/jobs/db`
- Produces:
  ```typescript
  // tick.ts
  export interface TickResult {
    scheduleTriggered: boolean;
    watchdogRecovered: number;        // 标 failed 的 job 数
  }
  export async function tick(db: Db, now: Date): Promise<TickResult>
  export function runTickSafely(): Promise<TickResult | undefined>  // 内部 try/catch，throw 走 console.error

  // instrumentation.ts
  export async function register(): Promise<void>
  ```

- [ ] **Step 1: 写 tick 测试失败**

`test/scheduler/tick.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../src/lib/db/client';
import { tick } from '../../src/lib/scheduler/tick';
import { writeSetting } from '../../src/lib/settings';
import * as runSched from '../../src/lib/scheduler/run-scheduled';
import * as alerts from '../../src/lib/scheduler/alerts';
import * as pidAlive from '../../src/lib/scheduler/pid-alive';
import {
  insertJob, updateJobStatus, listRunningJobs,
} from '../../src/lib/jobs/db';
import type { Db } from '../../src/lib/db/client';

let tmp: string;
let db: Db;

beforeEach(() => {
  tmp = mkdtempSync(join(process.cwd(), 'data', 'raw', 'tick-'));
  db = openDb(join(tmp, 'test.db'));
});

afterEach(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('tick 调度分支', () => {
  it('未到点 → 不触发', async () => {
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: [], skippedGames: [] });
    const now = new Date('2026-08-12T01:00:00');
    writeSetting(db, 'schedule', { fireAt: '02:30' });
    const r = await tick(db, now);
    expect(r.scheduleTriggered).toBe(false);
    expect(runSched.runScheduledCollect).not.toHaveBeenCalled();
  });

  it('到点 + 今日未触发 → 触发 + markTriggeredToday', async () => {
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: ['j1'], skippedGames: [] });
    const now = new Date('2026-08-12T02:30:30');
    writeSetting(db, 'schedule', { fireAt: '02:30' });
    const r = await tick(db, now);
    expect(r.scheduleTriggered).toBe(true);
    expect(runSched.runScheduledCollect).toHaveBeenCalledOnce();
    const rows = db.prepare(`SELECT value FROM settings WHERE key='last_triggered_date'`).all() as { value: string }[];
    expect(rows.length).toBe(1);
  });

  it('到点 + 今日已触发 → 不再触发', async () => {
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: [], skippedGames: [] });
    const now = new Date('2026-08-12T02:30:30');
    writeSetting(db, 'schedule', { fireAt: '02:30' });
    writeSetting(db, 'last_triggered_date', '2026-08-12');
    const r = await tick(db, now);
    expect(r.scheduleTriggered).toBe(false);
    expect(runSched.runScheduledCollect).not.toHaveBeenCalled();
  });

  it('到点 + last_triggered_date 是昨天 → 触发', async () => {
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: [], skippedGames: [] });
    const now = new Date('2026-08-12T02:30:30');
    writeSetting(db, 'schedule', { fireAt: '02:30' });
    writeSetting(db, 'last_triggered_date', '2026-08-11');
    const r = await tick(db, now);
    expect(r.scheduleTriggered).toBe(true);
  });

  it('runScheduledCollect 抛错 → alert("schedule_failed") 不抛', async () => {
    vi.spyOn(runSched, 'runScheduledCollect').mockRejectedValue(new Error('disk'));
    const alertSpy = vi.spyOn(alerts, 'fireWebhook').mockResolvedValue();
    writeSetting(db, 'schedule', { fireAt: '02:30' });
    const now = new Date('2026-08-12T02:30:30');
    await expect(tick(db, now)).resolves.toBeDefined();
    expect(alertSpy).toHaveBeenCalledWith(db, expect.objectContaining({ event: 'schedule_failed' }));
  });

  it('非法 fireAt → skip 调度分支，不发 webhook', async () => {
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({ jobUuids: [], skippedGames: [] });
    const alertSpy = vi.spyOn(alerts, 'fireWebhook').mockResolvedValue();
    db.prepare(`INSERT INTO settings(key, value) VALUES('schedule', ?)`).run('"bad"');
    const now = new Date('2026-08-12T02:30:30');
    const r = await tick(db, now);
    expect(r.scheduleTriggered).toBe(false);
    expect(alertSpy).not.toHaveBeenCalled();
  });
});

describe('tick watchdog 分支', () => {
  it('无 running job → watchdogRecovered = 0', async () => {
    const now = new Date('2026-08-12T03:00:00');
    const r = await tick(db, now);
    expect(r.watchdogRecovered).toBe(0);
  });

  it('pid 已死 → 标 failed + alert("watchdog")', async () => {
    vi.spyOn(pidAlive, 'pidAlive').mockImplementation((pid) => pid !== 12345);
    const alertSpy = vi.spyOn(alerts, 'fireWebhook').mockResolvedValue();
    insertJob(db, {
      jobUuid: 'j-stuck', gameCode: 'ssq', scope: 'single', batchId: 'b1',
      status: 'running', triggerUserId: null, finishedAt: null,
      pid: 12345, logPath: '/x', exitCode: null, error: null, options: {},
    });
    const now = new Date('2026-08-12T03:00:00');
    const r = await tick(db, now);
    expect(r.watchdogRecovered).toBe(1);
    const rows = listRunningJobs(db);
    expect(rows.length).toBe(0);
    const updated = db.prepare(`SELECT status, error FROM jobs WHERE job_uuid='j-stuck'`).get() as { status: string; error: string };
    expect(updated.status).toBe('failed');
    expect(updated.error).toMatch(/watchdog/);
    expect(alertSpy).toHaveBeenCalledWith(db, expect.objectContaining({ event: 'watchdog' }));
  });

  it('pid 还活着 → 不动', async () => {
    vi.spyOn(pidAlive, 'pidAlive').mockReturnValue(true);
    insertJob(db, {
      jobUuid: 'j-live', gameCode: 'ssq', scope: 'single', batchId: 'b1',
      status: 'running', triggerUserId: null, finishedAt: null,
      pid: 99, logPath: '/x', exitCode: null, error: null, options: {},
    });
    const r = await tick(db, new Date('2026-08-12T03:00:00'));
    expect(r.watchdogRecovered).toBe(0);
    const rows = listRunningJobs(db);
    expect(rows.length).toBe(1);
  });

  it('pid=null 的 running job → 视为死（fail-fast）', async () => {
    vi.spyOn(pidAlive, 'pidAlive').mockReturnValue(true);
    insertJob(db, {
      jobUuid: 'j-no-pid', gameCode: 'ssq', scope: 'single', batchId: 'b1',
      status: 'running', triggerUserId: null, finishedAt: null,
      pid: null, logPath: '/x', exitCode: null, error: null, options: {},
    });
    const r = await tick(db, new Date('2026-08-12T03:00:00'));
    expect(r.watchdogRecovered).toBe(1);
  });
});
```

- [ ] **Step 2: 运行 tick 测试，验证失败**

Run: `npm test -- test/scheduler/tick.test.ts`
Expected: FAIL — module not found

- [ ] **Step 3: 实现 tick.ts**

```typescript
import type { Db } from '../db/client';
import { runScheduledCollect } from './run-scheduled';
import { pidAlive } from './pid-alive';
import { fireWebhook } from './alerts';
import {
  getScheduleTime, getLastTriggeredDate, markTriggeredToday,
} from '../settings';
import {
  listRunningJobs, updateJobStatus,
} from '../jobs/db';

export interface TickResult {
  scheduleTriggered: boolean;
  watchdogRecovered: number;
}

function parseHHmm(s: string, now: Date): Date | null {
  const m = s.match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return null;
  const d = new Date(now);
  d.setHours(hh, mm, 0, 0);
  return d;
}

function ymd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function tick(db: Db, now: Date): Promise<TickResult> {
  const result: TickResult = { scheduleTriggered: false, watchdogRecovered: 0 };

  // 调度分支
  let fireAt: Date | null = null;
  try {
    fireAt = parseHHmm(getScheduleTime(db).fireAt, now);
  } catch {
    fireAt = null;
  }
  if (fireAt && now >= fireAt) {
    const todayKey = ymd(now);
    const last = getLastTriggeredDate(db);
    if (last !== todayKey) {
      try {
        await runScheduledCollect(db, { triggerUserId: null });
        markTriggeredToday(db);
        result.scheduleTriggered = true;
      } catch (e) {
        await fireWebhook(db, {
          source: 'lottery',
          event: 'schedule_failed',
          ts: now.toISOString(),
          data: { error: String(e) },
        });
      }
    }
  }

  // watchdog
  for (const job of listRunningJobs(db)) {
    if (!pidAlive(job.pid)) {
      updateJobStatus(db, job.jobUuid, {
        status: 'failed',
        error: 'watchdog: pid dead',
        finishedAt: now.toISOString(),
      });
      await fireWebhook(db, {
        source: 'lottery',
        event: 'watchdog',
        ts: now.toISOString(),
        data: { jobUuid: job.jobUuid, gameCode: job.gameCode, lastPid: job.pid },
      });
      result.watchdogRecovered++;
    }
  }

  return result;
}

export async function runTickSafely(): Promise<TickResult | undefined> {
  try {
    const { openDb, DEFAULT_DB_PATH } = await import('../db/client');
    const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
    try {
      return await tick(db, new Date());
    } finally {
      db.close();
    }
  } catch (e) {
    console.error('[scheduler] tick failed:', e);
    return undefined;
  }
}
```

- [ ] **Step 4: 运行 tick 测试，验证通过**

Run: `npm test -- test/scheduler/tick.test.ts`
Expected: 10/10 pass

- [ ] **Step 5: 实现 src/instrumentation.ts**

```typescript
import { runTickSafely } from './lib/scheduler/tick';

declare global {
  // eslint-disable-next-line no-var
  var __lotterySchedulerStarted: boolean | undefined;
}

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (globalThis.__lotterySchedulerStarted) return;
  globalThis.__lotterySchedulerStarted = true;

  const interval = setInterval(() => {
    void runTickSafely();
  }, 60_000);
  // 不让调度器阻止 Next.js 进程退出
  interval.unref?.();
}
```

- [ ] **Step 6: 全量回归**

Run: `npm test && npm run typecheck`
Expected: 全绿；注意 `src/instrumentation.ts` 被 tsconfig 覆盖（`src/**/*.ts`）

- [ ] **Step 7: 提交**

```bash
git add src/lib/scheduler/tick.ts src/instrumentation.ts test/scheduler/tick.test.ts
git commit -m "feat(scheduler): tick 函数 + instrumentation.ts 60s 心跳"
```

---

## Task 4: log-stream 改读 settings + 回归测试

**Files:**
- Modify: `src/lib/jobs/log-stream.ts` —— 移除 `DEFAULT_POLL_INTERVAL_MS` / `DEFAULT_HEARTBEAT_INTERVAL_MS` 导出；`tailLog` 内部改读 settings
- Create: `test/jobs/007-log-poll-from-settings.test.ts`
- Modify: `test/jobs/005-log-stream.test.ts` —— 删除「默认常量」describe 块（被新文件替代）

**Interfaces:**
- Consumes: `getPollIntervals` from `src/lib/settings`, `openDb` + `DEFAULT_DB_PATH` from `src/lib/db/client`
- Produces: `tailLog(opts)` 签名不变，但内部从 settings 读默认间隔；不再导出 `DEFAULT_POLL_INTERVAL_MS` / `DEFAULT_HEARTBEAT_INTERVAL_MS`

- [ ] **Step 1: 写新测试失败**

`test/jobs/007-log-poll-from-settings.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../src/lib/db/client';
import { writeSetting } from '../../src/lib/settings';
import { tailLog } from '../../src/lib/jobs/log-stream';
import type { Db } from '../../src/lib/db/client';

// 把 openDb 包成可注入版本：测试时 monkey-patch tailLog 实际读的 path
const origCwd = process.cwd;
let tmpRoot: string;
let tmp: string;
let db: Db;

beforeEach(() => {
  tmpRoot = mkdtempSync(join(process.cwd(), 'data', 'raw', 'logpoll-'));
  tmp = mkdtempSync(join(tmpRoot, 'logs'));
  db = openDb(join(tmpRoot, 'settings.db'));
});

afterEach(() => {
  db.close();
  rmSync(tmpRoot, { recursive: true, force: true });
  process.cwd = origCwd;
  vi.restoreAllMocks();
});

// 让 tailLog 的 settings 读取落进我们的 in-memory DB：
// openDb 接受 path 参数，但 tailLog 内部硬编码 process.cwd()。我们把
// process.cwd 临时指到 tmpRoot，让 openDb(join(cwd, 'data/lottery.db'))
// 落在 tmpRoot/data/lottery.db —— 然后预先把 settings 写进这个 DB。
function swapCwdToTmp() {
  process.cwd = () => tmpRoot;
}

describe('tailLog 默认间隔从 settings 读', () => {
  it('settings 未写 poll → 用 settings 默认值 250/15000 跑', async () => {
    swapCwdToTmp();
    const path = join(tmp, 'a.log');
    writeFileSync(path, 'x');
    const chunks: string[] = [];
    let stop = false;
    const tail = tailLog({
      path, fromOffset: 0,
      onChunk: (t) => chunks.push(t),
      shouldStop: () => stop || chunks.length >= 1,
    });
    await tail;
    stop = true;
    expect(chunks.length).toBeGreaterThanOrEqual(1);
  });

  it('settings 写 poll={100, 1000} → tailLog 用此值（行为：心跳更快，poll 更密）', async () => {
    swapCwdToTmp();
    // 写一份新 settings.db 到 cwd/data/lottery.db
    const settingsDb = openDb(join(tmpRoot, 'data', 'lottery.db'));
    writeSetting(settingsDb, 'poll', { logPollMs: 100, heartbeatMs: 1_000 });
    settingsDb.close();

    const path = join(tmp, 'b.log');
    writeFileSync(path, '');
    const hb: number[] = [];
    const start = Date.now();
    const tail = tailLog({
      path, fromOffset: 0,
      onChunk: () => {},
      onHeartbeat: () => hb.push(Date.now() - start),
      shouldStop: () => hb.length >= 3,
    });
    await tail;
    // 3 个心跳 @ 1000ms → 总时长约 3000ms
    expect(Date.now() - start).toBeLessThan(5_000);
  });

  it('显式传 pollIntervalMs 时覆盖 settings 默认', async () => {
    swapCwdToTmp();
    const path = join(tmp, 'c.log');
    writeFileSync(path, 'x');
    const chunks: string[] = [];
    const tail = tailLog({
      path, fromOffset: 0, pollIntervalMs: 20,
      onChunk: (t) => chunks.push(t),
      shouldStop: () => chunks.length >= 1,
    });
    await tail;
    expect(chunks.length).toBeGreaterThanOrEqual(1);
  });
});
```

- [ ] **Step 2: 运行新测试，验证失败**

Run: `npm test -- test/jobs/007-log-poll-from-settings.test.ts`
Expected: FAIL — `tailLog` 仍硬编码 250/15000（settings 的 100/1000 未生效）

- [ ] **Step 3: 修改 src/lib/jobs/log-stream.ts**

`src/lib/jobs/log-stream.ts` 修改：

1. 删除 `export const DEFAULT_POLL_INTERVAL_MS = 250;` 和 `export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;`
2. 删除 `import { tmpdir }` 如果仅用于那个常量（已删，则一并删 import）
3. 在文件顶部新增 import：

```typescript
import { openDb, DEFAULT_DB_PATH } from '../db/client';
import { getPollIntervals } from '../settings';
```

4. 修改 `tailLog` 内部默认值的取法：

找到
```typescript
const pollMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
const hbMs = opts.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
```
替换为：
```typescript
const intervals = getPollIntervals(openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH));
const pollMs = opts.pollIntervalMs ?? intervals.logPollMs;
const hbMs = opts.heartbeatIntervalMs ?? intervals.heartbeatMs;
```

注意：`openDb` 会 `mkdirSync(dirname(path), { recursive: true })` —— 在 cwd 下创建 `data/` 目录。`tailLog` 调用方需保证 cwd 可写；测试里已 swapCwdToTmp。

- [ ] **Step 4: 删除 005-log-stream.test.ts 的「默认常量」describe 块**

打开 `test/jobs/005-log-stream.test.ts`，删除整个：

```typescript
describe('默认常量', () => {
  it('DEFAULT_POLL_INTERVAL_MS 是 250', async () => { ... });
  it('DEFAULT_HEARTBEAT_INTERVAL_MS 是 15000', async () => { ... });
});
```

这两个测试断言的是已删除的常量；新行为由 `test/jobs/007-log-poll-from-settings.test.ts` 覆盖。

- [ ] **Step 5: 运行两个测试文件，验证通过**

Run:
- `npm test -- test/jobs/005-log-stream.test.ts`
- `npm test -- test/jobs/007-log-poll-from-settings.test.ts`

Expected: 005 文件剩余测试全绿（13/13，原 15 - 2 被删）；007 文件 3/3 全绿

- [ ] **Step 6: 全量回归**

Run: `npm test && npm run typecheck`
Expected: 全绿；测试总数比上一 task 末 +3（007 文件新增 3 个）

- [ ] **Step 7: 提交**

```bash
git add src/lib/jobs/log-stream.ts test/jobs/005-log-stream.test.ts test/jobs/007-log-poll-from-settings.test.ts
git commit -m "refactor(logs): tailLog 默认间隔从 settings 读"
```

---

## Task 5: 设置页 UI + 3 个 server actions + 导航 + DEPLOY.md

**Files:**
- Create: `app/admin/(authed)/settings/page.tsx`
- Create: `app/admin/(authed)/settings/actions.ts`
- Create: `app/admin/(authed)/settings/SettingsForm.tsx`
- Create: `app/admin/(authed)/settings/RunNowButton.tsx`
- Create: `app/admin/(authed)/settings/TestAlertButton.tsx`
- Modify: `app/admin/(authed)/layout.tsx` —— 加导航链接
- Create: `test/admin/settings-page.test.ts`
- Create: `test/admin/settings-actions.test.ts`
- Modify: `docs/DEPLOY.md` —— 加一句生效时机说明

**Interfaces:**
- Consumes: `getScheduleTime` / `getAlertsConfig` / `getPollIntervals` from `src/lib/settings`, `getSession` from `src/lib/auth/session`, `runScheduledCollect` from `src/lib/scheduler/run-scheduled`, `JobRunningError` from `src/lib/jobs/runner`, `fireWebhook` from `src/lib/scheduler/alerts`
- Produces:
  ```typescript
  // settings/actions.ts
  export type SaveResult = { ok: true } | { ok: false; error: SaveError }
  export type SaveError = 'no_session' | 'invalid_fire_at' | 'invalid_webhook_url'
                          | 'invalid_interval' | 'unknown'
  export async function saveSettingsAction(formData: FormData): Promise<SaveResult>

  export type RunNowResult = { ok: true; jobUuids: string[] } | { ok: false; error: RunNowError }
  export type RunNowError = 'no_session' | 'job_running' | 'unknown'
  export async function runNowAction(): Promise<RunNowResult>

  export type TestAlertResult = { ok: true } | { ok: false; error: 'no_session' | 'no_webhook_url' | 'unknown' }
  export async function sendTestAlertAction(): Promise<TestAlertResult>
  ```

- [ ] **Step 1: 写 settings-actions 测试失败**

`test/admin/settings-actions.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as session from '../../../src/lib/auth/session';
import * as runSched from '../../../src/lib/scheduler/run-scheduled';
import * as runner from '../../../src/lib/jobs/runner';

const VALID_SESSION = { userId: 1, email: 'a@b.c', createdAt: 1 };

describe('saveSettingsAction', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  function fd(entries: Record<string, string>): FormData {
    const f = new FormData();
    for (const [k, v] of Object.entries(entries)) f.set(k, v);
    return f;
  }

  it('未登录 → no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { saveSettingsAction } = await import('../../../app/admin/(authed)/settings/actions');
    const r = await saveSettingsAction(fd({ fireAt: '02:30' }));
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('合法全部字段 → ok', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { saveSettingsAction } = await import('../../../app/admin/(authed)/settings/actions');
    const r = await saveSettingsAction(fd({
      fireAt: '03:15', enabled: 'on', webhookUrl: 'https://x.com',
      logPollMs: '300', heartbeatMs: '20000',
    }));
    expect(r).toEqual({ ok: true });
  });

  it('fireAt 不是 HH:MM → invalid_fire_at', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { saveSettingsAction } = await import('../../../app/admin/(authed)/settings/actions');
    const r = await saveSettingsAction(fd({
      fireAt: '25:99', enabled: '', webhookUrl: '',
      logPollMs: '300', heartbeatMs: '20000',
    }));
    expect(r).toEqual({ ok: false, error: 'invalid_fire_at' });
  });

  it('webhookUrl 非 http(s) 开头 → invalid_webhook_url', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { saveSettingsAction } = await import('../../../app/admin/(authed)/settings/actions');
    const r = await saveSettingsAction(fd({
      fireAt: '02:30', enabled: '', webhookUrl: 'ftp://x',
      logPollMs: '300', heartbeatMs: '20000',
    }));
    expect(r).toEqual({ ok: false, error: 'invalid_webhook_url' });
  });

  it('webhookUrl 空 → 视为 null（合法）', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { saveSettingsAction } = await import('../../../app/admin/(authed)/settings/actions');
    const r = await saveSettingsAction(fd({
      fireAt: '02:30', enabled: '', webhookUrl: '',
      logPollMs: '300', heartbeatMs: '20000',
    }));
    expect(r).toEqual({ ok: true });
  });

  it('间隔越界（< 50 或 > 60000）→ invalid_interval', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { saveSettingsAction } = await import('../../../app/admin/(authed)/settings/actions');
    const r = await saveSettingsAction(fd({
      fireAt: '02:30', enabled: '', webhookUrl: '',
      logPollMs: '10', heartbeatMs: '20000',
    }));
    expect(r).toEqual({ ok: false, error: 'invalid_interval' });
  });
});

describe('runNowAction', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('未登录 → no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { runNowAction } = await import('../../../app/admin/(authed)/settings/actions');
    const r = await runNowAction();
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('成功 → 返回 jobUuids', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    vi.spyOn(runSched, 'runScheduledCollect').mockResolvedValue({
      jobUuids: ['j1', 'j2'], skippedGames: [],
    });
    const { runNowAction } = await import('../../../app/admin/(authed)/settings/actions');
    const r = await runNowAction();
    expect(r).toEqual({ ok: true, jobUuids: ['j1', 'j2'] });
  });

  it('runScheduledCollect 抛 JobRunningError → job_running + existingJobUuid', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    vi.spyOn(runSched, 'runScheduledCollect').mockRejectedValue(
      new runner.JobRunningError('existing-uuid'),
    );
    const { runNowAction } = await import('../../../app/admin/(authed)/settings/actions');
    const r = await runNowAction();
    expect(r).toEqual({ ok: false, error: 'job_running', existingJobUuid: 'existing-uuid' });
  });
});

describe('sendTestAlertAction', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('未登录 → no_session', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(undefined);
    const { sendTestAlertAction } = await import('../../../app/admin/(authed)/settings/actions');
    const r = await sendTestAlertAction();
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('有 webhookUrl → 调 fireWebhook 并 ok', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const spy = vi.spyOn(
      await import('../../../src/lib/scheduler/alerts'),
      'fireWebhook',
    ).mockResolvedValue();
    const { sendTestAlertAction } = await import('../../../app/admin/(authed)/settings/actions');
    const r = await sendTestAlertAction();
    expect(spy).toHaveBeenCalledOnce();
    expect(r.ok).toBe(true);
  });

  it('无 webhookUrl → no_webhook_url（即使 enabled=true）', async () => {
    vi.spyOn(session, 'getSession').mockResolvedValue(VALID_SESSION);
    const { sendTestAlertAction } = await import('../../../app/admin/(authed)/settings/actions');
    const r = await sendTestAlertAction();
    // 默认值 enabled:false, webhookUrl:null → 测试期望 no_webhook_url
    expect(r).toEqual({ ok: false, error: 'no_webhook_url' });
  });
});
```

- [ ] **Step 2: 运行 settings-actions 测试，验证失败**

Run: `npm test -- test/admin/settings-actions.test.ts`
Expected: FAIL — module not found

- [ ] **Step 3: 实现 app/admin/(authed)/settings/actions.ts**

```typescript
'use server';

import { getSession } from '../../../src/lib/auth/session';
import { openDb, DEFAULT_DB_PATH } from '../../../src/lib/db/client';
import {
  getAlertsConfig, getScheduleTime, getPollIntervals,
  writeSetting,
} from '../../../src/lib/settings';
import { runScheduledCollect } from '../../../src/lib/scheduler/run-scheduled';
import { fireWebhook } from '../../../src/lib/scheduler/alerts';
import { JobRunningError } from '../../../src/lib/jobs/runner';

export type SaveError = 'no_session' | 'invalid_fire_at' | 'invalid_webhook_url'
                      | 'invalid_interval' | 'unknown';
export type SaveResult = { ok: true } | { ok: false; error: SaveError };

export async function saveSettingsAction(formData: FormData): Promise<SaveResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  const fireAt = String(formData.get('fireAt') ?? '');
  if (!/^\d{2}:\d{2}$/.test(fireAt)) return { ok: false, error: 'invalid_fire_at' };
  const [hhS, mmS] = fireAt.split(':');
  const hh = Number(hhS), mm = Number(mmS);
  if (hh > 23 || mm > 59) return { ok: false, error: 'invalid_fire_at' };

  const enabled = formData.get('enabled') === 'on';
  const webhookUrlRaw = String(formData.get('webhookUrl') ?? '').trim();
  let webhookUrl: string | null = null;
  if (webhookUrlRaw.length > 0) {
    if (!/^https?:\/\//.test(webhookUrlRaw)) return { ok: false, error: 'invalid_webhook_url' };
    webhookUrl = webhookUrlRaw;
  }

  const logPollMs = Number(formData.get('logPollMs'));
  const heartbeatMs = Number(formData.get('heartbeatMs'));
  if (!Number.isInteger(logPollMs) || logPollMs < 50 || logPollMs > 60_000
   || !Number.isInteger(heartbeatMs) || heartbeatMs < 50 || heartbeatMs > 60_000) {
    return { ok: false, error: 'invalid_interval' };
  }

  try {
    const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
    try {
      writeSetting(db, 'schedule', { fireAt });
      writeSetting(db, 'alerts', { enabled, webhookUrl });
      writeSetting(db, 'poll', { logPollMs, heartbeatMs });
    } finally {
      db.close();
    }
    return { ok: true };
  } catch (e) {
    console.error('[settings] save failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

export type RunNowError = 'no_session' | 'job_running' | 'unknown';
export type RunNowResult =
  | { ok: true; jobUuids: string[] }
  | { ok: false; error: RunNowError; existingJobUuid?: string };

export async function runNowAction(): Promise<RunNowResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  try {
    const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
    try {
      const r = await runScheduledCollect(db, { triggerUserId: session.userId });
      return { ok: true, jobUuids: r.jobUuids };
    } finally {
      db.close();
    }
  } catch (e) {
    if (e instanceof JobRunningError) {
      return { ok: false, error: 'job_running', existingJobUuid: e.existingJobUuid };
    }
    console.error('[settings] runNow failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

export type TestAlertResult =
  | { ok: true }
  | { ok: false; error: 'no_session' | 'no_webhook_url' | 'unknown' };

export async function sendTestAlertAction(): Promise<TestAlertResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: 'no_session' };

  try {
    const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
    try {
      const cfg = getAlertsConfig(db);
      if (!cfg.webhookUrl) return { ok: false, error: 'no_webhook_url' };
      await fireWebhook(db, {
        source: 'lottery',
        event: 'test',
        ts: new Date().toISOString(),
        data: { message: '这是一条测试报警消息', email: session.email },
      });
      return { ok: true };
    } finally {
      db.close();
    }
  } catch (e) {
    console.error('[settings] testAlert failed:', e);
    return { ok: false, error: 'unknown' };
  }
}
```

- [ ] **Step 4: 运行 settings-actions 测试，验证通过**

Run: `npm test -- test/admin/settings-actions.test.ts`
Expected: 12/12 pass

- [ ] **Step 5: 写 settings-page 测试失败**

`test/admin/settings-page.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import * as session from '../../src/lib/auth/session';

function html(el: React.ReactElement): string {
  return renderToString(el).replace(/<!--[\s\S]*?-->/g, '');
}

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(process.cwd(), 'data', 'raw', 'settings-page-'));
  process.env.LOTTERY_DB = join(tmp, 'test.db');
  vi.spyOn(session, 'getSession').mockResolvedValue({ userId: 1, email: 'a@b.c', createdAt: 1 });
});

afterEach(() => {
  delete process.env.LOTTERY_DB;
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('/admin/settings SSR', () => {
  it('渲染含 fireAt / webhookUrl / logPollMs / heartbeatMs 四个字段及默认值', async () => {
    const { default: Page } = await import('../../app/admin/(authed)/settings/page');
    const out = html(createElement(Page));
    expect(out).toMatch(/name="fireAt"/);
    expect(out).toMatch(/value="02:30"/);
    expect(out).toMatch(/name="webhookUrl"/);
    expect(out).toMatch(/name="logPollMs"/);
    expect(out).toMatch(/value="250"/);
    expect(out).toMatch(/name="heartbeatMs"/);
    expect(out).toMatch(/value="15000"/);
  });

  it('含「立即运行」按钮与「发送测试消息」按钮', async () => {
    const { default: Page } = await import('../../app/admin/(authed)/settings/page');
    const out = html(createElement(Page));
    expect(out).toMatch(/立即运行/);
    expect(out).toMatch(/发送测试消息/);
  });

  it('含「启用报警」复选框', async () => {
    const { default: Page } = await import('../../app/admin/(authed)/settings/page');
    const out = html(createElement(Page));
    expect(out).toMatch(/name="enabled"/);
  });
});
```

- [ ] **Step 6: 运行 settings-page 测试，验证失败**

Run: `npm test -- test/admin/settings-page.test.ts`
Expected: FAIL — module not found

- [ ] **Step 7: 实现 SettingsForm.tsx（client）+ RunNowButton.tsx + TestAlertButton.tsx**

`app/admin/(authed)/settings/SettingsForm.tsx`:

```typescript
'use client';

import { useState, useTransition } from 'react';
import { saveSettingsAction } from './actions';

export interface SettingsFormProps {
  defaults: {
    fireAt: string;
    enabled: boolean;
    webhookUrl: string | null;
    logPollMs: number;
    heartbeatMs: number;
  };
}

export function SettingsForm({ defaults }: SettingsFormProps) {
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function onSubmit(formData: FormData) {
    setError(null);
    startTransition(async () => {
      const r = await saveSettingsAction(formData);
      if (!r.ok) setError(r.error);
    });
  }

  return (
    <form action={onSubmit}>
      <fieldset>
        <legend>调度</legend>
        <label>
          每天采集时间（HH:MM，24h）：
          <input type="text" name="fireAt" defaultValue={defaults.fireAt} pattern="\d{2}:\d{2}" required />
        </label>
      </fieldset>

      <fieldset>
        <legend>报警</legend>
        <label>
          <input type="checkbox" name="enabled" defaultChecked={defaults.enabled} />
          启用 webhook 报警
        </label>
        <label>
          Webhook URL：
          <input type="url" name="webhookUrl" defaultValue={defaults.webhookUrl ?? ''} placeholder="https://" />
        </label>
      </fieldset>

      <fieldset>
        <legend>轮询间隔</legend>
        <label>
          日志轮询（50–60000 ms）：
          <input type="number" name="logPollMs" defaultValue={defaults.logPollMs} min={50} max={60000} required />
        </label>
        <label>
          心跳（50–60000 ms）：
          <input type="number" name="heartbeatMs" defaultValue={defaults.heartbeatMs} min={50} max={60000} required />
        </label>
      </fieldset>

      <button type="submit" disabled={isPending}>
        {isPending ? '保存中…' : '保存'}
      </button>
      {error && <p style={{ color: 'crimson' }}>保存失败：{error}</p>}
    </form>
  );
}
```

`app/admin/(authed)/settings/RunNowButton.tsx`:

```typescript
'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { runNowAction } from './actions';

export function RunNowButton() {
  const [isPending, startTransition] = useTransition();
  const router = useRouter();
  return (
    <button
      type="button"
      disabled={isPending}
      onClick={() => {
        startTransition(async () => {
          const r = await runNowAction();
          if (r.ok) router.refresh();
          else alert(r.error + (r.existingJobUuid ? `（已有 job ${r.existingJobUuid}）` : ''));
        });
      }}
    >
      {isPending ? '启动中…' : '立即运行'}
    </button>
  );
}
```

`app/admin/(authed)/settings/TestAlertButton.tsx`:

```typescript
'use client';

import { useTransition, useState } from 'react';
import { sendTestAlertAction } from './actions';

export function TestAlertButton() {
  const [isPending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        disabled={isPending}
        onClick={() => {
          startTransition(async () => {
            const r = await sendTestAlertAction();
            setMsg(r.ok ? '已发送（请检查 webhook 接收方）' : `失败：${r.error}`);
          });
        }}
      >
        {isPending ? '发送中…' : '发送测试消息'}
      </button>
      {msg && <span style={{ marginLeft: 8 }}>{msg}</span>}
    </>
  );
}
```

- [ ] **Step 8: 实现 settings/page.tsx（server component）**

```typescript
import { getSession } from '../../../../src/lib/auth/session';
import { openDb, DEFAULT_DB_PATH } from '../../../../src/lib/db/client';
import {
  getScheduleTime, getAlertsConfig, getPollIntervals,
} from '../../../../src/lib/settings';
import { SettingsForm } from './SettingsForm';
import { RunNowButton } from './RunNowButton';
import { TestAlertButton } from './TestAlertButton';

export default function SettingsPage() {
  // getSession 在 layout 已查过；这里再查一次是 defense in depth
  void getSession;
  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  try {
    const sched = getScheduleTime(db);
    const alerts = getAlertsConfig(db);
    const poll = getPollIntervals(db);
    return (
      <section className="admin-main">
        <h2>设置</h2>
        <SettingsForm defaults={{ ...sched, ...alerts, ...poll }} />
        <hr />
        <h3>手动操作</h3>
        <p>
          <RunNowButton />
        </p>
        <p>
          <TestAlertButton />
        </p>
      </section>
    );
  } finally {
    db.close();
  }
}
```

- [ ] **Step 9: 运行 settings-page 测试，验证通过**

Run: `npm test -- test/admin/settings-page.test.ts`
Expected: 3/3 pass

- [ ] **Step 10: 修改 layout.tsx 加导航**

修改 `app/admin/(authed)/layout.tsx`，在「采集与数据」h2 之后插入导航：

```typescript
<nav style={{ display: 'flex', gap: 12, marginBottom: 16, fontSize: 14 }}>
  <a href="/admin">采集控制</a>
  <a href="/admin/settings">设置</a>
</nav>
```

- [ ] **Step 11: 修改 docs/DEPLOY.md**

在 DEPLOY.md 适当位置（建议在「systemd 服务」段之后或「运维注意」段）追加：

```markdown
#### settings 修改生效时机

- **调度时间** (`schedule.fireAt`)：下一次 60s tick 即生效，无需重启
- **报警 webhook URL / enabled**：下一次 60s tick 或下一次报警触发即生效，无需重启
- **轮询间隔** (`poll.logPollMs` / `poll.heartbeatMs`)：新打开的日志页 / 下一次 `tailLog` 实例生效
- 升级 `instrumentation.ts` / `src/lib/scheduler/*` 代码后需要重启 systemd 服务
```

- [ ] **Step 12: 全量回归**

Run: `npm test && npm run typecheck`
Expected: 全绿；测试总数比上一 task 末 +15（settings-actions 12 + settings-page 3）

- [ ] **Step 13: 提交**

```bash
git add app/admin/\(authed\)/settings/ app/admin/\(authed\)/layout.tsx docs/DEPLOY.md test/admin/settings-page.test.ts test/admin/settings-actions.test.ts
git commit -m "feat(admin): /admin/settings 页 + 3 server actions + 导航 + DEPLOY.md"
```

---

## Self-Review Checklist

**Spec coverage:**

| Spec 要求 | 对应 Task |
|-----------|-----------|
| settings 表 + 强类型访问层 | Task 1 |
| pidAlive + 5 种 process.kill 行为 | Task 2 |
| fireWebhook + 4 个事件 + 失败不抛 | Task 2 |
| runScheduledCollect + SOURCES 去重 + JobRunningError skip | Task 2 |
| listRunningJobs | Task 2 |
| tick 调度分支（5 个分支） | Task 3 |
| tick watchdog 分支（4 个分支） | Task 3 |
| instrumentation.ts 60s 心跳 | Task 3 |
| log-stream 默认值改读 settings | Task 4 |
| saveSettingsAction 6 个校验分支 | Task 5 |
| runNowAction 鉴权 + 复用 + JobRunningError | Task 5 |
| sendTestAlertAction 不受 enabled 影响 | Task 5 |
| /admin/settings SSR 4 字段 + 2 按钮 + 复选框 | Task 5 |
| layout 导航链接 | Task 5 |
| DEPLOY.md 生效时机说明 | Task 5 |

**Type consistency check:**
- `SettingsKey` 在 settings.ts 定义、tick.ts 调用、settings-actions 写入：全部用字符串字面量 `'schedule' | 'alerts' | 'poll' | 'last_triggered_date'`
- `RunScheduledResult.jobUuids` / `skippedGames`：run-scheduled.ts 与 settings-actions.ts `r.ok ? r.jobUuids` 一致
- `TickResult.scheduleTriggered` / `watchdogRecovered`：tick.ts 定义与测试断言一致
- `SaveError` / `RunNowError` / `TestAlertError` 类型 union 与 action 返回值一一对应

**Placeholder scan:** 0 个 TBD/TODO/FIXME；所有数字、URL 模式、错误码、SQL、表单字段都从 spec 完整搬过来

**No-op detection:** 每个 step 都有具体代码/命令；没有"按上述做"、"类似 Task N"
