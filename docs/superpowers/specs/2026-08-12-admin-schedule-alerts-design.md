# 子项目 4/4：admin 调度 + 报警 + 设置 — 设计

## 目标

在保留子项目 1/4（Dashboard 只读）、2/4（触发/取消/回滚）、3/4（实时日志）的基础上，
补完 admin 自动化运维的最后一块：

- **调度**：每天固定时刻自动跑一次全量采集（默认 02:30，HH:MM 可配）
- **报警**：出问题时通过 webhook POST 通知（企业微信/钉钉/Slack 兼容）
- **Watchdog**：兜住 3/4 设计里点出的「collect 崩溃但 jobs.status 卡在 running」漏洞
- **设置页**：在 `/admin/settings` 集中管理调度/报警/轮询间隔，并提供「立即运行」手动按钮

## 范围（不做什么）

- ❌ cron 解析表达式（只用 HH:MM，不支持每周几/每月几号）
- ❌ per-game 独立调度（全局一个时刻一起跑；per-game 留待后续）
- ❌ 邮件 / 短信 / 钉钉自定义机器人以外的消息通道
- ❌ 报警历史/已读未读表（webhook 失败仅 console.error）
- ❌ 调度可视化日历
- ❌ 多用户/多时区（admin 单用户，服务器本地时区即可）
- ❌ 跨服务器调度（单实例，pid 检测假设同主机）
- ❌ 重新设计 2/4 的触发/取消/回滚路径
- ❌ 日志清理/归档策略

## 架构

```
┌──────────────────────────────────────────────────────────────────┐
│ Next.js process (server.js from standalone build)                │
│                                                                  │
│  src/instrumentation.ts  ← 放 src/ 下让 tsconfig 覆盖到           │
│   └─ register()                                                  │
│        ├─ NEXT_RUNTIME === 'nodejs' 才进入                       │
│        ├─ globalThis.__lotterySchedulerStarted 防 hot reload 重复 │
│        └─ setInterval(runTickSafely, 60_000).unref?.()           │
│                                                                  │
│  src/lib/scheduler/tick.ts (纯函数，可单测)                       │
│   └─ async function tick(db: Db, now: Date): Promise<TickResult> │
│        ├─ 调度分支：                                              │
│        │    getLastTriggeredDate(db) !== ymd(now) AND             │
│        │    now >= parseHHmm(getScheduleTime(db).fireAt, now)    │
│        │      → runScheduledCollect(db) → markTriggeredToday(db) │
│        │      → alert('zero_new_draws') if draws_added === 0    │
│        │      异常 → alert('schedule_failed', { error })        │
│        ├─ Watchdog 分支：                                        │
│        │    for job in listRunningJobs(db):                      │
│        │      if !pidAlive(job.pid):                             │
│        │        updateJobStatus(db, job.jobUuid,                 │
│        │          { status:'failed', error:'watchdog: pid dead', │
│        │            finishedAt: now })                           │
│        │        alert('watchdog', { jobUuid, gameCode, pid })    │
│        └─ 抛错不连环 alert —— runTickSafely 包一层 try/catch     │
│                                                                  │
│  src/lib/scheduler/alerts.ts                                     │
│   └─ async function fireWebhook(payload: AlertPayload):          │
│        if !getAlertsConfig(db).enabled: return                   │
│        if !getAlertsConfig(db).webhookUrl: return                │
│        fetch(url, { method:'POST', body: JSON.stringify(payload),│
│                  signal: AbortSignal.timeout(5_000) })           │
│          .catch(err => console.error('[alert]', err))            │
│        // 不抛、不重试、不写表                                    │
│                                                                  │
│  src/lib/scheduler/pid-alive.ts                                  │
│   └─ function pidAlive(pid: number | null): boolean              │
│        if pid == null return false                               │
│        try { process.kill(pid, 0); return true }                 │
│        catch (e) {                                               │
│          if (e.code === 'ESRCH') return false                    │
│          return true   // EPERM 等：进程活但属另一用户           │
│        }                                                         │
│                                                                  │
│  src/lib/scheduler/run-scheduled.ts                              │
│   └─ async function runScheduledCollect(db: Db): Promise<RunResult>│
│        // 与「立即运行」按钮共享                                  │
│        spawnCollect(db, { gameCode: undefined,  // = 全量         │
│                            replay: false,                         │
│                            triggerUserId: null })                 │
│        返回 { jobUuid, batchId }                                  │
│        「零新增」由调用方（tick / runNowAction）事后查 batch_id   │
│                                                                  │
│  src/lib/settings.ts                                             │
│   ├─ readSetting<T>(db, key, fallback, parse): T                  │
│   ├─ writeSetting(db, key, value): void                          │
│   ├─ getScheduleTime(db):  { fireAt: 'HH:MM' }   default '02:30' │
│   ├─ getAlertsConfig(db):   { enabled, webhookUrl }              │
│   │                        default { enabled:false, webhookUrl:null }│
│   ├─ getPollIntervals(db):  { logPollMs, heartbeatMs }           │
│   │                        default { logPollMs:250, heartbeatMs:15000 }│
│   ├─ getLastTriggeredDate(db): string | null   // 'YYYY-MM-DD'    │
│   └─ markTriggeredToday(db): void                                │
└──────────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────────┐
│ app/admin/(authed)/                                              │
│   ├─ page.tsx              (existing, 不动)                       │
│   ├─ settings/             ← 新增                                │
│   │   ├─ page.tsx          (server) GET 渲染当前 settings + 表单 │
│   │   ├─ actions.ts        saveSettingsAction / runNowAction /   │
│   │   │                    sendTestAlertAction                   │
│   │   ├─ SettingsForm.tsx  (client) 表单 + 保存按钮              │
│   │   ├─ RunNowButton.tsx  (client) 「立即运行」按钮             │
│   │   └─ TestAlertButton.tsx (client) 「发送测试消息」按钮        │
│   ├─ logs/[jobUuid]/...    (existing, 不动)                      │
│   └─ layout.tsx            (modify) 加导航链接                    │
└──────────────────────────────────────────────────────────────────┘
```

