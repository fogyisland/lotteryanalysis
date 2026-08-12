# 子项目 2/4 — 采集控制 设计

日期：2026-08-12

> `/admin` 后台 4 个子项目的第二个：让管理员通过 /admin 页面按钮触发 / 取消 / 回滚
> `collect.ts` 运行，不再需要 ssh 到服务器跑命令。基础架构（auth + 单服务器部署）
> 已由子项目 1.5（auth + 部署骨架）就绪。

## 目标

让 /admin 后台从「只读 Dashboard」升级为「可触发的控制台」：

1. **触发单彩种采集**（1.1）— 每个彩种一行有「采集」按钮
2. **触发全量重跑**（1.2）— 顶部一个按钮对所有彩种串行触发
3. **失败的批次回滚**（1.3）— failed job 的「回滚」按钮删 draws + 删 raw 存档
4. **取消正在跑的 job**（1.4）— running job 的「取消」按钮发 SIGTERM

## 范围（做什么）

### 数据模型扩展

新增 `jobs` 表 + `draws` 表加一列：

```sql
-- migration 002_add_jobs.sql（实际写入 src/lib/db/schema.ts）
CREATE TABLE IF NOT EXISTS jobs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  job_uuid          TEXT UNIQUE NOT NULL,        -- 给 UI 看的 ID（#42）
  game_code         TEXT NOT NULL,                -- 单 game 全量时为空
  scope             TEXT NOT NULL,                -- 'single' | 'all'
  batch_id          TEXT NOT NULL,                -- 给 collect.ts 用的 batch_id
  status            TEXT NOT NULL,                -- pending|running|done|failed|cancelled|rolled_back
  trigger_user_id   INTEGER REFERENCES users(id),
  started_at        TEXT NOT NULL,
  finished_at       TEXT,
  pid               INTEGER,
  log_path          TEXT NOT NULL,
  exit_code         INTEGER,
  error             TEXT,
  options           TEXT NOT NULL DEFAULT '{}'    -- JSON: {replay: bool, ...}
);

CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_started ON jobs(started_at DESC);

ALTER TABLE draws ADD COLUMN batch_id TEXT;       -- legacy 数据 NULL
CREATE INDEX IF NOT EXISTS idx_draws_batch ON draws(game_code, batch_id);
```

> **Why ALTER not new table**：`batch_id` 是 draws 的固有属性（哪一批次写入的），
> 单表加列查询最直接。legacy 数据 batch_id=NULL，回滚只删非 NULL 行。

### collect.ts 扩展

新增 3 个 CLI flags（都可选，向后兼容）：

- `--batch-id=xxx`：写入 `draws.batch_id`，也是 log 文件夹名（默认生成 uuid）
- `--log-file=xxx`：collect.ts 把 stdout 也 tee 到这个文件（默认 `data/raw/{game}/.log/{batchId}.log`）
- `--job-id=N`：collect.ts 退出时用此 ID 更新 `jobs.status`（默认从 `JOB_DB_PATH` env 推算）

**stdout tee**：

```typescript
const logStream = createWriteStream(args.logFile, { flags: 'a' });
process.stdout.write = ((orig) => (chunk: string | Buffer) => {
  logStream.write(chunk);
  return orig.call(process.stdout, chunk);
})(process.stdout.write.bind(process.stdout)) as typeof process.stdout.write;
```

**SIGTERM handler**：

```typescript
let cancelled = false;
process.on('SIGTERM', () => {
  cancelled = true;
  console.log('\n[!] 收到 SIGTERM，正在清理...');
});
// 主循环里：if (cancelled) break;
// 退出前：updateJob('cancelled')
```

**退出时更新 jobs**：

- exit 0 → `jobs.status='done'`, `finished_at=now`, `exit_code=0`
- exit 非 0 → `jobs.status='failed'`, `error=stderr 最后一行`
- SIGTERM 触发 → `jobs.status='cancelled'`

### Server actions（app/admin/(authed)/actions.ts）

