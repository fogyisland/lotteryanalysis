# 子项目 3/4：admin 实时日志流 + 日志页面 — 设计

## 目标

让 admin 在 /admin 上对任意 job 点击「日志」按钮，跳转到 `/admin/logs/{jobUuid}` 页面看到：
- 首屏：job 元数据（jobUuid、彩种、状态、耗时、batch_id、log 路径）+ 该 log 文件**截至请求时的全部内容**（SSR 直接出，无 loading 闪烁）
- 之后：若 job 仍 running/pending，SSE 持续追加新行；状态变为 terminal 后**服务端立即关闭** SSE
- 终端状态（done/failed/cancelled/rolled_back）的 job：只渲染全量日志，SSE 在首个 tick 后立即关闭

## 范围（不做什么）

- ❌ 日志检索 / grep / 过滤
- ❌ 日志按行着色（INFO/WARN/ERROR 区分）
- ❌ 日志轮转 / 保留策略 / 压缩
- ❌ 日志下载（可后续加 `<a href="/admin/logs/{jobUuid}/download">`，不在本子项目）
- ❌ 多 tab 同 job 去重
- ❌ SSE 连接限流（admin 单用户，先不上）
- ❌ `existingJobUuid` 在 `CollectRowButton` 显示（3/4 不动 2/4 组件）
- ❌ Watchdog（4/4 子项目）

## 架构

```
┌─────────────────────────────────────────────────────────────────┐
│ browser (admin)                                                  │
│                                                                   │
│  /admin  (RecentJobs table)                                       │
│   └─ <a href="/admin/logs/{jobUuid}">日志</a>   ← 替代 2/4 占位   │
│                                                                   │
│  /admin/logs/{jobUuid}                                            │
│   ├─ Server Component (page.tsx)                                   │
│   │    ├─ getSession check (defense in depth, proxy.ts 仍兜底)    │
│   │    ├─ getJob(jobUuid); 404 if null                            │
│   │    ├─ fs.readFile(logPath) → 初始 content + initialOffset     │
│   │    └─ render <LogStream initialContent initialOffset ...>     │
│   │                                                                │
│   └─ Client Component (LogStream.tsx)                             │
│        ├─ EventSource('/admin/logs/{jobUuid}/stream?from=N')      │
│        ├─ 收 'data' event → append 到 <pre>                      │
│        ├─ 收 'end' event → close EventSource                      │
│        └─ 若用户向上滚 → 关 auto-scroll                          │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│ Next.js Route Handler (stream/route.ts)                          │
│   ├─ session check                                                │
│   ├─ getJob(jobUuid); 404 if null                                │
│   ├─ 路径校验：assertLogPathSafe — resolved 必须在 data/raw/ 下       │
│   ├─ const from = parseInt(url.searchParams.get('from') ?? '0') │
│   ├─ readLogFrom(logPath, from) → send 'data' event             │
│   ├─ 若 status terminal：                                         │
│   │    send 'event: end\ndata: {status}\n\n' → close              │
│   └─ 否则：                                                       │
│        tailLog({ path, fromOffset: from + contentBytes,           │
│                  shouldStop: status terminal,                     │
│                  onChunk: controller.enqueue,                     │
│                  onHeartbeat: 15s 一条 })                         │
│        controller.close()                                         │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│ src/lib/jobs/log-stream.ts (pure Node)                           │
│   ├─ readLogFrom(path, from):                                     │
│   │    stat(path) → 若不存在: { fileExists: false, content: '' }   │
│   │    open + read from `from` to currentSize → utf8               │
│   │    return { content, newOffset, fileExists: true }             │
│   │                                                              │
│   └─ tailLog({ path, fromOffset, pollIntervalMs=250,              │
│                 onChunk, onHeartbeat, shouldStop }):              │
│        let offset = fromOffset                                    │
│        let lastHeartbeat = now                                     │
│        while (!shouldStop()):                                     │
│           tick(250ms):                                            │
│              stat(path) → newSize                                  │
│              if newSize > offset:                                  │
│                 read bytes [offset, newSize) → onChunk(text)        │
│                 offset = newSize                                   │
│              if now - lastHeartbeat > 15s:                         │
│                 onHeartbeat() → send `:heartbeat\n\n`              │
│                                                                  │
│     路径校验：resolve(path) 必须 startsWith resolve(data/raw) + sep│
└─────────────────────────────────────────────────────────────────┘
```

## 接口

### Server actions / 路由

| 文件 | 路径 | 方法 | 作用 |
|------|------|------|------|
| `app/admin/logs/[jobUuid]/page.tsx` | `/admin/logs/{jobUuid}` | GET | SSR 渲染页面（首屏） |
| `app/admin/logs/[jobUuid]/stream/route.ts` | `/admin/logs/{jobUuid}/stream` | GET | SSE 持续推送新行 |