## 接口

### Server actions

```typescript
// app/admin/(authed)/settings/actions.ts

export async function saveSettingsAction(
  formData: FormData,
): Promise<SaveResult>

export async function runNowAction(): Promise<RunNowResult>

export async function sendTestAlertAction(): Promise<TestAlertResult>
```

- 三个 action 内部第一行 `const session = await getSession(); if (!session) return { ok:false, error:'no_session' }`
- `saveSettingsAction` 解析 FormData 字段：
  - `fireAt` 字符串 → 校验 `^\d{2}:\d{2}$` 且 `0<=HH<=23, 0<=MM<=59`，否则 `{ ok:false, error:'invalid_fire_at' }`
  - `enabled` 复选 → boolean
  - `webhookUrl` 字符串 → 允许空串（视为 null）；非空则校验以 `http://` 或 `https://` 开头，否则 `invalid_webhook_url`
  - `logPollMs` / `heartbeatMs` 整数 → 校验 `>= 50` 且 `<= 60000`，否则 `invalid_interval`
  - 校验通过后一次性 `writeSetting(...)` 四个 key
- `runNowAction` 内部：
  - 调 `runScheduledCollect(db)` —— 同 tick 路径
  - 同 2/4：若已有 running job，按 `JobRunningError` 走 `{ ok:false, error:'job_running', existingJobUuid }`
- `sendTestAlertAction`：直接 `fireWebhook({ event:'test', ts:now, data:{ message:'...' } })`，不论 enabled 状态都允许发送（用户主动测）

### settings 模块