| Action | 签名 | 行为 |
|---|---|---|
| `triggerCollect` | `(gameCode: string, opts?: {replay?: boolean}) => Promise<{jobUuid: string}>` | 校验 session + 查 jobs 无 running → spawn → 返回 |
| `triggerCollectAll` | `(opts?: {replay?: boolean}) => Promise<{jobUuids: string[]}>` | 对 SOURCES 每 game 串行 trigger，全量时不发 SIGTERM 全部 cancel |
| `cancelJob` | `(jobUuid: string) => Promise<void>` | 查 PID → `process.kill(pid, 'SIGTERM')` |
| `rollbackJob` | `(jobUuid: string) => Promise<{deletedDraws: number}>` | 事务：删 draws WHERE batch_id + 删 raw 文件夹 + jobs.status='rolled_back' |

所有 action 入口先调 `requireSession()`（已有 `src/lib/auth/admin-guard.ts`）。

### 并发策略

**同 game 已有 `running` job → reject**：

```typescript
const existing = db.prepare(
  "SELECT job_uuid FROM jobs WHERE game_code=? AND status='running'"
).get(gameCode);
if (existing) throw new Error(`job #${existing.job_uuid} 正在跑`);
```

不同 game 可并行。全量重跑（triggerCollectAll）天然串行。

### UI 布局

**Dashboard 顶部**：
```
┌─────────────────────────────────────────┐
│ [全量重跑所有彩种]    （按钮 + 二次确认） │
└─────────────────────────────────────────┘
```

**AdminTable 每行末尾加「采集」按钮**：
```
彩种  来源  期数  首次  最近采集  状态  操作
双色球 zhcw 2,847 ... 08-11  24h内 [✚ 采集]
```

按钮 disabled 条件：当前 game 有 running job（hover 显示 jobUuid）。

**Dashboard 底部 Recent jobs 表**：
```
Recent jobs (最近 20 条)
#42 ssq   ✓ done        12.3s  2,847 期  batch=a3f1...  [日志*]
#41 fc3d  ✗ failed       3.1s  —        batch=b9c2...  [回滚] [日志*]
#40 ssq   ⋯ running      ...            batch=d4e5...  [取消]  [日志*]
#39 dlt   ⊘ cancelled    5.0s            [日志*]
#38 ssq   ↶ rolled_back         -42 期   [日志*]

* 「日志」链接到 /admin/logs/{jobUuid}（3/4 才实现，2/4 显示禁用占位）
```

每 5 秒刷新一次（`router.refresh()`）。

### 数据布局

```
$DATA_DIR/
  lottery.db
  raw/
    {gameCode}/{batchId}/file.json    # 1.1 写入
    {gameCode}/.log/{batchId}.log     # collect.ts stdout tee
```

`raw/{game}/{batchId}/` 是 collect.ts 已有的存档目录结构（不变）。
新增 `.log/{batchId}.log` 是 collect.ts 的 stdout 镜像文件。

## 范围（不做什么）

- ❌ 实时日志流 / SSE（3/4 子项目）
- ❌ 日志检索 / 过滤（3/4）
- ❌ 调度 / cron（4/4）
- ❌ 通知 / 报警 / email / webhook
- ❌ Dry-run 模式（1.5）
- ❌ 手动指定日期范围（1.6）
- ❌ 并发队列（同 game 重叠就拒，不排队）
- ❌ Schema drift 检测 / 源失败率聚合
- ❌ 调度可视化 / 启用-禁用开关
- ❌ 回滚前的二次确认弹窗（按钮 + toast 即可，后续可加）
- ❌ 公网注册 / 多 admin（不在本项目 scope）

## 架构

```
浏览器 (admin)
  │
  ├─ Server Action: triggerCollect('ssq', {replay: false})
  │     │
  │     ├─ requireSession()              ← admin-guard.ts
  │     ├─ jobs 表查 running              ← 同 game running → 400
  │     ├─ job_uuid = uuid()
  │     ├─ batch_id = uuid()
  │     ├─ log_path = data/raw/{game}/.log/{batch_id}.log
  │     ├─ jobs INSERT (status=pending)
  │     ├─ spawn('tsx', ['collect.ts', '--game=X', '--batch-id=Y',
  │     │                  '--log-file=Z', '--job-id=N'], {detached: true})
  │     ├─ jobs UPDATE status=running, pid=child.pid
  │     └─ return { jobUuid }
  │
  ├─ Server Action: cancelJob('#40')
  │     ├─ requireSession()
  │     ├─ jobs SELECT pid WHERE job_uuid=? AND status='running'
  │     ├─ process.kill(pid, 'SIGTERM')
  │     └─ collect.ts 收到 SIGTERM → break 主循环 → exit handler
  │           └─ jobs UPDATE status=cancelled, finished_at=now
  │
  └─ Server Action: rollbackJob('#41')
        ├─ requireSession()
        ├─ jobs SELECT game_code, batch_id WHERE job_uuid=?
        ├─ db.transaction:
        │     DELETE FROM draws WHERE game_code=? AND batch_id=?
        │     jobs UPDATE status=rolled_back, finished_at=now
        ├─ rm -rf data/raw/{game}/{batch_id}/
        └─ return { deletedDraws }