URL query：
- `stream?from=N` — 从字节偏移 N 开始读（page.tsx 计算出 fileSize 后传给 client，client 拼到 URL）

### 库函数

```typescript
// src/lib/jobs/log-stream.ts

/** 读取 path 文件从字节 from 到当前 EOF 的内容。 */
export async function readLogFrom(
  path: string,
  from: number,
): Promise<{
  content: string;
  newOffset: number;
  fileExists: boolean;
}>;

/** 把 path 限定在 data/raw/ 下；越界抛 Error。供 readLogFrom / tailLog 内部调用。
 *  比较方式：`path.resolve(process.cwd(), 'data/raw')` 作为根目录，加上 `path.sep` 作为
 *  边界。`data/rawX/foo.log` 这种前缀相似但不是 data/raw/ 子路径的情况会被拒绝。 */
export function assertLogPathSafe(path: string): void;

/** 轮询 + 增量读取。shouldStop 返回 true 时退出（next tick 后）。 */
export interface TailOptions {
  path: string;
  fromOffset: number;
  pollIntervalMs?: number;   // 默认 250
  onChunk: (text: string) => void;
  onHeartbeat?: () => void;
  shouldStop: () => boolean;
}
export async function tailLog(opts: TailOptions): Promise<void>;
```

### Jobs 表读取

复用 2/4 已实现的 `src/lib/jobs/db.ts`：

```typescript
export function getJob(db: Db, jobUuid: string): Job | null;
```

`Job.logPath` 字段在 2/4 schema 已存在（`log_path TEXT NOT NULL`），2/4 runner.ts 写入形如 `data/raw/{game}/.log/{batchId}.log` 的相对路径。

## 数据流（典型场景）

### 场景 A：admin 点击 running job 的「日志」

1. 浏览器 GET `/admin/logs/{jobUuid}`
2. `page.tsx`（server）：
   - `getSession()` → session
   - `openDb(DEFAULT_DB_PATH)` → db
   - `getJob(db, jobUuid)` → job（status='running'）
   - `fs.readFile(job.logPath)` → `{ content: '<已写日志>', bytes: 1024 }`
   - render `<LogStream initialContent={content} initialOffset={1024} job={job} />`
3. Client mount → 打开 `EventSource('/admin/logs/{jobUuid}/stream?from=1024')`
4. Route handler：
   - session check
   - getJob（仍 running）
   - assertLogPathSafe（路径在 data/raw/ 下）
   - `readLogFrom(logPath, 1024)` → 空内容（无新行）
   - 进入 `tailLog` 循环
   - 每 250ms：stat 文件 → 若有新字节 read + enqueue；查 getJob.status；若 terminal 则 shouldStop=true
5. client 收 `data` event → append 到 `<pre>` → auto-scroll to bottom
6. collect.ts 写最后一行 → exit → finishJob → jobs.status='done'
7. 下个 tick route handler 查到 'done' → shouldStop=true → 发 `event: end\ndata: done\n\n` → close controller
8. client 收 `end` → close EventSource → 状态栏显示「已完成」

### 场景 B：admin 点击 done job 的「日志」（job 是 3 小时前跑完的）

1-3. 同上
4. Route handler：
   - getJob.status='done'（terminal）
   - `from = parseInt(searchParams.get('from') ?? '0')` — page.tsx SSR 后客户端传的 fileSize
   - `readLogFrom(logPath, from)` → 0 字节空内容（page 已经渲染过完整文件）
   - 发 `event: data\ndata: \n\n`（空）
   - 发 `event: end\ndata: done\n\n`
   - controller.close()
5. client 收 `data`（空） + `end` → close EventSource

### 场景 C：admin 打开页面时 collect.ts 尚未写出第一行

1. `page.tsx` 读到 fileExists=false → initialContent='', initialOffset=0
2. render `<pre>` 显示「等待日志生成…」
3. SSE handler 同场景 A 步骤 4，readLogFrom 返回 `{ content: '', newOffset: 0, fileExists: false }`
4. tailLog 每 250ms 调 readLogFrom；文件出现后开始返回内容

### 场景 D：admin 关闭浏览器

1. EventSource 在浏览器断连
2. controller.enqueue 抛错（TypeError: controller is closed）
3. tailLog 的 try/catch 捕获 → shouldStop=true → 退出循环 → handler return

## 错误处理

