# 子项目 3/4 admin 实时日志流 + 日志页面 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 admin 在 /admin 任意 job 行点击「日志」按钮跳转到 `/admin/logs/{jobUuid}`，首屏 SSR 渲染该 log 文件全部历史内容，之后通过 SSE 持续追加新行直至 job 进入 terminal 状态。

**Architecture:** Server Component (`page.tsx`) SSR 读 log 文件 + 计算字节偏移量，Client Component (`LogStream.tsx`) 打开 `EventSource` 订阅 Route Handler (`stream/route.ts`)。服务端核心逻辑在 `src/lib/jobs/log-stream.ts`：纯 Node 模块，250ms 轮询 stat + read-from-offset + 检测 jobs 表 status terminal 退出。

**Tech Stack:** Next.js 16.3.0 + Turbopack、React 19、vitest、iron-session（已存在）、better-sqlite3、node:fs/promises、Web Streams API（`ReadableStream` + `TextEncoder`）。

## Global Constraints

- Next.js 16.3.0 + Turbopack：repo 内相对 import 不带 `.js` 后缀
- React 19：client component 必须 `'use client'`；server component 无 directive
- vitest；`tsconfig` 仅含 `test/**/*.ts`，新测试用 `createElement` 而非 JSX
- iron-session 已 wire；新 Route Handler 用 `getSession()` 守门
- 路径校验：`assertLogPathSafe(path)` 用 `path.resolve(process.cwd(), 'data/raw') + path.sep` 作为边界比较；越界抛 `Error`
- SSE 响应头：`Content-Type: text/event-stream`、`Cache-Control: no-cache, no-transform`、`X-Accel-Buffering: no`
- 250ms 轮询、15s `:heartbeat\n\n` 保活注释
- 无新 devDep / runtime dep
- 复用 2/4 既有 `getJob`（`src/lib/jobs/db.ts:74`）、`Job` 类型、`JobStatus` 联合

---

## Task 1: log-stream.ts 纯逻辑模块 + 单测

**Files:**
- Create: `src/lib/jobs/log-stream.ts`
- Create: `test/jobs/005-log-stream.test.ts`

**Interfaces:**
- Consumes: `node:fs/promises` 的 `open`、`stat`、`read`、`mkdir`；`node:path` 的 `resolve`、`sep`；`process.cwd()`
- Produces:
  - `assertLogPathSafe(path: string): void` — throws Error when path escapes `data/raw/`
  - `readLogFrom(path: string, from: number): Promise<{ content: string; newOffset: number; fileExists: boolean }>`
  - `tailLog(opts: { path: string; fromOffset: number; pollIntervalMs?: number; onChunk: (text: string) => void; onHeartbeat?: () => void; shouldStop: () => boolean }): Promise<void>`

### Part A — `readLogFrom` + `assertLogPathSafe`

- [ ] **Step 1: 写失败测试**