collect.ts 退出流程：
  - exit 0 → jobs.status='done', exit_code=0
  - exit 非 0 → jobs.status='failed', error=stderr[-2000 chars]
  - SIGTERM → jobs.status='cancelled' (见上)
```

## 接口

### Server actions 合约

```typescript
// app/admin/(authed)/actions.ts
'use server';

export async function triggerCollect(
  gameCode: string,
  opts?: { replay?: boolean },
): Promise<{ jobUuid: string }>;

export async function triggerCollectAll(
  opts?: { replay?: boolean },
): Promise<{ jobUuids: string[] }>;

export async function cancelJob(jobUuid: string): Promise<void>;

export async function rollbackJob(
  jobUuid: string,
): Promise<{ deletedDraws: number }>;
```

错误码：
- `'no_session'` — 未登录（action 入口 throw）
- `'job_running'` — 同 game 已有 running job
- `'unknown_game'` — gameCode 不在 SOURCES
- `'not_running'` — cancelJob 但 job 不在 running
- `'no_batch'` — rollbackJob 但 jobs.batch_id 为空
- `'spawn_failed'` — child_process.spawn 抛错

### Jobs 表查询接口

```typescript
// src/lib/jobs/db.ts
export interface Job {
  id: number;
  jobUuid: string;
  gameCode: string | null;
  scope: 'single' | 'all';
  batchId: string;
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled' | 'rolled_back';
  triggerUserId: number | null;
  startedAt: string;
  finishedAt: string | null;
  pid: number | null;
  logPath: string;
  exitCode: number | null;
  error: string | null;
  options: { replay?: boolean };
}

export function insertJob(db: Db, job: Omit<Job, 'id' | 'startedAt'>): Job;
export function updateJobStatus(
  db: Db, jobUuid: string,
  fields: Partial<Pick<Job, 'status'|'finishedAt'|'exitCode'|'error'|'pid'>>,
): void;
export function getJob(db: Db, jobUuid: string): Job | null;
export function findRunningJobForGame(db: Db, gameCode: string): Job | null;
export function listRecentJobs(db: Db, limit?: number): Job[];
export function getJobDrawCount(db: Db, batchId: string, gameCode: string): number;
```

### Runner 接口

```typescript
// src/lib/jobs/runner.ts
export interface SpawnOptions {
  gameCode: string | null;     // null = all
  replay?: boolean;
}

export interface SpawnResult {
  jobUuid: string;
  batchId: string;
  pid: number | null;
  logPath: string;
}