| 失败 | 行为 |
|------|------|
| `getSession` 返回 null | Route handler 返回 403；page.tsx 重定向 `/admin/login` |
| `getJob(jobUuid)` 返回 null | Route handler 返回 404；page.tsx render `notFound()` |
| `job.logPath` 越出 `data/raw/` | `assertLogPathSafe` 抛错；route handler catch → 403 |
| log 文件不存在 | `readLogFrom` 返回 `fileExists: false`；page render「等待日志生成…」；tailLog 继续轮询 |
| log 文件被删（mid-tail） | `stat` 抛 ENOENT；tailLog catch → onError 回调 → route handler 发 `event: error\ndata: log_disappeared\n\n` → close |
| collect.ts 异常退出导致 jobs.status 未及时更新 | watcher 看到 status 仍是 running → 持续 tail，文件不再增长但 SSE 不关（admin 看到「最后一行」等在底）；下一步可由 4/4 watchdog 兜底 |
| client 断连 | controller.enqueue 抛错 → tailLog 退出 |
| SSE 连接被 nginx 缓冲 | response header `X-Accel-Buffering: no` 关闭缓冲（deploy.md 已注明） |
| SSE 连接 idle 超时 | 15s `:heartbeat\n\n` 注释保活 |
| 同 jobUuid 多次打开（多 tab） | 每个 tab 独立 EventSource、独立 SSE 连接；不存在共享/状态问题 |
| 浏览器不支持 EventSource | 极少（IE）；未做 fallback；log 页面退化到只显示 SSR 初始内容 |

## 测试覆盖

### 单元测试

`test/jobs/005-log-stream.test.ts`（vitest）：

1. `readLogFrom` 读整个文件（from=0）→ 返回全部内容
2. `readLogFrom` 从中间读（from=N）→ 返回 [N, EOF)
3. `readLogFrom` 文件不存在 → `{ fileExists: false, content: '', newOffset: from }`
4. `readLogFrom` from 越界（> fileSize）→ 返回 `{ fileExists: true, content: '', newOffset: fileSize }`
5. `assertLogPathSafe` 接受 `data/raw/foo/.log/x.log`
6. `assertLogPathSafe` 拒绝 `../etc/passwd`
7. `assertLogPathSafe` 拒绝 `/etc/passwd`（绝对路径越界）
8. `tailLog` 起始读 + 后续 append 触发 onChunk 调用，且按写入顺序
9. `tailLog` 在 `shouldStop=true` 时退出（不 hang）
10. `tailLog` 文件不存在时轮询直到出现，再 onChunk
11. `tailLog` pollIntervalMs=50 + onHeartbeat 自定义触发时机

### 组件测试

`test/admin/logs-page.test.ts`（renderToString 风格，参照 2/4）：

12. `<LogStream>` SSR 渲染含 initialContent 在 `<pre>` 里
13. `<LogStream>` initialOffset 透传
14. `<LogStream>` 含 `<a href="/admin">返回 Dashboard</a>` 链接
15. `RecentJobs` 行末尾「日志」改为 `<a href="/admin/logs/{jobUuid}">日志</a>`（替代 2/4 的 disabled 占位）
16. 「日志」按钮在 running/done/failed/cancelled/rolled_back 状态都可见（仅 2/4 的 cancelled/rolled_back 没渲染按钮，新 spec 一律显示）

### 不在自动化内

- 浏览器内真 EventSource 流（manual e2e：触发一个慢 job → 看 SSE 流）
- nginx 缓冲下流式行为（manual，DEPLOY.md 已要求 `X-Accel-Buffering: no`）

## 文件清单

### Create

- `src/lib/jobs/log-stream.ts`
- `app/admin/logs/[jobUuid]/page.tsx`
- `app/admin/logs/[jobUuid]/LogStream.tsx`
- `app/admin/logs/[jobUuid]/stream/route.ts`
- `test/jobs/005-log-stream.test.ts`
- `test/admin/logs-page.test.ts`

### Modify

- `app/admin/RecentJobs.tsx`（替换 disabled 占位为 `<a>`）
- `app/globals.css`（`.log-stream` 样式 + `<pre>` 样式）

### 不动

- `proxy.ts`（`/admin/:path*` 已覆盖新路由）
- `src/lib/jobs/db.ts`（getJob 已存在）
- `src/lib/jobs/runner.ts`（logPath 生成不变）
- `src/scripts/collect.ts`（stdout tee 不变）

## 全局约束

- Next.js 16.3.0 + Turbopack：repo 内相对 import 不带 `.js` 后缀
- React 19：client component 必须 `'use client'`；server component 无 directive
- Route Handler (`route.ts`) 是动态路由（不需 `dynamic = 'force-dynamic'`，默认即动态）
- vitest 单测；`tsconfig` 仅含 `test/**/*.ts`，新测试用 `createElement` 而非 JSX
- iron-session 已 wire；新 Route Handler 用 `getSession()` 守门
- 无新 devDep / runtime dep
- YAGNI：不做下载、不做搜索、不做多 tab 共享、不做行着色