```typescript
// src/lib/settings.ts

export type FireAt = string;          // 'HH:MM' 24h
export interface ScheduleConfig { fireAt: FireAt }
export interface AlertsConfig {
  enabled: boolean;
  webhookUrl: string | null;
}
export interface PollConfig {
  logPollMs: number;
  heartbeatMs: number;
}

const DEFAULTS = {
  'schedule':    { fireAt: '02:30' },
  'alerts':      { enabled: false, webhookUrl: null },
  'poll':        { logPollMs: 250, heartbeatMs: 15_000 },
  'last_triggered_date': null,        // string | null
} as const;

export function readSetting<T>(
  db: Db,
  key: string,
  fallback: T,
  parse: (raw: string) => T,
): T

export function writeSetting<T>(
  db: Db,
  key: string,
  value: T,
  serialize?: (v: T) => string,        // 默认 JSON.stringify
): void

export function getScheduleTime(db): ScheduleConfig
export function getAlertsConfig(db): AlertsConfig
export function getPollIntervals(db): PollConfig
export function getLastTriggeredDate(db): string | null
export function markTriggeredToday(db): void
```

- `readSetting` 读 `SELECT value FROM settings WHERE key=?`；无行或 `parse` 抛错 → 返回 `fallback`，**不抛**
- `writeSetting` `INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`
- keys 常量：`'schedule'`、`'alerts'`、`'poll'`、`'last_triggered_date'`
- 类型校验失败（例如 DB 里塞了非 JSON 字符串）→ 走 fallback，绝不向上抛

### log-stream.ts 改动

```typescript
// src/lib/jobs/log-stream.ts (modify)
// 移除：
//   export const DEFAULT_POLL_INTERVAL_MS = 250;
//   export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
//
// tailLog(opts) 内部：
//   const intervals = getPollIntervals(openDb(DEFAULT_DB_PATH));
//   const pollMs = opts.pollIntervalMs ?? intervals.logPollMs;
//   const hbMs = opts.heartbeatIntervalMs ?? intervals.heartbeatMs;
//
// 每次 tailLog 调用都重新读一次 settings（不缓存）：
//   - 60s tick 内 log-stream 调用频率 ≈ 250ms × N tab；N 小时 24 时
//     settings 一行 SQLite read 耗时 < 0.1ms，负担可忽略
//   - 「可调」承诺由此兑现：保存后下一个 tail 实例即时生效
```

### Schema 003

```sql
-- src/lib/db/schema.ts SCHEMA 末尾追加：

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```

- 与现有 schema 002 一样直接 `applyMigrations` 里拼接到 `SCHEMA` 字符串，由 `db/client.ts` 在 openDb 时执行
- 编号延续：002 已用，003 自然接上
- `CREATE INDEX` 不需要（key 已是 PRIMARY KEY）

## 数据流

### 场景 A：每天 02:30 自动跑

1. `instrumentation.ts` 在 Next.js 启动时调 `register()`，注册 `setInterval(tick, 60_000)`
2. 02:30:01 的 tick：
   - `getLastTriggeredDate(db)` 返回 `null`（或昨天）
   - `parseHHmm('02:30', now)` = 今天 02:30:00
   - `now >= 02:30:00` 且 `lastTriggered !== todayKey`
   - 调 `runScheduledCollect(db)` → `spawnCollect({ gameCode: undefined, replay: false, triggerUserId: null })` 走 2/4 既有路径
   - `markTriggeredToday(db)` 写 `last_triggered_date = '2026-08-12'`
3. 后续 02:30:30 / 03:30:30 tick：`lastTriggered === todayKey` → 不再触发

### 场景 B：Next.js 02:00 重启（漏过一次）

- 重启后 02:30:30 第一次 tick：`lastTriggered === '2026-08-11'`，`now >= 02:30:00` → 触发 → 写 `2026-08-12`
- 接受为已知妥协（漏一次 ≈ 一日延迟；运维收到 watchdog 不会受影响，因为 running job 还没开始）

### 场景 C：collect 崩溃、jobs 卡 running