`test/jobs/005-log-stream.test.ts`：

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLogFrom, assertLogPathSafe, tailLog } from '../../src/lib/jobs/log-stream';

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'log-stream-'));
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('readLogFrom', () => {
  it('从 byte 0 读取整个文件', async () => {
    const path = join(tmp, 'a.log');
    writeFileSync(path, 'hello\nworld\n', 'utf8');
    const r = await readLogFrom(path, 0);
    expect(r).toEqual({ content: 'hello\nworld\n', newOffset: 12, fileExists: true });
  });

  it('从中间 offset 读取剩余内容', async () => {
    const path = join(tmp, 'a.log');
    writeFileSync(path, 'hello\nworld\n', 'utf8');
    const r = await readLogFrom(path, 6);
    expect(r).toEqual({ content: 'world\n', newOffset: 12, fileExists: true });
  });

  it('文件不存在 → fileExists:false、content 空、newOffset 等于 from', async () => {
    const path = join(tmp, 'nope.log');
    const r = await readLogFrom(path, 0);
    expect(r).toEqual({ content: '', newOffset: 0, fileExists: false });
  });

  it('from 越界（> fileSize）→ content 空、newOffset 等于 fileSize', async () => {
    const path = join(tmp, 'a.log');
    writeFileSync(path, 'short', 'utf8'); // 5 bytes
    const r = await readLogFrom(path, 999);
    expect(r).toEqual({ content: '', newOffset: 5, fileExists: true });
  });

  it('调用 assertLogPathSafe 拒绝越界路径', () => {
    expect(() => assertLogPathSafe('../etc/passwd')).toThrow();
    expect(() => assertLogPathSafe('/etc/passwd')).toThrow();
  });

  it('接受 data/raw/ 内的相对路径', () => {
    expect(() => assertLogPathSafe('data/raw/foo/.log/x.log')).not.toThrow();
  });

  it('拒绝前缀相似但不是 data/raw/ 子路径', () => {
    expect(() => assertLogPathSafe('data/rawX/foo.log')).toThrow();
  });
});
```

- [ ] **Step 2: 跑测试，验证失败**

Run: `npm test -- test/jobs/005-log-stream.test.ts`
Expected: 全部 fail（`Cannot find module '../../src/lib/jobs/log-stream'`）。

- [ ] **Step 3: 实现 `assertLogPathSafe` + `readLogFrom`**

`src/lib/jobs/log-stream.ts`：

```typescript
import { open, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

const RAW_ROOT = resolve(process.cwd(), 'data/raw') + sep;

export function assertLogPathSafe(path: string): void {
  const abs = resolve(process.cwd(), path);
  if (!(abs + sep).startsWith(RAW_ROOT) && abs !== RAW_ROOT.slice(0, -1)) {
    throw new Error(`log path escapes data/raw/: ${path}`);
  }
}

export async function readLogFrom(
  path: string,
  from: number,
): Promise<{ content: string; newOffset: number; fileExists: boolean }> {
  assertLogPathSafe(path);
  let info;
  try {
    info = await stat(path);
  } catch {
    return { content: '', newOffset: from, fileExists: false };
  }
  const size = info.size;
  if (from >= size) {
    return { content: '', newOffset: size, fileExists: true };
  }
  const fh = await open(path, 'r');
  try {
    const length = size - from;
    const buf = Buffer.alloc(length);
    await fh.read(buf, 0, length, from);
    return { content: buf.toString('utf8'), newOffset: size, fileExists: true };
  } finally {
    await fh.close();
  }
}
```

- [ ] **Step 4: 跑测试，验证通过**

Run: `npm test -- test/jobs/005-log-stream.test.ts`
Expected: 7 个 readLogFrom / assertLogPathSafe 用例全 pass。

### Part B — `tailLog`

- [ ] **Step 5: 追加 tailLog 的失败测试**

在 `test/jobs/005-log-stream.test.ts` 末尾追加：

```typescript
describe('tailLog', () => {
  it('起始读 + 后续 append 触发 onChunk 调用，按写入顺序', async () => {
    const path = join(tmp, 'tail.log');
    writeFileSync(path, 'line1\n', 'utf8'); // 6 bytes

    const chunks: string[] = [];
    let stop = false;

    const tail = tailLog({
      path,
      fromOffset: 0,
      pollIntervalMs: 30,
      onChunk: (t) => chunks.push(t),
      shouldStop: () => stop,
    });

    // 等 1-2 个 tick 让初始内容进 chunks
    await new Promise((r) => setTimeout(r, 80));
    appendFileSync(path, 'line2\n', 'utf8');
    await new Promise((r) => setTimeout(r, 80));
    appendFileSync(path, 'line3\n', 'utf8');
    await new Promise((r) => setTimeout(r, 80));
    stop = true;
    await tail;

    expect(chunks.join('')).toBe('line1\nline2\nline3\n');
    expect(chunks.length).toBeGreaterThanOrEqual(2);
  });

  it('shouldStop=true 时退出（不 hang）', async () => {
    const path = join(tmp, 'tail.log');
    writeFileSync(path, 'x', 'utf8');
    const start = Date.now();
    const tail = tailLog({
      path,
      fromOffset: 1,
      pollIntervalMs: 50,
      onChunk: () => {},
      shouldStop: () => Date.now() - start > 200,
    });
    await tail;
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('文件不存在时轮询直到出现，再 onChunk', async () => {
    const path = join(tmp, 'late.log');
    const chunks: string[] = [];
    const tail = tailLog({
      path,
      fromOffset: 0,
      pollIntervalMs: 30,
      onChunk: (t) => chunks.push(t),
      shouldStop: () => chunks.length >= 1 && chunks[chunks.length - 1] === 'late\n',
    });
    // 等 80ms 后写入
    setTimeout(() => writeFileSync(path, 'late\n', 'utf8'), 80);
    await tail;
    expect(chunks.join('')).toBe('late\n');
  });

  it('pollIntervalMs 自定义 + onHeartbeat 触发时机', async () => {
    const path = join(tmp, 'hb.log');
    writeFileSync(path, '', 'utf8');
    const heartbeats: number[] = [];
    const start = Date.now();
    const tail = tailLog({
      path,
      fromOffset: 0,
      pollIntervalMs: 20,
      onChunk: () => {},
      onHeartbeat: () => heartbeats.push(Date.now() - start),
      shouldStop: () => heartbeats.length >= 2,
    });
    await tail;
    // 15s 是默认值；测试时为了避免等待，每个 tick 都触发一次 onHeartbeat。
    // 实际间隔 < 100ms 表示 onHeartbeat 在每个 tick 都被调用（测试覆盖 hook）。
    expect(heartbeats.length).toBeGreaterThanOrEqual(2);
  });
});
```

- [ ] **Step 6: 跑测试，验证 tailLog 部分失败**

Run: `npm test -- test/jobs/005-log-stream.test.ts`
Expected: tailLog 4 个用例 fail（`tailLog is not a function`）。

- [ ] **Step 7: 实现 `tailLog`**

在 `src/lib/jobs/log-stream.ts` 末尾追加：

```typescript
export interface TailOptions {
  path: string;
  fromOffset: number;
  pollIntervalMs?: number;
  onChunk: (text: string) => void;
  onHeartbeat?: () => void;
  shouldStop: () => boolean;
}

export async function tailLog(opts: TailOptions): Promise<void> {
  assertLogPathSafe(opts.path);
  const pollIntervalMs = opts.pollIntervalMs ?? 250;
  const heartbeatIntervalMs = 15_000;
  let offset = opts.fromOffset;
  let lastHeartbeat = Date.now();

  while (!opts.shouldStop()) {
    try {
      const info = await stat(opts.path);
      if (info.size > offset) {
        const fh = await open(opts.path, 'r');
        try {
          const length = info.size - offset;
          const buf = Buffer.alloc(length);
          await fh.read(buf, 0, length, offset);
          offset = info.size;
          opts.onChunk(buf.toString('utf8'));
        } finally {
          await fh.close();
        }
      }
    } catch {
      // file 不存在或 stat 失败 — 不推 chunk，继续轮询
    }
    if (opts.onHeartbeat && Date.now() - lastHeartbeat >= heartbeatIntervalMs) {
      opts.onHeartbeat();
      lastHeartbeat = Date.now();
    }
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }
}
```

> 关于测试 4 的预期：单测里 pollIntervalMs=20ms，但 `heartbeatIntervalMs` 硬编码 15s —— 上面那个测试会因为 15s 太长而 hang。修改成把 heartbeatIntervalMs 也作为 TailOptions 的可选字段，默认 15000。

修正后的实现：

```typescript
export interface TailOptions {
  path: string;
  fromOffset: number;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  onChunk: (text: string) => void;
  onHeartbeat?: () => void;
  shouldStop: () => boolean;
}

export async function tailLog(opts: TailOptions): Promise<void> {
  assertLogPathSafe(opts.path);
  const pollIntervalMs = opts.pollIntervalMs ?? 250;
  const heartbeatIntervalMs = opts.heartbeatIntervalMs ?? 15_000;
  let offset = opts.fromOffset;
  let lastHeartbeat = Date.now();

  while (!opts.shouldStop()) {
    try {
      const info = await stat(opts.path);
      if (info.size > offset) {
        const fh = await open(opts.path, 'r');
        try {
          const length = info.size - offset;
          const buf = Buffer.alloc(length);
          await fh.read(buf, 0, length, offset);
          offset = info.size;
          opts.onChunk(buf.toString('utf8'));
        } finally {
          await fh.close();
        }
      }
    } catch {
      // file 不存在或 stat 失败 — 不推 chunk，继续轮询
    }
    if (opts.onHeartbeat && Date.now() - lastHeartbeat >= heartbeatIntervalMs) {
      opts.onHeartbeat();
      lastHeartbeat = Date.now();
    }
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }
}
```

修正测试用例 4 加 `heartbeatIntervalMs: 20`：

```typescript
it('pollIntervalMs 自定义 + onHeartbeat 触发时机', async () => {
  const path = join(tmp, 'hb.log');
  writeFileSync(path, '', 'utf8');
  const heartbeats: number[] = [];
  const start = Date.now();
  const tail = tailLog({
    path,
    fromOffset: 0,
    pollIntervalMs: 20,
    heartbeatIntervalMs: 20,
    onChunk: () => {},
    onHeartbeat: () => heartbeats.push(Date.now() - start),
    shouldStop: () => heartbeats.length >= 2,
  });
  await tail;
  expect(heartbeats.length).toBeGreaterThanOrEqual(2);
});
```

- [ ] **Step 8: 跑测试，验证全部通过**

Run: `npm test -- test/jobs/005-log-stream.test.ts`
Expected: 11/11 pass。

- [ ] **Step 9: 跑全套 + typecheck 验证无回归**

Run: `npm test && npm run typecheck`
Expected: 全部通过（baseline 203 passed / 3 skipped），typecheck 0 errors。

- [ ] **Step 10: Commit**

```bash
git add src/lib/jobs/log-stream.ts test/jobs/005-log-stream.test.ts
git commit -m "feat(logs): log-stream.ts — readLogFrom/tailLog/assertLogPathSafe + 单测

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

## Task 2: Route Handler (stream/route.ts) + Server Component (page.tsx)

**Files:**
- Create: `app/admin/logs/[jobUuid]/page.tsx`
- Create: `app/admin/logs/[jobUuid]/stream/route.ts`

**Interfaces:**
- Consumes: `getSession()`（`src/lib/auth/session.ts:41`）、`openDb(DEFAULT_DB_PATH)`（`src/lib/db/client.ts:25`）、`getJob(db, jobUuid)`（`src/lib/jobs/db.ts:74`）、`Job` 类型、Task 1 的 `readLogFrom` + `tailLog`
- Produces:
  - Route Handler `GET(request)` 返回 `Response` with `ReadableStream` body + 三个 SSE headers
  - Page Component 渲染 job metadata + `<LogStream>` 占位（具体 client 实现见 Task 3）；这里只传 props

### Part A — Route Handler

- [ ] **Step 1: 创建 `stream/route.ts`**

`app/admin/logs/[jobUuid]/stream/route.ts`：

```typescript
import { NextRequest } from 'next/server';
import { redirect } from 'next/navigation';
import { openDb, DEFAULT_DB_PATH } from '../../../../../src/lib/db/client';
import { getJob } from '../../../../../src/lib/jobs/db';
import { getSession } from '../../../../../src/lib/auth/session';
import { readLogFrom, tailLog } from '../../../../../src/lib/jobs/log-stream';

const TERMINAL = new Set(['done', 'failed', 'cancelled', 'rolled_back']);

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ jobUuid: string }> },
): Promise<Response> {
  const session = await getSession();
  if (!session) {
    return new Response('no_session', { status: 403 });
  }

  const { jobUuid } = await params;
  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  let job;
  try {
    job = getJob(db, jobUuid);
  } finally {
    db.close();
  }
  if (!job) {
    return new Response('not_found', { status: 404 });
  }

  const fromParam = request.nextUrl.searchParams.get('from');
  const from = fromParam ? Math.max(0, parseInt(fromParam, 10) || 0) : 0;

  const encoder = new TextEncoder();
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const safeEnqueue = (chunk: Uint8Array): void => {
        if (closed) return;
        try {
          controller.enqueue(chunk);
        } catch {
          closed = true;
        }
      };

      try {
        const initial = await readLogFrom(job.logPath, from);
        if (initial.content) {
          safeEnqueue(encoder.encode(`event: data\ndata: ${initial.content}\n\n`));
        }

        if (TERMINAL.has(job.status)) {
          safeEnqueue(encoder.encode(`event: end\ndata: ${job.status}\n\n`));
          controller.close();
          return;
        }

        let currentOffset = initial.newOffset;

        await tailLog({
          path: job.logPath,
          fromOffset: currentOffset,
          pollIntervalMs: 250,
          onChunk: (text) => safeEnqueue(encoder.encode(`event: data\ndata: ${text}\n\n`)),
          onHeartbeat: () => safeEnqueue(encoder.encode(`:heartbeat\n\n`)),
          shouldStop: () => closed,
        });

        // tailLog 退出后再查一次 status，发 end event
        const db2 = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
        let finalStatus = job.status;
        try {
          const j = getJob(db2, jobUuid);
          if (j) finalStatus = j.status;
        } finally {
          db2.close();
        }
        safeEnqueue(encoder.encode(`event: end\ndata: ${finalStatus}\n\n`));
        controller.close();
      } catch (err) {
        if (!closed) {
          try {
            controller.enqueue(
              encoder.encode(`event: error\ndata: ${(err as Error).message ?? 'unknown'}\n\n`),
            );
            controller.close();
          } catch { /* swallow */ }
        }
      }
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
```

> 注意：相对 import 路径 `../../../../../src/...`（5 段）从 `app/admin/logs/[jobUuid]/stream/route.ts` 到 repo 根下的 `src/`。手动核对：route.ts 位于 `app/admin/logs/[jobUuid]/stream/` 内，向 repo 根需回退 `app`/`admin`/`logs`/`[jobUuid]`/`stream` = 5 段。

- [ ] **Step 2: typecheck**

Run: `npm run typecheck`
Expected: 0 errors。

### Part B — Server Component Page

- [ ] **Step 3: 创建 `page.tsx`**

`app/admin/logs/[jobUuid]/page.tsx`：

```typescript
import { notFound, redirect } from 'next/navigation';
import { readFile, stat } from 'node:fs/promises';
import { openDb, DEFAULT_DB_PATH } from '../../../../src/lib/db/client';
import { getJob } from '../../../../src/lib/jobs/db';
import { getSession } from '../../../../src/lib/auth/session';
import { LogStream } from './LogStream';

export default async function LogPage({
  params,
}: {
  params: Promise<{ jobUuid: string }>;
}): Promise<React.ReactNode> {
  const session = await getSession();
  if (!session) {
    redirect('/admin/login');
  }

  const { jobUuid } = await params;
  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  let job;
  try {
    job = getJob(db, jobUuid);
  } finally {
    db.close();
  }
  if (!job) notFound();

  let initialContent = '';
  let initialOffset = 0;
  let fileExists = false;
  try {
    const info = await stat(job.logPath);
    initialOffset = info.size;
    if (initialOffset > 0) {
      initialContent = await readFile(job.logPath, 'utf8');
      fileExists = true;
    }
  } catch {
    fileExists = false;
  }

  return (
    <main className="admin-main">
      <header className="log-header">
        <a href="/admin" className="btn btn-collect">← 返回 Dashboard</a>
        <h1>Job 日志</h1>
        <dl className="log-meta">
          <dt>UUID</dt><dd><code>{job.jobUuid}</code></dd>
          <dt>彩种</dt><dd>{job.gameCode ?? '—'}</dd>
          <dt>状态</dt><dd>{job.status}</dd>
          <dt>batch</dt><dd><code>{job.batchId}</code></dd>
          <dt>log</dt><dd><code>{job.logPath}</code></dd>
        </dl>
      </header>
      <LogStream
        jobUuid={job.jobUuid}
        initialContent={initialContent}
        initialOffset={initialOffset}
        fileExists={fileExists}
      />
    </main>
  );
}
```

> 这里 `<LogStream>` 还没实现，所以 typecheck 会因为模块找不到而报错。下一步（Task 3）创建 LogStream.tsx 即可解决。

- [ ] **Step 4: 创建 `LogStream.tsx` 占位**（仅让 typecheck 过，下一 task 才真正实现）

`app/admin/logs/[jobUuid]/LogStream.tsx`：

```typescript
'use client';

export function LogStream(props: {
  jobUuid: string;
  initialContent: string;
  initialOffset: number;
  fileExists: boolean;
}): React.ReactNode {
  return <pre className="log-stream">{props.initialContent || '等待日志生成…'}</pre>;
}
```

- [ ] **Step 5: typecheck**

Run: `npm run typecheck`
Expected: 0 errors。

- [ ] **Step 6: Commit**

```bash
git add "app/admin/logs/[jobUuid]/page.tsx" "app/admin/logs/[jobUuid]/LogStream.tsx" "app/admin/logs/[jobUuid]/stream/route.ts"
git commit -m "feat(logs): /admin/logs/[jobUuid] — SSR page + SSE Route Handler + LogStream 占位

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

## Task 3: LogStream.tsx 完整客户端实现

**Files:**
- Modify: `app/admin/logs/[jobUuid]/LogStream.tsx`

**Interfaces:**
- Consumes: Task 2 的 `page.tsx` 传的 props（`jobUuid, initialContent, initialOffset, fileExists`）；React 19 `useEffect`/`useState`/`useRef`；`EventSource`（浏览器原生）
- Produces:
  - 完整 LogStream 组件：开 EventSource、收 `data`/`end`/`error` event、append chunks、auto-scroll、closed 状态展示

- [ ] **Step 1: 写失败测试**

`test/admin/logs-page.test.ts`：

```typescript
import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { LogStream } from '../../app/admin/logs/[jobUuid]/LogStream';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

describe('<LogStream />', () => {
  it('SSR 渲染 initialContent 在 <pre> 内', () => {
    const out = renderToString(
      createElement(LogStream, {
        jobUuid: 'j-1', initialContent: 'hello\n', initialOffset: 6, fileExists: true,
      }),
    );
    expect(out).toMatch(/<pre[^>]*class="log-stream"[^>]*>/);
    expect(out).toContain('hello');
  });

  it('initialContent 空时显示「等待日志生成…」', () => {
    const out = renderToString(
      createElement(LogStream, {
        jobUuid: 'j-1', initialContent: '', initialOffset: 0, fileExists: false,
      }),
    );
    expect(out).toContain('等待日志生成');
  });

  it('渲染状态占位行（"等待日志…" / "已停止"）', () => {
    const out = renderToString(
      createElement(LogStream, {
        jobUuid: 'j-1', initialContent: 'x', initialOffset: 1, fileExists: true,
      }),
    );
    expect(out).toMatch(/(等待日志|已停止|实时连接)/);
  });
});
```

- [ ] **Step 2: 跑测试，验证失败**

Run: `npm test -- test/admin/logs-page.test.ts`
Expected: 全部 fail（import 路径找不到）。

- [ ] **Step 3: 实现完整 LogStream**

`app/admin/logs/[jobUuid]/LogStream.tsx`：

```typescript
'use client';

import { useEffect, useRef, useState } from 'react';

export function LogStream(props: {
  jobUuid: string;
  initialContent: string;
  initialOffset: number;
  fileExists: boolean;
}): React.ReactNode {
  const [content, setContent] = useState(props.initialContent);
  const [status, setStatus] = useState<'connecting' | 'streaming' | 'closed' | 'error'>(
    props.fileExists && props.initialOffset > 0 ? 'connecting' : 'connecting',
  );
  const [endStatus, setEndStatus] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);
  const autoScrollRef = useRef(true);

  const onScroll = (): void => {
    const el = preRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    autoScrollRef.current = distFromBottom < 20;
  };

  useEffect(() => {
    const url = `/admin/logs/${encodeURIComponent(props.jobUuid)}/stream?from=${props.initialOffset}`;
    const es = new EventSource(url);

    es.addEventListener('data', (e: MessageEvent) => {
      setContent((prev) => prev + (typeof e.data === 'string' ? e.data : ''));
      setStatus('streaming');
    });

    es.addEventListener('end', (e: MessageEvent) => {
      setStatus('closed');
      setEndStatus(typeof e.data === 'string' ? e.data : null);
      es.close();
    });

    es.addEventListener('error', (e: MessageEvent) => {
      // SSE error event 自定义 data；也可能是 EventSource 网络错（无 data）
      const data = typeof e.data === 'string' ? e.data : null;
      if (data) {
        setErrorMsg(data);
        setStatus('error');
        es.close();
      } else {
        setStatus('error');
        es.close();
      }
    });

    return () => { es.close(); };
  }, [props.jobUuid, props.initialOffset]);

  useEffect(() => {
    if (autoScrollRef.current && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [content]);

  const statusText =
    status === 'connecting' ? '实时连接中…' :
    status === 'streaming' ? '实时连接中…' :
    status === 'closed' ? `已停止（${endStatus ?? 'done'}）` :
    status === 'error' ? `连接出错：${errorMsg ?? 'unknown'}` :
    '';

  return (
    <section className="log-stream-section">
      <p className="log-status muted">{statusText}</p>
      <pre ref={preRef} className="log-stream" onScroll={onScroll}>
        {content || (props.fileExists ? '' : '等待日志生成…')}
      </pre>
    </section>
  );
}
```

- [ ] **Step 4: 跑测试，验证通过**

Run: `npm test -- test/admin/logs-page.test.ts`
Expected: 3/3 pass。

- [ ] **Step 5: typecheck**

Run: `npm run typecheck`
Expected: 0 errors。

- [ ] **Step 6: Commit**

```bash
git add "app/admin/logs/[jobUuid]/LogStream.tsx" test/admin/logs-page.test.ts
git commit -m "feat(logs): LogStream client — EventSource + auto-scroll + 状态行

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

## Task 4: RecentJobs 日志链接 + globals.css + 测试覆盖

**Files:**
- Modify: `app/admin/RecentJobs.tsx`
- Modify: `app/globals.css`
- Modify: `test/admin/collect-ui.test.ts`（追加日志链接断言）

**Interfaces:**
- Consumes: Task 3 的 `LogStream` 路径；Task 2 的 `/admin/logs/{jobUuid}` 路由
- Produces:
  - `RecentJobs.tsx` 每行末尾「日志」`<a>`（替代 2/4 占位）
  - `globals.css` 加 `.log-stream-section`、`.log-stream`、`.log-header`、`.log-meta` 样式

- [ ] **Step 1: 追加失败测试**

在 `test/admin/collect-ui.test.ts` 末尾追加新 `describe`：

```typescript
import { listRecentJobs } from '../../src/lib/jobs/db';

describe('RecentJobs 日志链接', () => {
  it('每行日志链接指向 /admin/logs/{jobUuid}', async () => {
    const db = (await import('../../src/lib/db/client')).openDb(':memory:');
    db.exec(`INSERT INTO jobs (job_uuid, game_code, scope, batch_id, status, log_path)
             VALUES ('abc-1234', 'ssq', 'single', 'b1', 'done', 'data/raw/ssq/.log/x.log')`);
    const jobs = listRecentJobs(db, 10);
    db.close();
    expect(jobs).toHaveLength(1);

    const { RecentJobs } = await import('../../app/admin/RecentJobs');
    const { renderToString } = await import('react-dom/server');
    const out = renderToString(React.createElement(RecentJobs, { jobs }));
    expect(out).toMatch(/href="\/admin\/logs\/abc-1234"/);
  });
});
```

> 该测试同时验证 RecentJobs 的日志链接 + 2/4 的 listRecentJobs 形状。

- [ ] **Step 2: 跑测试，验证失败**

Run: `npm test -- test/admin/collect-ui.test.ts`
Expected: 新 describe 失败（RecentJobs 还没有日志 `<a>`）。

- [ ] **Step 3: 改 `RecentJobs.tsx`**

`app/admin/RecentJobs.tsx`（替换 operations 列里 status==='done' / 'failed' / 'cancelled' / 'rolled_back' 的 disabled 占位逻辑为 `<a>`）：

```typescript
// 在 return 前的 import 区追加：
// （无需新 import）

// 在 <td>{j.status === 'running' && ...}{j.status === 'failed' && ...}</td> 替换为：
<td>
  <a
    href={`/admin/logs/${encodeURIComponent(j.jobUuid)}`}
    className="btn btn-collect"
    title="查看日志"
  >日志</a>
  {j.status === 'running' && (
    <button type="button" className="btn btn-collect" onClick={() => onCancel(j.jobUuid)}>取消</button>
  )}
  {j.status === 'failed' && (
    <button type="button" className="btn btn-collect btn-danger" onClick={() => onRollback(j.jobUuid)}>回滚</button>
  )}
</td>
```

- [ ] **Step 4: 跑测试，验证通过**

Run: `npm test -- test/admin/collect-ui.test.ts`
Expected: 全部通过（含新加的「日志链接」用例）。

- [ ] **Step 5: 追加 globals.css 样式**

`app/globals.css` 末尾追加：

```css
.log-header {
  margin-bottom: 16px;
}
.log-header h1 {
  font-size: 18px;
  margin: 12px 0;
}
.log-meta {
  display: grid;
  grid-template-columns: 80px 1fr;
  gap: 4px 12px;
  font-size: 13px;
}
.log-meta dt {
  color: #666;
}
.log-meta dd {
  margin: 0;
}
.log-stream-section {
  margin-top: 16px;
}
.log-status {
  font-size: 12px;
  margin-bottom: 6px;
}
.log-stream {
  background: #1e1e1e;
  color: #d4d4d4;
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.45;
  padding: 12px;
  border-radius: 6px;
  max-height: 70vh;
  overflow-y: auto;
  white-space: pre-wrap;
  word-break: break-all;
  margin: 0;
}
```

- [ ] **Step 6: 跑全套 + typecheck**

Run: `npm test && npm run typecheck`
Expected: 全部通过（baseline 203 + 新加 log-stream 单测 11 + logs-page 3 + collect-ui 1 + Task 3 已加 = ~218），typecheck 0 errors。

- [ ] **Step 7: Commit**

```bash
git add app/admin/RecentJobs.tsx app/globals.css test/admin/collect-ui.test.ts
git commit -m "feat(logs): RecentJobs 日志链接 + .log-stream 样式

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"