export function spawnCollect(opts: SpawnOptions): SpawnResult;
export function cancelByPid(pid: number): void;
```

## 数据流（典型场景）

### 触发单彩种采集

```
1. admin 在 /admin 点 ssq 行 [采集]
2. Client Component 调 triggerCollect('ssq')
3. action: requireSession() → 通过
4. action: findRunningJobForGame('ssq') → null（无 running）
5. action: jobUuid=uuid(), batchId=uuid()
6. action: logPath='data/raw/ssq/.log/{batchId}.log'
7. action: insertJob(status=pending)
8. action: spawn tsx collect.ts --game=ssq --batch-id=Y --log-file=Z --job-id=N (detached, stdio piped)
9. action: updateJobStatus(status=running, pid=child.pid)
10. action: return { jobUuid }
11. Client: toast "Job #42 已启动"，按钮短暂 disable 1 秒（防双击）
12. collect.ts: 加载 SOURCES, 抓取, 写 draws.batch_id=Y
13. collect.ts: exit 0 → updateJobStatus(status=done, exit_code=0)
14. /admin 5 秒后 refresh → Recent jobs 显示 ✓ done 12.3s 2,847 期
```

### 取消运行中 job

```
1. admin 在 Recent jobs 点 #40 [取消]
2. Client: confirm dialog "确认取消 job #40？"
3. Client: 调 cancelJob('#40')
4. action: getJob('#40') → status='running', pid=12345
5. action: cancelByPid(12345) → process.kill(pid, 'SIGTERM')
6. collect.ts: SIGTERM handler 触发 → cancelled=true
7. collect.ts: 主循环 break → exit handler → updateJobStatus(status=cancelled)
8. /admin refresh → Recent jobs 显示 ⊘ cancelled 5.0s
```

### 失败 job 回滚

```
1. collect.ts: 网络错误 → exit 1 → updateJobStatus(status=failed, error='...')
2. /admin refresh → Recent jobs 显示 ✗ failed 3.1s [回滚]
3. admin 点 [回滚]
4. Client: confirm "回滚 job #41 将删除 N 期数据，确定？"
5. Client: 调 rollbackJob('#41')
6. action: getJob → gameCode='fc3d', batchId='b9c2...'
7. action: db.transaction:
     DELETE FROM draws WHERE game_code='fc3d' AND batch_id='b9c2...'
     → 返回删除行数（预期 = job 写入的期数）
     jobs UPDATE status=rolled_back