1. 03:00 collect 进程被 OOM kill，但未走到 `finishJob`
2. 03:00:30 tick 扫 `SELECT * FROM jobs WHERE status='running'`
3. 命中一条，`pid = 12345`
4. `pidAlive(12345)` → `process.kill(12345, 0)` 抛 ESRCH → false
5. `updateJobStatus(db, jobUuid, { status:'failed', error:'watchdog: pid dead', finishedAt: now })`
6. `alert('watchdog', { jobUuid, gameCode, lastPid })` → POST webhook

### 场景 D：用户在设置页点「立即运行」

1. `RunNowButton` onClick → POST `runNowAction()`
2. action 鉴权 → 调 `runScheduledCollect(db)`
3. 同 A 步骤 2，但**不**写 `last_triggered_date`（避免污染今天到点的判定）
4. 返回 `{ ok:true, jobUuid }`，UI 跳转或显示

### 场景 E：用户改完设置保存

1. `SettingsForm` onSubmit → `saveSettingsAction(formData)`
2. action 校验所有字段 → 任一不通过 → 返回 `{ ok:false, error: <code> }` → 表单显示具体错
3. 全部通过 → 写四个 key → revalidate `/admin/settings` → 表单刷新显示新值

## 错误处理

| 失败 | 行为 |
|------|------|
| settings 表空（首次启动） | `readSetting` 走 fallback，不抛 |
| settings 表里 `poll` 值非法 JSON | `parse` 抛错被捕获 → fallback，console.warn |
| tick 内 DB 查询失败 | `runTickSafely` catch → 60s 后重试；不连环发 webhook |
| `fireAt` 非法（保存时漏校验、tick 内发现） | tick 内若 `parseHHmm` 返回 null → skip 调度分支，不发 webhook |
| `webhookUrl` 配置但 fetch 失败 | console.error `[alert] ...`；不重试、不阻塞主流程 |
| `process.kill(pid,0)` 抛 EPERM | `pidAlive` 返回 true（保守，避免误杀） |
| pid 被新进程复用导致误杀 | 已知风险；同主机 60s 内复用概率极低；可接受 |
| `runNowAction` 已有 running job | 按 2/4 `JobRunningError` → `{ ok:false, error:'job_running', existingJobUuid }` |
| settings 写入失败（如 DB 锁） | action 抛 → UI 显示通用错误；不变更内存值 |
| Watchdog 把 false positive 标 failed | 用户在 3/4 日志页面能看到 `error: 'watchdog: pid dead'`，可对照排查 |

## 测试覆盖

### 单元测试（vitest）

| 文件 | 覆盖点 |
|------|--------|
| `test/jobs/006-settings.test.ts` | schema 003 落表；`readSetting` 缺行/坏 JSON 都回 fallback；`writeSetting` upsert；四个 `get*` 默认值 |
| `test/jobs/007-log-poll-from-settings.test.ts` | `tailLog` 默认间隔从 settings 读；写新值后下次 tailLog 用新值；不传 `pollIntervalMs` 仍能工作 |
| `test/scheduler/pid-alive.test.ts` | mock `process.kill`：正常返回 / ESRCH → false / EPERM → true / null → false |
| `test/scheduler/alerts.test.ts` | 4 个事件触发 payload 形状；fetch 失败不抛；disabled 时不调 fetch；URL 为 null 时不调 fetch |
| `test/scheduler/tick.test.ts` | 到点触发；未到点不触发；今天已触发不重复；collect 抛错发 `schedule_failed`；watchdog 命中死 pid；watchdog 忽略活 pid；watchdog 把死 job 标 failed |
| `test/scheduler/run-scheduled.test.ts` | 调用 `spawnCollect({ gameCode: undefined, replay: false })`；抛 `JobRunningError` 时透传 |
| `test/admin/settings-page.test.ts` | SSR 含 4 个表单项 + 默认值 + 「立即运行」+ 「发送测试消息」按钮 |
| `test/admin/settings-actions.test.ts` | `saveSettingsAction` 6 个校验分支（fireAt 非法/合法、URL 非法/合法、间隔非法/合法）；`runNowAction` 鉴权 + 复用 + running 拒绝；`sendTestAlertAction` 不受 enabled 影响 |

### 不在自动化内

- 真 webhook 接收（manual：用 webhook.site 测一次）
- 长时间运行的 watchdog 行为（manual：spawn 一个真 collect，kill -9，60s 后看 DB）
- instrumentation.ts 真在 Next.js 启动时跑（manual：`npm run build && node server.js` 看 log）

## 文件清单

### Create

- `src/lib/settings.ts`
- `src/lib/scheduler/tick.ts`
- `src/lib/scheduler/alerts.ts`
- `src/lib/scheduler/pid-alive.ts`
- `src/lib/scheduler/run-scheduled.ts`
- `app/admin/(authed)/settings/page.tsx`
- `app/admin/(authed)/settings/actions.ts`
- `app/admin/(authed)/settings/SettingsForm.tsx`
- `app/admin/(authed)/settings/RunNowButton.tsx`
- `app/admin/(authed)/settings/TestAlertButton.tsx`
- `src/instrumentation.ts`
- `test/jobs/006-settings.test.ts`
- `test/jobs/007-log-poll-from-settings.test.ts`
- `test/scheduler/pid-alive.test.ts`
- `test/scheduler/alerts.test.ts`
- `test/scheduler/tick.test.ts`
- `test/scheduler/run-scheduled.test.ts`
- `test/admin/settings-page.test.ts`
- `test/admin/settings-actions.test.ts`

### Modify

- `src/lib/db/schema.ts` —— `SCHEMA` 末尾追加 `CREATE TABLE settings`
- `src/lib/jobs/log-stream.ts` —— 移除 `DEFAULT_POLL_INTERVAL_MS` / `DEFAULT_HEARTBEAT_INTERVAL_MS` 常量导出，改读 settings
- `app/admin/(authed)/layout.tsx` —— 加导航链接（采集控制 / 日志 / 设置）
- `test/jobs/005-log-stream.test.ts` —— 「默认常量」describe 块被改掉：原断言 `DEFAULT_POLL_INTERVAL_MS === 250` / `DEFAULT_HEARTBEAT_INTERVAL_MS === 15_000` 不再适用；改为读 `data/raw/log-stream-*` 测试 tmp 下的 settings 表，验证 `tailLog` 在无显式参数时使用 settings 里的 `poll` 值。属于回归测试，跟着 Task 1（log-stream 改动）一起改
- `docs/DEPLOY.md` —— 加一句「轮询间隔修改后下一次 tail 实例生效；调度/报警 settings 修改后下一次 tick 生效，无需重启」

### 不动

- `src/lib/jobs/runner.ts`（直接复用 `spawnCollect`）
- `app/admin/(authed)/actions.ts`（2/4 的 4 个 action 不动）
- `proxy.ts`、auth 层、`app/admin/page.tsx`、`app/admin/logs/**`
- `src/scripts/collect.ts`（CLI flags 不变）

## 全局约束

- Next.js 16.3.0 + Turbopack：repo 内相对 import 不带 `.js` 后缀
- React 19：client component 必须 `'use client'`；server component 无 directive
- vitest 单测 + renderToString + createElement（无 jsdom）；新测试写在 `.ts` 而非 `.tsx`，故用 createElement 而非 JSX
- iron-session 已 wire；新 server actions 用 `getSession()` 守门
- 无新 devDep / runtime dep（Node 22 内置 fetch + AbortSignal.timeout）
- `instrumentation.ts` 必须 NEXT_RUNTIME 判定（避免 edge runtime 跑 Node-only 代码）
- `setInterval` 必须 `.unref?.()`，不让调度器阻止 Next.js 进程退出
- YAGNI：不做 cron 解析、不做 per-game 调度、不做报警历史、不做邮件、不做日历视图