8. action: rm -rf data/raw/fc3d/b9c2.../
9. action: return { deletedDraws: N }
10. Client: toast "已回滚 N 期数据"
11. /admin refresh → Recent jobs 显示 ↶ rolled_back -42 期
12. AdminTable 的 fc3d 行 count 从 X 变 X-42
```

## 错误处理

| 场景 | 行为 |
|---|---|
| 未登录访问 action | throw 'no_session'（proxy.ts 已拦截 UI，action 二次校验） |
| 同 game 已有 running | throw 'job_running'，UI toast 显示 jobUuid |
| 触发不存在的 gameCode | throw 'unknown_game' |
| spawn 失败（tsx 不在 PATH） | jobs.status=failed, error='spawn ENOENT' |
| collect.ts 主循环 throw | exit 1 → jobs.status=failed |
| collect.ts 收到 SIGTERM | 优雅退出 → jobs.status=cancelled |
| cancelJob 但 job 已结束 | throw 'not_running' 或 noop（设计决定：throw 避免误操作） |
| rollbackJob 时 raw 目录已不存在 | noop，DB 删完即视为成功 |
| rollbackJob 时 batch_id 为空（legacy job） | throw 'no_batch' |
| 全量重跑时部分 game 失败 | 每个独立 job，整体仍完成，UI 显示混合状态 |
| pid 已不存在（外部 kill） | SIGTERM 失败 → throw 'cancel_failed'，jobs.status 仍为 running |

## 测试

### 必测

**`test/jobs/db.test.ts`** —— 6 case：
- insertJob + getJob 往返
- findRunningJobForGame 命中 / 不命中
- updateJobStatus 部分字段更新
- listRecentJobs 按 started_at DESC limit
- getJobDrawCount 计数
- insertJob 时 UNIQUE 约束（jobUuid 重复）→ throw

**`test/jobs/runner.test.ts`** —— 4 case（用 in-memory DB + mock child_process）：
- spawnCollect('ssq') 返回 jobUuid + batchId + pid
- spawnCollect 创建 log 文件目录
- spawnCollect 写 jobs.status=running + pid
- cancelByPid 调 process.kill with SIGTERM（mock 验证）

**`test/jobs/rollback.test.ts`** —— 3 case（用真 collect.ts + in-memory DB）：
- 触发 → 等 done → rollback → draws 数为 0，jobs.status=rolled_back，raw 目录删
- 触发 → 等 failed → rollback → 同样删
- rollback 不存在的 batch_id → noop

**`test/jobs/concurrent.test.ts`** —— 2 case：
- 同 game 第二次 trigger → throw 'job_running'
- 不同 game 并行 trigger → 都成功

**`test/collect-flags.test.ts`** —— 3 case（collect.ts CLI flags）：
- --batch-id 不传 → 生成默认 uuid，写入 batch_id 列
- --log-file 写入文件（stdout 镜像）
- SIGTERM 触发后 jobs.status=cancelled

**`test/admin/collect-actions.test.ts`** —— 4 case（server actions 单元）：
- triggerCollect 无 session → throw 'no_session'
- triggerCollect 未注册 game → throw 'unknown_game'
- cancelJob 已结束 → throw 'not_running'
- rollbackJob 无 batch_id → throw 'no_batch'

### 不测

- child_process 实际 fork（mock）
- collect.ts 真网络抓取（已有 replay 测试覆盖）
- UI 渲染（dev server 手测）

## 文件清单

### 新建

- `src/lib/jobs/db.ts` — jobs 表 CRUD + Job 类型
- `src/lib/jobs/runner.ts` — spawnCollect + cancelByPid
- `src/lib/jobs/rollback.ts` — rollbackJob 函数（事务 + rm）
- `src/lib/jobs/status.ts` — status → badge label/className
- `app/admin/(authed)/actions.ts` — 4 个 server actions
- `app/admin/CollectControls.tsx`（client）— 顶部「全量重跑」按钮
- `app/admin/CollectRowButton.tsx`（client）— 每行「采集」按钮
- `app/admin/RecentJobs.tsx`（client）— jobs 列表 + 取消/回滚
- `test/jobs/db.test.ts`
- `test/jobs/runner.test.ts`
- `test/jobs/rollback.test.ts`
- `test/jobs/concurrent.test.ts`
- `test/collect-flags.test.ts`
- `test/admin/collect-actions.test.ts`

### 修改

- `src/lib/db/schema.ts`：加 `jobs` 表 + `draws.batch_id` 列
- `src/lib/db/upsert.ts`：`upsertDraws` 接受 batch_id 参数，写入每行
- `src/scripts/collect.ts`：加 CLI flags、stdout tee、SIGTERM handler、退出时更新 jobs
- `app/admin/AdminTable.tsx`：加「采集」按钮列
- `app/admin/(authed)/page.tsx`：加 CollectControls + RecentJobs
- `app/globals.css`：加 `.btn-collect`、`.job-status-*`、`.recent-jobs` 样式

## 实施分解（6 task）

1. **schema 扩展**：jobs 表 + draws.batch_id + upsertDraws 接受 batch_id + 单测
2. **collect.ts CLI flags + SIGTERM + jobs 状态更新** + 单测
3. **jobs/db.ts + jobs/status.ts + 单测**
4. **jobs/runner.ts + jobs/rollback.ts + 单测（含 mock child_process）**
5. **server actions + 并发校验 + admin-guard 集成 + 单测**
6. **UI（CollectControls + CollectRowButton + RecentJobs）+ AdminTable 接入 + 集成 smoke**

每 task 独立 commit、独立可测。

## Self-Review（写 spec 时）

- ✅ 覆盖「目标」「范围」「架构」「接口」「数据模型」「数据流」「错误处理」「测试」「文件清单」「实施分解」
- ✅ 无 TBD / TODO / "fill in details"
- ✅ 子项目 2/4 边界清晰：本 plan 只做触发+取消+回滚，3/4 实时日志 / 4/4 调度 + 报警 不越权
- ✅ 复用既有 admin-guard.ts + (authed) route group
- ✅ 安全考虑齐全（admin-guard 二次校验、并发限制、SIGTERM 优雅退出、回滚事务）
- ✅ 测试范围明确（jobs CRUD + runner mock + collect flags + rollback 集成 + actions 单元）
- ⚠️ collect.ts 写 `--job-id` 时如果无 in-memory DB 怎么办？解：用 env var `LOTTERY_DB_PATH` 默认 + 可选 override，collect.ts 自己 `openDb()`；不在 spec 里展开，task 里实现
- ⚠️ Recent jobs 5 秒轮询 vs Next.js revalidate？选 `router.refresh()` 客户端轮询（更简单、立即生效）
- ⚠️ 「全量重跑」按钮要不要二次确认？选 `confirm()` 弹窗（避免误触）

## 执行交接

完成后由 writing-plans 拆 task 出实现计划。