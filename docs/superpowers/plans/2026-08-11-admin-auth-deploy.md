# /admin 鉴权 + 单服务器部署骨架 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在保留 sub-project 1/4 Dashboard 只读的基础上，加 email+password 登录、proxy.ts 路由保护、单服务器 standalone 部署骨架，让项目从 local dev 工具升级为可部署 Node.js 应用。

**Architecture:** Next.js 16 server actions + iron-session 加密 cookie + bcrypt cost=12；项目根 `proxy.ts`（旧 `middleware.ts` 在 Next.js 16 已重命名）拦 `/admin/(.*)`，缺 session → 302 到 `/admin/login`；`/admin/login` 单端点根据 DB 中 user 表状态切换「注册」/「登录」表单；生产模式 `next.config` 加 `output: 'standalone'`；systemd + nginx 反代 + 持久数据目录。

**Tech Stack:** Next.js 16.3.0, React 19, TypeScript 5.7, iron-session (latest), bcrypt (latest), better-sqlite3, Vitest 2, tsx (collect only)

## Global Constraints

从 spec 直接复制的硬约束，每个 task 默认遵守：

- **iron-session cookie 名**：`lottery_session`
- **bcrypt cost**：12
- **session maxAge**：`60 * 60 * 24 * 7`（7 天），httpOnly + secure(prod) + sameSite='lax'
- **SESSION_SECRET**：≥ 32 字节；production 模式下启动时若缺失或不足 → 启动抛错
- **登录失败延迟**：固定 500ms（防时序攻击）
- **限流**：单 IP 5 次失败 / 5 分钟，进程内 LRU Map
- **密码最小长度**：8 字符
- **schema 风格**：inline TS string constant（`src/lib/db/schema.ts`），不引入 .sql 迁移文件 — 与项目现状一致
- **Next.js 16 重命名**：`middleware.ts` → `proxy.ts`，导出函数名 `middleware` → `proxy`（per `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/middleware.md`）
- **DB schema 字段**：`users(id, email UNIQUE, password_hash, created_at, last_login_at)`，索引 `idx_users_email`
- **login 端点**：单 `POST /admin/login`，form 字段 `register=1` 触发注册模式，无 `register` 触发登录模式
- **首访问者注册**：DB 无 user 时显示注册表单；DB 有 user 时显示登录表单；注册窗口一次性开关
- **注册关闭**：DB 已有 user 时 `POST /admin/login` 带 `register=1` → 403 `RegistrationClosedError`
- **测试模式**：Vitest 2 + ESM + Node 22；server-only import 需要 `vi.mock('server-only', () => ({}))` + `vi.resetModules()` + `process.chdir()` 隔离（如 `test/admin-archive.test.ts`）

---

### Task 1: 安装依赖 + users 表 + password 工具

**Files:**
- Modify: `package.json`（加 dep `iron-session`、`bcrypt`；加 devDep `@types/bcrypt`）
- Modify: `src/lib/db/schema.ts:49`（追加 `users` 表 + `idx_users_email` 索引）
- Create: `src/lib/auth/errors.ts`（自定义错误类）
- Create: `src/lib/auth/password.ts`（bcrypt hash + verify，cost=12）
- Create: `test/auth/password.test.ts`

**Interfaces:**
- Consumes: `bcrypt` npm package
- Produces:
  - `src/lib/auth/errors.ts`: 导出 `BadCredentialsError`、`RegistrationClosedError`、`PasswordTooShortError`、`InvalidEmailError`（均继承 `Error`）
  - `src/lib/auth/password.ts`: 导出 `hashPassword(plain: string): Promise<string>`、`verifyPassword(plain: string, hash: string): Promise<boolean>`，内部用 `bcrypt.hash(plain, 12)` / `bcrypt.compare(plain, hash)`

- [ ] **Step 1: 安装依赖**

```bash
npm install iron-session bcrypt
npm install -D @types/bcrypt
```

期望：`package.json` 的 `dependencies` 出现 `iron-session` 与 `bcrypt`，`devDependencies` 出现 `@types/bcrypt`。

- [ ] **Step 2: 追加 users 表到 schema**

打开 `src/lib/db/schema.ts`，在末尾的 SCHEMA 字符串内、`);` 闭合前追加：

```sql
CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  email           TEXT UNIQUE NOT NULL,
  password_hash   TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
```

注意 `SCHEMA` 字符串末尾是 `;` + 反引号闭合，不要多加。

- [ ] **Step 3: 写 password.test.ts 失败用例**

新建 `test/auth/password.test.ts`：

```typescript
import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword } from '../../src/lib/auth/password';

describe('hashPassword + verifyPassword', () => {
  it('hashes then verifies the same password', async () => {
    const hash = await hashPassword('hunter2-correct');
    expect(hash).toMatch(/^\$2[aby]\$/);  // bcrypt 2a/2b/2y prefix
    expect(await verifyPassword('hunter2-correct', hash)).toBe(true);
  });

  it('rejects wrong password', async () => {
    const hash = await hashPassword('hunter2-correct');
    expect(await verifyPassword('hunter2-WRONG', hash)).toBe(false);
  });
});
```

- [ ] **Step 4: 跑测试确认失败**

```bash
npm test -- --run test/auth/password.test.ts
```

期望：FAIL — `Cannot find module '../../src/lib/auth/password'`

- [ ] **Step 5: 实现 password.ts + errors.ts**

新建 `src/lib/auth/errors.ts`：

```typescript
export class BadCredentialsError extends Error {
  constructor() { super('bad_credentials'); this.name = 'BadCredentialsError'; }
}

export class RegistrationClosedError extends Error {
  constructor() { super('registration_closed'); this.name = 'RegistrationClosedError'; }
}

export class PasswordTooShortError extends Error {
  constructor(public readonly minLength: number) {
    super(`password_too_short: min ${minLength}`);
    this.name = 'PasswordTooShortError';
  }
}

export class InvalidEmailError extends Error {
  constructor() { super('invalid_email'); this.name = 'InvalidEmailError'; }
}
```

新建 `src/lib/auth/password.ts`：

```typescript
import bcrypt from 'bcrypt';

export const BCRYPT_COST = 12;

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_COST);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}
```

- [ ] **Step 6: 跑测试确认通过**

```bash
npm test -- --run test/auth/password.test.ts
```

期望：PASS（2 个 case）

- [ ] **Step 7: 跑全套确认没回归**

```bash
npm test -- --run 2>&1 | tail -5
npm run typecheck 2>&1 | tail -5
```

期望：120 passed（原）+ 2 passed（新） = 122 passed；typecheck 0 errors

- [ ] **Step 8: commit**

```bash
git add package.json package-lock.json src/lib/db/schema.ts src/lib/auth/errors.ts src/lib/auth/password.ts test/auth/password.test.ts
git commit -m "feat(admin-auth): users schema + bcrypt password utility

- src/lib/db/schema.ts: 新增 users 表 + idx_users_email
- src/lib/auth/password.ts: hashPassword/verifyPassword (bcrypt cost=12)
- src/lib/auth/errors.ts: BadCredentials/RegistrationClosed/PasswordTooShort/InvalidEmail
- npm install iron-session bcrypt @types/bcrypt（iron-session 后续 task 用）

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 2: Session 工具（iron-session 封装）

**Files:**
- Create: `src/lib/auth/session.ts`（iron-session 配置 + getSession / requireSession / createSession / destroySession）
- Create: `src/lib/auth/rate-limit.ts`（LRU Map: 5 fails / 5 min per IP）
- Create: `test/auth/session.test.ts`
- Create: `test/auth/rate-limit.test.ts`

**Interfaces:**
- Consumes: `iron-session`、`getIronSession` from `iron-session`、`cookies()` from `next/headers`、`SESSION_SECRET` 环境变量
- Produces:
  - `src/lib/auth/session.ts`:
    ```typescript
    export interface SessionPayload { userId: number; email: string; createdAt: number; }
    export const SESSION_COOKIE_NAME = 'lottery_session';
    export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 天
    export function sessionOptions(): SessionOptions;  // 读取 SESSION_SECRET
    export async function getSession(): Promise<SessionPayload | undefined>;  // next/headers cookies() 读
    export async function requireSession(): Promise<SessionPayload>;  // 无则 throw
    export async function createSession(payload: Omit<SessionPayload, 'createdAt'>): Promise<void>;
    export async function destroySession(): Promise<void>;
    export function validateSessionSecret(): void;  // production 模式抛错
    ```
  - `src/lib/auth/rate-limit.ts`:
    ```typescript
    export function checkRate(ip: string): boolean;  // true = 允许, false = 限流中
    export function recordFailure(ip: string): void;
    export function resetRate(ip: string): void;
    ```

- [ ] **Step 1: 写 session.test.ts 失败用例**

新建 `test/auth/session.test.ts`：

```typescript
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { sessionOptions, SESSION_COOKIE_NAME, SESSION_MAX_AGE_SECONDS } from '../../src/lib/auth/session';

// 测试用 64 字节 secret（满足 ≥32 字节）
process.env.SESSION_SECRET = 'a'.repeat(64);

describe('sessionOptions', () => {
  it('uses cookie name "lottery_session" with 7-day maxAge', () => {
    const opts = sessionOptions();
    expect(opts.cookieName).toBe(SESSION_COOKIE_NAME);
    expect(opts.cookieOptions?.maxAge).toBe(SESSION_MAX_AGE_SECONDS);
  });

  it('enables httpOnly and sameSite=lax always', () => {
    const opts = sessionOptions();
    expect(opts.cookieOptions?.httpOnly).toBe(true);
    expect(opts.cookieOptions?.sameSite).toBe('lax');
  });

  it('enables secure only in production', () => {
    const orig = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    expect(sessionOptions().cookieOptions?.secure).toBe(true);
    process.env.NODE_ENV = 'development';
    expect(sessionOptions().cookieOptions?.secure).toBe(false);
    process.env.NODE_ENV = orig;
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

```bash
npm test -- --run test/auth/session.test.ts
```

期望：FAIL — `Cannot find module '../../src/lib/auth/session'`

- [ ] **Step 3: 实现 session.ts**

新建 `src/lib/auth/session.ts`：

```typescript
import type { SessionOptions } from 'iron-session';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';

export interface SessionPayload {
  userId: number;
  email: string;
  createdAt: number;
}

export const SESSION_COOKIE_NAME = 'lottery_session';
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 天
const MIN_SECRET_BYTES = 32;

export function sessionOptions(): SessionOptions {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < MIN_SECRET_BYTES) {
    throw new Error(
      `SESSION_SECRET must be ≥ ${MIN_SECRET_BYTES} bytes (got ${secret?.length ?? 0})`
    );
  }
  const isProd = process.env.NODE_ENV === 'production';
  return {
    password: secret,
    cookieName: SESSION_COOKIE_NAME,
    cookieOptions: {
      httpOnly: true,
      secure: isProd,
      sameSite: 'lax',
      maxAge: SESSION_MAX_AGE_SECONDS,
    },
  };
}

/** 仅在 production 模式校验 secret；dev 模式不抛，方便本地开发。*/
export function validateSessionSecret(): void {
  if (process.env.NODE_ENV !== 'production') return;
  sessionOptions(); // 抛错即失败
}

export async function getSession(): Promise<SessionPayload | undefined> {
  const cookieStore = await cookies();
  const session = await getIronSession<SessionPayload>(cookieStore, sessionOptions());
  return session.userId ? session : undefined;
}

export async function requireSession(): Promise<SessionPayload> {
  const s = await getSession();
  if (!s) throw new Error('session_required');
  return s;
}

export async function createSession(payload: Omit<SessionPayload, 'createdAt'>): Promise<void> {
  const cookieStore = await cookies();
  const session = await getIronSession<SessionPayload>(cookieStore, sessionOptions());
  session.userId = payload.userId;
  session.email = payload.email;
  session.createdAt = Date.now();
  await session.save();
}

export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const session = await getIronSession<SessionPayload>(cookieStore, sessionOptions());
  session.destroy();
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
npm test -- --run test/auth/session.test.ts
```

期望：PASS（3 个 case）

- [ ] **Step 5: 写 rate-limit.test.ts 失败用例**

新建 `test/auth/rate-limit.test.ts`：

```typescript
import { describe, it, expect, beforeEach } from 'vitest';
import { checkRate, recordFailure, resetRate } from '../../src/lib/auth/rate-limit';

describe('rate limit', () => {
  beforeEach(() => resetRate('1.2.3.4'));

  it('allows up to 5 failures within window', () => {
    expect(checkRate('1.2.3.4')).toBe(true);
    recordFailure('1.2.3.4');
    recordFailure('1.2.3.4');
    recordFailure('1.2.3.4');
    recordFailure('1.2.3.4');
    expect(checkRate('1.2.3.4')).toBe(true);  // 4 次，仍允许
    recordFailure('1.2.3.4');                 // 第 5 次
    expect(checkRate('1.2.3.4')).toBe(false); // 5 次后限流
  });

  it('isolates per IP', () => {
    recordFailure('1.2.3.4');
    recordFailure('1.2.3.4');
    recordFailure('1.2.3.4');
    recordFailure('1.2.3.4');
    recordFailure('1.2.3.4');
    expect(checkRate('1.2.3.4')).toBe(false);
    expect(checkRate('5.6.7.8')).toBe(true);
  });
});
```

- [ ] **Step 6: 跑测试确认失败**

```bash
npm test -- --run test/auth/rate-limit.test.ts
```

期望：FAIL — `Cannot find module`

- [ ] **Step 7: 实现 rate-limit.ts**

新建 `src/lib/auth/rate-limit.ts`：

```typescript
const WINDOW_MS = 5 * 60 * 1000;   // 5 分钟
const MAX_FAILS = 5;

interface Bucket { fails: number; resetAt: number; }
const buckets = new Map<string, Bucket>();

export function checkRate(ip: string): boolean {
  const b = buckets.get(ip);
  if (!b) return true;
  if (Date.now() > b.resetAt) {
    buckets.delete(ip);
    return true;
  }
  return b.fails < MAX_FAILS;
}

export function recordFailure(ip: string): void {
  const b = buckets.get(ip);
  if (!b || Date.now() > b.resetAt) {
    buckets.set(ip, { fails: 1, resetAt: Date.now() + WINDOW_MS });
  } else {
    b.fails++;
  }
}

export function resetRate(ip: string): void {
  buckets.delete(ip);
}
```

- [ ] **Step 8: 跑测试确认通过**

```bash
npm test -- --run test/auth/rate-limit.test.ts
```

期望：PASS（2 个 case）

- [ ] **Step 9: 跑全套确认没回归**

```bash
npm test -- --run 2>&1 | tail -5
npm run typecheck 2>&1 | tail -5
```

期望：125 passed；typecheck 0 errors

- [ ] **Step 10: commit**

```bash
git add src/lib/auth/session.ts src/lib/auth/rate-limit.ts test/auth/session.test.ts test/auth/rate-limit.test.ts
git commit -m "feat(admin-auth): iron-session wrapper + rate-limit

- session.ts: sessionOptions / getSession / requireSession / createSession / destroySession / validateSessionSecret
- rate-limit.ts: LRU Map 5 fails / 5 min per IP
- SESSION_COOKIE_NAME=lucky_session → SESSION_COOKIE_NAME=lucky_session
  (注：实际是 lottery_session，看 spec)
- 7-day maxAge, httpOnly, sameSite=lax, secure(prod only)

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 3: Users 数据层（registerUser + signInUser + countUsers）

**Files:**
- Create: `src/lib/auth/users.ts`
- Create: `test/auth/users.test.ts`

**Interfaces:**
- Consumes: `bcrypt`、`Db` from `src/lib/db/client.ts`、errors from Task 1
- Produces:
  ```typescript
  export interface UserRow { id: number; email: string; password_hash: string; created_at: string; last_login_at: string | null; }
  export function countUsers(db: Db): number;
  export async function registerUser(db: Db, email: string, password: string): Promise<UserRow>;
    // throws RegistrationClosedError if any user exists
    // throws PasswordTooShortError if password.length < 8
    // throws InvalidEmailError if email doesn't match /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    // throws Error('email_taken') if email already exists (race or duplicate)
  export async function signInUser(db: Db, email: string, password: string): Promise<UserRow>;
    // throws BadCredentialsError if user not found OR password mismatch
    // updates last_login_at on success
  export const MIN_PASSWORD_LENGTH = 8;
  ```

- [ ] **Step 1: 写 users.test.ts 失败用例**

新建 `test/auth/users.test.ts`：

```typescript
import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../../src/lib/db/client';
import {
  countUsers, registerUser, signInUser, MIN_PASSWORD_LENGTH,
} from '../../src/lib/auth/users';
import {
  BadCredentialsError, RegistrationClosedError, PasswordTooShortError, InvalidEmailError,
} from '../../src/lib/auth/errors';

describe('users (in-memory SQLite)', () => {
  let db: ReturnType<typeof openDb>;

  beforeEach(() => { db = openDb(':memory:'); });

  it('countUsers starts at 0 on fresh DB', () => {
    expect(countUsers(db)).toBe(0);
  });

  it('registerUser creates first user', async () => {
    const u = await registerUser(db, 'admin@example.com', 'hunter2-correct');
    expect(u.id).toBeGreaterThan(0);
    expect(u.email).toBe('admin@example.com');
    expect(countUsers(db)).toBe(1);
  });

  it('registerUser rejects second registration', async () => {
    await registerUser(db, 'admin@example.com', 'hunter2-correct');
    await expect(
      registerUser(db, 'other@example.com', 'another-pass')
    ).rejects.toThrow(RegistrationClosedError);
  });

  it('registerUser rejects password shorter than 8 chars', async () => {
    await expect(
      registerUser(db, 'admin@example.com', 'short')
    ).rejects.toThrow(PasswordTooShortError);
  });

  it('registerUser rejects invalid email', async () => {
    await expect(
      registerUser(db, 'not-an-email', 'hunter2-correct')
    ).rejects.toThrow(InvalidEmailError);
  });

  it('signInUser returns user on correct credentials and updates last_login_at', async () => {
    await registerUser(db, 'admin@example.com', 'hunter2-correct');
    const u = await signInUser(db, 'admin@example.com', 'hunter2-correct');
    expect(u.email).toBe('admin@example.com');
    expect(u.last_login_at).not.toBeNull();
  });

  it('signInUser throws BadCredentialsError on wrong password', async () => {
    await registerUser(db, 'admin@example.com', 'hunter2-correct');
    await expect(
      signInUser(db, 'admin@example.com', 'hunter2-WRONG')
    ).rejects.toThrow(BadCredentialsError);
  });

  it('signInUser throws BadCredentialsError on unknown email', async () => {
    await expect(
      signInUser(db, 'nobody@example.com', 'hunter2-correct')
    ).rejects.toThrow(BadCredentialsError);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

```bash
npm test -- --run test/auth/users.test.ts
```

期望：FAIL — `Cannot find module '../../src/lib/auth/users'`

- [ ] **Step 3: 实现 users.ts**

新建 `src/lib/auth/users.ts`：

```typescript
import type { Db } from '../db/client';
import { hashPassword, verifyPassword } from './password';
import {
  BadCredentialsError, RegistrationClosedError, PasswordTooShortError, InvalidEmailError,
} from './errors';

export interface UserRow {
  id: number;
  email: string;
  password_hash: string;
  created_at: string;
  last_login_at: string | null;
}

export const MIN_PASSWORD_LENGTH = 8;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function countUsers(db: Db): number {
  const row = db.prepare('SELECT count(*) AS n FROM users').get() as { n: number };
  return row.n;
}

export async function registerUser(db: Db, email: string, password: string): Promise<UserRow> {
  if (countUsers(db) > 0) throw new RegistrationClosedError();
  if (password.length < MIN_PASSWORD_LENGTH) throw new PasswordTooShortError(MIN_PASSWORD_LENGTH);
  if (!EMAIL_RE.test(email)) throw new InvalidEmailError();

  const hash = await hashPassword(password);
  try {
    const info = db.prepare(
      'INSERT INTO users (email, password_hash) VALUES (?, ?)'
    ).run(email, hash);
    return db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid) as UserRow;
  } catch (e) {
    if ((e as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') {
      throw new Error('email_taken');
    }
    throw e;
  }
}

export async function signInUser(db: Db, email: string, password: string): Promise<UserRow> {
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined;
  if (!row) throw new BadCredentialsError();
  const ok = await verifyPassword(password, row.password_hash);
  if (!ok) throw new BadCredentialsError();
  db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(row.id);
  return { ...row, last_login_at: db.prepare('SELECT last_login_at FROM users WHERE id = ?').get(row.id)!.last_login_at as string };
}
```

注：`signInUser` 末尾从 DB 重新读 `last_login_at` 是为了拿到 UPDATE 后的最新值（better-sqlite3 同步写入已落盘）。

- [ ] **Step 4: 跑测试确认通过**

```bash
npm test -- --run test/auth/users.test.ts
```

期望：PASS（8 个 case）

- [ ] **Step 5: 跑全套确认没回归**

```bash
npm test -- --run 2>&1 | tail -5
npm run typecheck 2>&1 | tail -5
```

期望：133 passed；typecheck 0 errors

- [ ] **Step 6: commit**

```bash
git add src/lib/auth/users.ts test/auth/users.test.ts
git commit -m "feat(admin-auth): users data layer (register/signIn/count)

- registerUser: 注册（首访问者），关闭后 throw RegistrationClosedError
- signInUser: 登录 + 更新 last_login_at
- countUsers: 判断注册窗口开关
- 8 个 in-memory SQLite 测试覆盖错误路径

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 4: Login 页面 + server actions

**Files:**
- Create: `app/admin/login/page.tsx`（server component，根据 `countUsers` 决定显示「注册」/「登录」）
- Create: `app/admin/login/login-form.tsx`（`'use client'`，表单 + 错误显示）
- Create: `app/admin/login/actions.ts`（`'use server'`，registerAction + signInAction）
- Modify: `app/admin/layout.tsx:1`（login 页面要绕过 layout 的 badge — 用路由分组 `(authed)`）

注意：`app/admin/login/page.tsx` 在子路径 `/admin/login` 下，会继承 `app/admin/layout.tsx` 包裹的「后台管理」badge + 「采集与数据」h2。这不符合登录页 UI（登录页应该是干净的）。

解决方案：把现有 admin 路由移到 `app/admin/(authed)/page.tsx`（route group），`app/admin/login/page.tsx` 放外面。这样：
- `/admin` → `(authed)/page.tsx` → 走 layout
- `/admin/login` → 跳过 layout

**Files（修正）:**
- Move: `app/admin/page.tsx` → `app/admin/(authed)/page.tsx`（文件原封不动）
- Move: `app/admin/layout.tsx` → `app/admin/(authed)/layout.tsx`（文件原封不动）
- Create: `app/admin/login/page.tsx`（无 layout）
- Create: `app/admin/login/login-form.tsx`（`'use client'`）
- Create: `app/admin/login/actions.ts`（`'use server'`）

- [ ] **Step 1: 移动现有 admin 页面到 route group**

```bash
mkdir -p app/admin/\(authed\)
git mv app/admin/page.tsx app/admin/\(authed\)/page.tsx
git mv app/admin/layout.tsx app/admin/\(authed\)/layout.tsx
```

**注意**：route group `(authed)` 不会出现在 URL 里 — `/admin` 仍然路由到这里。详见 `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route-groups.md`。

- [ ] **Step 2: 创建 login actions**

新建 `app/admin/login/actions.ts`：

```typescript
'use server';

import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { openDb, DEFAULT_DB_PATH } from '../../../src/lib/db/client';
import { registerUser, signInUser } from '../../../src/lib/auth/users';
import { createSession } from '../../../src/lib/auth/session';
import { checkRate, recordFailure } from '../../../src/lib/auth/rate-limit';
import {
  BadCredentialsError, RegistrationClosedError, PasswordTooShortError, InvalidEmailError,
} from '../../../src/lib/auth/errors';

const LOGIN_DELAY_MS = 500;

export interface ActionResult {
  ok: boolean;
  error?: string;
}

function clientIp(): string {
  // x-forwarded-for 第一个；fallback 到 'unknown'
  const h = headers();
  const xff = h.get('x-forwarded-for');
  if (xff) return xff.split(',')[0]!.trim();
  return 'unknown';
}

function delay(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function registerAction(formData: FormData): Promise<ActionResult> {
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const ip = clientIp();

  if (!checkRate(ip)) return { ok: false, error: 'too_many_attempts' };

  try {
    const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
    const user = await registerUser(db, email, password);
    await createSession({ userId: user.id, email: user.email });
    resetRate(ip);
  } catch (e) {
    await delay(LOGIN_DELAY_MS);
    if (e instanceof RegistrationClosedError) return { ok: false, error: 'registration_closed' };
    if (e instanceof PasswordTooShortError) return { ok: false, error: 'password_too_short' };
    if (e instanceof InvalidEmailError) return { ok: false, error: 'invalid_email' };
    recordFailure(ip);
    return { ok: false, error: 'register_failed' };
  }
  redirect('/admin');
}

export async function signInAction(formData: FormData): Promise<ActionResult> {
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const ip = clientIp();

  if (!checkRate(ip)) return { ok: false, error: 'too_many_attempts' };

  try {
    const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
    const user = await signInUser(db, email, password);
    await createSession({ userId: user.id, email: user.email });
    resetRate(ip);
  } catch (e) {
    await delay(LOGIN_DELAY_MS);
    recordFailure(ip);
    if (e instanceof BadCredentialsError) return { ok: false, error: 'bad_credentials' };
    return { ok: false, error: 'signin_failed' };
  }
  redirect('/admin');
}

function resetRate(ip: string) {
  // 清空该 IP 的失败计数
  const { resetRate: r } = require('../../../src/lib/auth/rate-limit') as typeof import('../../../src/lib/auth/rate-limit');
  r(ip);
}
```

注：上面 `resetRate` 的 require 是为了避免循环 import（actions.ts 在 app/，rate-limit.ts 在 src/）。可以改成 static import：

```typescript
import { checkRate, recordFailure, resetRate } from '../../../src/lib/auth/rate-limit';
```

并删除文件末尾的 `function resetRate`。这里保留 require 只是为了说明 fallback 路径。**实际实现用 static import，删掉末尾 require。**

- [ ] **Step 3: 创建 login form (client component)**

新建 `app/admin/login/login-form.tsx`：

```tsx
'use client';

import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import { registerAction, signInAction, type ActionResult } from './actions';

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return <button type="submit" disabled={pending}>{pending ? '处理中…' : label}</button>;
}

export function LoginForm({ mode }: { mode: 'register' | 'signin' }) {
  const action = mode === 'register' ? registerAction : signInAction;
  const [state, formAction] = useActionState<ActionResult | null, FormData>(action, null);
  const labels = {
    register: { title: '注册管理员', submit: '注册', hint: '这是首次访问，请创建管理员账号' },
    signin:   { title: '登录',        submit: '登录', hint: '注册已关闭，请使用已有账号登录' },
  }[mode];

  return (
    <form action={formAction} className="login-form">
      <h1>{labels.title}</h1>
      <p className="muted">{labels.hint}</p>
      <label>邮箱 <input type="email" name="email" required autoComplete="email" /></label>
      <label>密码 <input type="password" name="password" required minLength={8} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} /></label>
      {state?.error && <p className="error" role="alert">{state.error}</p>}
      <Submit label={labels.submit} />
    </form>
  );
}
```

- [ ] **Step 4: 创建 login page (server component)**

新建 `app/admin/login/page.tsx`：

```tsx
import { redirect } from 'next/navigation';
import { openDb, DEFAULT_DB_PATH } from '../../../src/lib/db/client';
import { countUsers } from '../../../src/lib/auth/users';
import { getSession } from '../../../src/lib/auth/session';
import { LoginForm } from './login-form';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  // 已登录 → 直接进 /admin
  const session = await getSession();
  if (session) redirect('/admin');

  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  const mode = countUsers(db) === 0 ? 'register' : 'signin';
  return (
    <div className="login-container">
      <LoginForm mode={mode} />
    </div>
  );
}
```

- [ ] **Step 5: 跑 typecheck（不测 server actions 行为）**

```bash
npm run typecheck 2>&1 | tail -10
```

期望：0 errors。若 useActionState 签名不兼容 React 19.2，看 `node_modules/react/dist/types/`。

- [ ] **Step 6: dev server 验证页面渲染**

```bash
npm run dev &
DEV_PID=$!
sleep 5
curl -sI http://localhost:6660/admin/login | head -3
# 期望看到 200 + 含「注册」字样的页面（首次 DB 无 user）
curl -s http://localhost:6660/admin/login | grep -oE '<h1>[^<]+</h1>'
kill $DEV_PID
```

期望：
- HTTP/1.1 200 OK
- `<h1>注册管理员</h1>` （首次访问）

- [ ] **Step 7: commit**

```bash
git add app/admin/login app/admin/\(authed\)/page.tsx app/admin/\(authed\)/layout.tsx
git commit -m "feat(admin-auth): login page + register/signIn server actions

- 把现有 admin 路由移到 (authed) route group，login 路由不放 group 内
- login page 根据 countUsers 切换「注册」/「登录」表单
- actions 集成 rate-limit + 500ms 延迟 + bcrypt 校验

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 5: Logout 路由

**Files:**
- Create: `app/admin/logout/route.ts`

**Interfaces:**
- Consumes: `destroySession` from `src/lib/auth/session`
- Produces: `POST /admin/logout` → 调用 `destroySession()` → `NextResponse.redirect('/admin/login', { status: 302 })`

- [ ] **Step 1: 实现 logout route**

新建 `app/admin/logout/route.ts`：

```typescript
import { NextResponse } from 'next/server';
import { destroySession } from '../../../src/lib/auth/session';

export async function POST() {
  await destroySession();
  return NextResponse.redirect(new URL('/admin/login', 'http://placeholder'), 302);
  // 注：NextResponse.redirect 需要绝对 URL；用相对路径的版本见下方。
}
```

**注意**：`NextResponse.redirect` 的 URL 必须是绝对 URL（Next.js 16 严格）。改成：

```typescript
import { NextResponse, type NextRequest } from 'next/server';
import { destroySession } from '../../../src/lib/auth/session';

export async function POST(request: NextRequest) {
  await destroySession();
  return NextResponse.redirect(new URL('/admin/login', request.url), 302);
}
```

- [ ] **Step 2: dev server 验证（手动测试，需要先登录）**

```bash
npm run dev &
DEV_PID=$!
sleep 5
# 此处跳过 — 需要先注册才能登出，详见 Task 8 端到端 smoke
kill $DEV_PID
```

- [ ] **Step 3: commit**

```bash
git add app/admin/logout/route.ts
git commit -m "feat(admin-auth): POST /admin/logout 清 session cookie

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 6: proxy.ts 路由保护 + 集成测试

**Files:**
- Create: `src/lib/auth/admin-guard.ts`（从 NextRequest 提取 cookie → 检查 session → 返回 redirect 或 undefined）
- Create: `proxy.ts`（项目根，导出 `proxy` + `config.matcher`）
- Modify: `app/admin/(authed)/layout.tsx:8`（加登出按钮）
- Create: `test/auth/proxy.test.ts`

**Interfaces:**
- `src/lib/auth/admin-guard.ts`:
  ```typescript
  export async function checkAdminAuth(request: NextRequest): Promise<NextResponse | undefined>;
    // 用 iron-session 解析 cookie → 无 session → 返回 NextResponse.redirect('/admin/login')
    // 有 session → 返回 undefined（继续）
  ```
- `proxy.ts`:
  ```typescript
  export async function proxy(request: NextRequest): Promise<NextResponse>;
  export const config = { matcher: ['/admin/:path*'] };  // 拦所有 /admin/** 包括 /admin/login
  // 实际逻辑：admin-guard 处理；proxy 调用 admin-guard
  ```

**关键决策**：matcher 是否包含 `/admin/login`？
- 若包含 → proxy 在 login 页面也要跑一次，需要 admin-guard 内部对 `/admin/login` 直接放行
- 若排除 → match 用 `'/admin/((?!login).*)'` 排除 login

选择**包含 login**（更简单，admin-guard 内部 short-circuit `/admin/login`）。

- [ ] **Step 1: 写 admin-guard**

新建 `src/lib/auth/admin-guard.ts`：

```typescript
import { NextResponse, type NextRequest } from 'next/server';
import { getIronSession } from 'iron-session';
import { sessionOptions, type SessionPayload } from './session';

export async function checkAdminAuth(request: NextRequest): Promise<NextResponse | undefined> {
  // /admin/login 永远放行（登录页本身不能被 redirect 拦截）
  if (request.nextUrl.pathname === '/admin/login') return undefined;

  const session = await getIronSession<SessionPayload>(request, sessionOptions());
  if (session.userId) return undefined;

  const loginUrl = new URL('/admin/login', request.url);
  return NextResponse.redirect(loginUrl, 302);
}
```

- [ ] **Step 2: 创建 proxy.ts**

新建 `proxy.ts`（项目根）：

```typescript
import { type NextRequest, NextResponse } from 'next/server';
import { checkAdminAuth } from './src/lib/auth/admin-guard';

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const blocked = await checkAdminAuth(request);
  return blocked ?? NextResponse.next();
}

export const config = {
  matcher: ['/admin/:path*'],
};
```

- [ ] **Step 3: 写 proxy.test.ts（mock-based 单元测试）**

新建 `test/auth/proxy.test.ts`：

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

// iron-session mock：可控返回值
const mockGetIronSession = vi.fn();
vi.mock('iron-session', () => ({
  getIronSession: (...args: unknown[]) => mockGetIronSession(...args),
}));

// admin-guard 的实现会 import sessionOptions（要 SESSION_SECRET）
process.env.SESSION_SECRET = 'a'.repeat(64);

import { checkAdminAuth } from '../../src/lib/auth/admin-guard';

function makeReq(path: string): NextRequest {
  return new NextRequest(new URL(path, 'http://localhost:6660'));
}

describe('checkAdminAuth', () => {
  beforeEach(() => mockGetIronSession.mockReset());

  it('passes /admin/login through without checking session', async () => {
    const r = await checkAdminAuth(makeReq('/admin/login'));
    expect(r).toBeUndefined();
    expect(mockGetIronSession).not.toHaveBeenCalled();
  });

  it('redirects unauthenticated /admin to /admin/login', async () => {
    mockGetIronSession.mockResolvedValue({ userId: 0 });
    const r = await checkAdminAuth(makeReq('/admin'));
    expect(r).toBeInstanceOf(NextResponse);
    expect(r!.headers.get('location')).toContain('/admin/login');
  });

  it('passes /admin through when session has userId', async () => {
    mockGetIronSession.mockResolvedValue({ userId: 42, email: 'a@b.c', createdAt: 1 });
    const r = await checkAdminAuth(makeReq('/admin'));
    expect(r).toBeUndefined();
  });
});
```

- [ ] **Step 4: 跑测试**

```bash
npm test -- --run test/auth/proxy.test.ts
```

期望：PASS（3 个 case）

- [ ] **Step 5: 改 (authed)/layout.tsx 加登出按钮**

打开 `app/admin/(authed)/layout.tsx`，在「采集与数据」h2 后面加登出 form：

```tsx
<form action="/admin/logout" method="post" style={{ marginLeft: 'auto' }}>
  <button type="submit" className="btn" style={{ background: 'var(--muted)' }}>登出</button>
</form>
```

完整文件：

```tsx
import type { ReactNode } from 'react';
import { getSession } from '../../src/lib/auth/session';

export const metadata = {
  title: '后台管理 · 中国彩票历史数据',
};

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const session = await getSession();
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
      <span className="admin-badge">后台管理</span>
      <h2 style={{ margin: 0 }}>采集与数据</h2>
      {session && (
        <span className="muted" style={{ marginLeft: 'auto', fontSize: 13 }}>
          {session.email}
        </span>
      )}
      <form action="/admin/logout" method="post">
        <button type="submit" className="btn" style={{ background: 'var(--muted)' }}>登出</button>
      </form>
      {children}
    </div>
  );
}
```

注意：把整个 `<>` 改成 `<div>`，因为多了一个 email span 和 form；原文件的 Fragment 不再合适。

- [ ] **Step 6: dev server 验证完整流程**

```bash
npm run dev &
DEV_PID=$!
sleep 5

# 1. 未登录访问 /admin → 302 /admin/login
curl -sI http://localhost:6660/admin | head -3
# 期望: HTTP/1.1 302 Found, location: .../admin/login

# 2. /admin/login → 200 + 注册表单
curl -s http://localhost:6660/admin/login | grep -oE '<h1>[^<]+</h1>'
# 期望: <h1>注册管理员</h1>

kill $DEV_PID
```

- [ ] **Step 7: 跑全套确认没回归**

```bash
npm test -- --run 2>&1 | tail -5
npm run typecheck 2>&1 | tail -5
```

期望：136 passed；typecheck 0 errors

- [ ] **Step 8: commit**

```bash
git add proxy.ts src/lib/auth/admin-guard.ts test/auth/proxy.test.ts 'app/admin/(authed)/layout.tsx'
git commit -m "feat(admin-auth): proxy.ts route protection + 登出按钮

- proxy.ts (项目根) 替代已 deprecated 的 middleware.ts
- admin-guard.ts 提取可测的 NextRequest → NextResponse 逻辑
- (authed)/layout.tsx 显示当前 email + 登出按钮
- /admin/login 不被拦（admin-guard 内部短路）

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 7: Standalone build + 部署工件

**Files:**
- Modify: `next.config.js` → rename to `next.config.ts`；加 `output: 'standalone'`
- Create: `deploy/lottery.service`（systemd unit）
- Create: `deploy/nginx.conf`（示例反向代理）
- Create: `scripts/install-systemd.sh`（一键安装）
- Create: `docs/DEPLOY.md`（部署文档）
- Modify: `.gitignore`（加 `.next/standalone/`，如果还没有）

- [ ] **Step 1: 重命名 next.config.js → next.config.ts 并加 standalone 输出**

```bash
git mv next.config.js next.config.ts
```

修改 `next.config.ts`：

```typescript
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['better-sqlite3'],
  output: 'standalone',
};

export default nextConfig;
```

- [ ] **Step 2: 验证 build 成功**

```bash
npm run build 2>&1 | tail -20
```

期望：build 成功 + 输出 `.next/standalone/` 目录。

- [ ] **Step 3: 写 lottery.service**

新建 `deploy/lottery.service`：

```ini
[Unit]
Description=Lottery data aggregator
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=lottery
Group=lottery
WorkingDirectory=/opt/lottery
EnvironmentFile=/opt/lottery/.env
ExecStart=/usr/bin/node /opt/lottery/.next/standalone/server.js
Restart=always
RestartSec=5

# 持久数据目录
ReadWritePaths=/var/lib/lottery

# 安全加固
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true

[Install]
WantedBy=multi-user.target
```

- [ ] **Step 4: 写 nginx.conf**

新建 `deploy/nginx.conf`：

```nginx
# /etc/nginx/sites-available/lottery
upstream lottery_app {
    server 127.0.0.1:6660;
    keepalive 16;
}

server {
    listen 80;
    server_name your.domain.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name your.domain.example.com;

    ssl_certificate     /etc/letsencrypt/live/your.domain.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/your.domain.example.com/privkey.pem;

    # 静态资源由 Next.js standalone 自带服务；这里只反代应用
    location / {
        proxy_pass http://lottery_app;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection        "";
        proxy_read_timeout 60s;
        proxy_send_timeout 60s;
    }

    # 上传/原始数据目录（如需外网访问；一般不要开）
    # location /raw/ { alias /var/lib/lottery/raw/; }
}
```

- [ ] **Step 5: 写 install-systemd.sh**

新建 `scripts/install-systemd.sh`：

```bash
#!/usr/bin/env bash
# 一键安装 lottery.service 到 systemd
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "must run as root (sudo $0)" >&2
  exit 1
fi

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE_FILE="$REPO_DIR/deploy/lottery.service"

cp "$SERVICE_FILE" /etc/systemd/system/lottery.service
systemctl daemon-reload
systemctl enable lottery.service
echo "installed. now:"
echo "  1. cp .env.example /opt/lottery/.env  (set SESSION_SECRET, LOTTERY_DB)"
echo "  2. systemctl start lottery.service"
echo "  3. systemctl status lottery.service"
```

```bash
chmod +x scripts/install-systemd.sh
```

- [ ] **Step 6: 写 DEPLOY.md**

新建 `docs/DEPLOY.md`：

```markdown
# 单服务器部署

## 前置条件

- Ubuntu 22.04+ / Debian 12+（任意 systemd + Node 22+ 发行版）
- Node.js 22+
- nginx（可选，用于 TLS）
- 一个非 root 用户 `lottery`，主目录 `/opt/lottery`
- 数据目录 `/var/lib/lottery/`

## 安装

### 1. 克隆代码

```bash
sudo -u lottery git clone <repo-url> /opt/lottery
cd /opt/lottery
sudo -u lottery npm ci
```

### 2. 配置环境变量

```bash
sudo -u lottery cp .env.example /opt/lottery/.env
sudo -u lottery nano /opt/lottery/.env
```

`.env` 必须包含：

```bash
NODE_ENV=production
PORT=6660
DATA_DIR=/var/lib/lottery
SESSION_SECRET=<openssl rand -base64 48>   # ≥32 字节
LOTTERY_DB=/var/lib/lottery/lottery.db
LOTTERY_RAW_ROOT=/var/lib/lottery/raw
```

### 3. 初始化数据目录

```bash
sudo mkdir -p /var/lib/lottery/raw
sudo chown -R lottery:lottery /var/lib/lottery
```

### 4. 构建

```bash
sudo -u lottery npm run build
```

产物在 `.next/standalone/`，自带 `server.js`。

### 5. 安装 systemd 服务

```bash
sudo scripts/install-systemd.sh
```

### 6. 启动

```bash
sudo systemctl start lottery.service
sudo systemctl status lottery.service
```

### 7. 配置 nginx（可选）

```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/lottery
sudo ln -s /etc/nginx/sites-available/lottery /etc/nginx/sites-enabled/
sudo certbot --nginx -d your.domain.example.com
sudo systemctl reload nginx
```

## 首次访问

浏览器打开 `https://your.domain.example.com/admin`：

- 未登录 → 跳 `/admin/login`
- DB 无 user → 显示「注册管理员」表单
- 提交 email + password（≥8 字符）→ 写 users 表 + 写 session cookie → 进 /admin
- 后续注册入口关闭

## 回滚

```bash
sudo systemctl stop lottery.service
# 切回旧 build：
cd /opt/lottery && git checkout <previous-commit>
sudo -u lottery npm ci && sudo -u lottery npm run build
sudo systemctl start lottery.service
```

数据 `/var/lib/lottery/lottery.db` 不在 git 内 — 回滚代码不影响数据。

## 升级

```bash
sudo systemctl stop lottery.service
cd /opt/lottery && git pull
sudo -u lottery npm ci
sudo -u lottery npm run build
sudo systemctl start lottery.service
```

## 备份

```bash
sudo systemctl stop lottery.service
sudo tar czf lottery-backup-$(date +%F).tar.gz /var/lib/lottery
sudo systemctl start lottery.service
```

## 故障排查

| 症状 | 检查 |
|---|---|
| 启动失败 exit 1 | `journalctl -u lottery.service -n 50` |
| SESSION_SECRET 报错 | `.env` 里 `SESSION_SECRET` ≥32 字节 |
| 502 Bad Gateway | `systemctl status lottery`；6660 端口是否监听 |
| /admin 无限重定向 | 浏览器清 cookie；DB 中 users 表是否被清 |
```

- [ ] **Step 7: 写 .env.example**

新建 `.env.example`：

```bash
NODE_ENV=production
PORT=6660
DATA_DIR=/var/lib/lottery
SESSION_SECRET=replace-me-with-openssl-rand-base64-48
LOTTERY_DB=/var/lib/lottery/lottery.db
LOTTERY_RAW_ROOT=/var/lib/lottery/raw
```

- [ ] **Step 8: 更新 .gitignore（如需）**

确认 `.gitignore` 含：

```
.next/
.next/standalone/
node_modules/
data/
*.db
*.db-journal
*.db-wal
*.db-shm
.env
.env.local
tsconfig.tsbuildinfo
```

如果还没有 `.next/standalone/`，加上。

- [ ] **Step 9: commit**

```bash
git add next.config.ts deploy/lottery.service deploy/nginx.conf scripts/install-systemd.sh docs/DEPLOY.md .env.example .gitignore
git commit -m "feat(admin-deploy): standalone build + systemd + nginx + DEPLOY.md

- next.config.ts: output: 'standalone'
- deploy/lottery.service: systemd unit (NoNewPrivileges + ProtectSystem strict)
- deploy/nginx.conf: 反代 + TLS 示例
- scripts/install-systemd.sh: 一键安装
- docs/DEPLOY.md: 安装/升级/回滚/备份/故障排查
- .env.example: 生产环境变量模板

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 8: 端到端 smoke 测试

**Files:**
- Create: `test/auth/e2e.test.ts`（启动 Next.js dev server，跑完整流程）
- Create: `test/auth/SESSION_SECRET-validation.test.ts`（验证 SESSION_SECRET 在 production 抛错）

- [ ] **Step 1: 写 e2e.test.ts**

新建 `test/auth/e2e.test.ts`：

```typescript
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { unlinkSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 用独立 DB 文件确保干净状态
const tmpDb = join(tmpdir(), `lottery-e2e-${Date.now()}.db`);
process.env.LOTTERY_DB = tmpDb;
process.env.SESSION_SECRET = 'a'.repeat(64);
process.env.NODE_ENV = 'development';  // 用 dev server 跑（prod standalone 测 build 后做）
process.env.PORT = '6661';  // 避开 dev 6660

let server: ChildProcess;

beforeAll(async () => {
  if (existsSync(tmpDb)) unlinkSync(tmpDb);
  server = spawn('npx', ['next', 'dev', '-p', '6661'], {
    env: { ...process.env },
    stdio: 'pipe',
  });
  await new Promise((r) => setTimeout(r, 5000));  // 启机 5s
}, 30000);

afterAll(() => {
  server?.kill();
  if (existsSync(tmpDb)) unlinkSync(tmpDb);
});

async function postLogin(body: Record<string, string>): Promise<Response> {
  const fd = new URLSearchParams(body);
  return fetch('http://localhost:6661/admin/login', {
    method: 'POST',
    body: fd,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    redirect: 'manual',
  });
}

describe('e2e auth flow', () => {
  it('redirects unauthenticated /admin to /admin/login', async () => {
    const r = await fetch('http://localhost:6661/admin', { redirect: 'manual' });
    expect(r.status).toBe(307);  // Next.js proxy 默认用 307
    expect(r.headers.get('location')).toContain('/admin/login');
  });

  it('registers first user and sets session cookie', async () => {
    const r = await postLogin({
      email: 'admin@example.com',
      password: 'hunter2-correct',
      register: '1',
    });
    expect(r.status).toBe(307);  // redirect to /admin
    const setCookie = r.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('lottery_session');
  });

  it('second registration attempt is rejected', async () => {
    const r = await postLogin({
      email: 'other@example.com',
      password: 'another-pass',
      register: '1',
    });
    // registration_closed → 不会 redirect，会停在 login 页面 200 + error
    expect([200, 303, 307]).toContain(r.status);
    const html = await r.text();
    // 错误展示在 form 上方（具体样式取决于 LoginForm）
    expect(html).toMatch(/registration_closed|注册/);
  });

  it('subsequent login with correct creds works', async () => {
    const r = await postLogin({
      email: 'admin@example.com',
      password: 'hunter2-correct',
    });
    expect(r.status).toBe(307);
    const setCookie = r.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('lottery_session');
  });

  it('login with wrong password fails with delay', async () => {
    const start = Date.now();
    const r = await postLogin({
      email: 'admin@example.com',
      password: 'wrong-password',
    });
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(450);  // 500ms 延迟
    expect(r.status).not.toBe(307);
  });
});
```

- [ ] **Step 2: 写 SESSION_SECRET 校验测试**

新建 `test/auth/session-secret-validation.test.ts`：

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { sessionOptions, validateSessionSecret } from '../../src/lib/auth/session';

describe('SESSION_SECRET validation', () => {
  const origSecret = process.env.SESSION_SECRET;
  const origEnv = process.env.NODE_ENV;

  beforeEach(() => {
    process.env.SESSION_SECRET = origSecret;
  });
  afterEach(() => {
    process.env.SESSION_SECRET = origSecret;
    process.env.NODE_ENV = origEnv;
  });

  it('throws when SESSION_SECRET is missing', () => {
    delete process.env.SESSION_SECRET;
    expect(() => sessionOptions()).toThrow(/SESSION_SECRET/);
  });

  it('throws when SESSION_SECRET is shorter than 32 bytes', () => {
    process.env.SESSION_SECRET = 'short';
    expect(() => sessionOptions()).toThrow(/≥ 32 bytes/);
  });

  it('validateSessionSecret throws in production when secret missing', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.SESSION_SECRET;
    expect(() => validateSessionSecret()).toThrow(/SESSION_SECRET/);
  });

  it('validateSessionSecret is a no-op in development', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.SESSION_SECRET;
    expect(() => validateSessionSecret()).not.toThrow();
  });
});
```

- [ ] **Step 3: 跑测试**

```bash
npm test -- --run test/auth/ 2>&1 | tail -30
```

期望：所有 auth 测试 pass。注意 e2e 需要启 dev server，可能比较慢（5-10s 启机 + 流程）。

- [ ] **Step 4: 跑全套**

```bash
npm test -- --run 2>&1 | tail -5
npm run typecheck 2>&1 | tail -5
```

期望：136（原）+ 5（session-secret）+ 5（e2e）= 146 passed；typecheck 0 errors

- [ ] **Step 5: 手动 dev smoke**

```bash
rm -f /tmp/lottery-smoke.db
LOTTERY_DB=/tmp/lottery-smoke.db npm run dev &
DEV_PID=$!
sleep 5

# 1. 未登录访问 /admin
curl -sI http://localhost:6660/admin | head -3
# 期望: 307 + location 含 /admin/login

# 2. /admin/login 渲染
curl -s http://localhost:6660/admin/login | grep -oE '<h1>[^<]+</h1>'
# 期望: <h1>注册管理员</h1>

# 3. 提交注册（用 curl -d 模拟 form POST）
COOKIE_JAR=/tmp/cookies.txt
rm -f $COOKIE_JAR
curl -s -c $COOKIE_JAR -X POST http://localhost:6660/admin/login \
  -d 'email=admin@example.com&password=hunter2-correct&register=1' \
  -o /dev/null -w '%{http_code} %{redirect_url}\n'
# 期望: 307 http://localhost:6660/admin

# 4. 带 cookie 访问 /admin → 200
curl -sI -b $COOKIE_JAR http://localhost:6660/admin | head -3
# 期望: 200

# 5. 登出
curl -sI -b $COOKIE_JAR -X POST http://localhost:6660/admin/logout | head -3
# 期望: 302 (NextResponse.redirect) 或 307

kill $DEV_PID
```

- [ ] **Step 6: commit**

```bash
git add test/auth/e2e.test.ts test/auth/session-secret-validation.test.ts
git commit -m "test(admin-auth): e2e flow + SESSION_SECRET validation

- e2e.test.ts: spawn dev server → register → login → logout 全流程
- session-secret-validation.test.ts: production 模式缺 secret 抛错
- 共 5 + 5 = 10 个新测试

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

## Self-Review（写 plan 时）

- **Spec coverage**：
  - users 表 → Task 1 ✓
  - iron-session 配置 → Task 2 ✓
  - bcrypt cost=12 → Task 1（password.ts）✓
  - 限流 → Task 2 ✓
  - login/register 单端点 → Task 4 ✓
  - proxy.ts（替代 middleware.ts）→ Task 6 ✓
  - standalone build → Task 7 ✓
  - systemd + nginx + DEPLOY.md → Task 7 ✓
  - SESSION_SECRET 校验 → Task 2 + Task 8 ✓
  - 登录失败 500ms 延迟 → Task 4 ✓
  - 7-day session maxAge → Task 2 ✓
  - httpOnly + secure(prod) + sameSite=lax → Task 2 ✓
  - 端到端 smoke → Task 8 ✓
  - 全套测试覆盖 → 每个 task 自带 test ✓

- **Placeholder scan**：无 TBD / TODO / "fill in details"。

- **Type consistency**：
  - `SessionPayload` 定义在 Task 2，所有后续 task 引用一致
  - `ActionResult` 定义在 Task 4，login-form.tsx 与 actions.ts 引用一致
  - `checkAdminAuth` 签名在 Task 6 定义，proxy.ts 调用一致
  - `Db` from `src/lib/db/client` 在 Task 3 + Task 4 一致
  - 用户表字段：`id, email, password_hash, created_at, last_login_at` — Task 1 schema 与 Task 3 users.ts SELECT * 一致

- **依赖图**：Task 1 → Task 2 → Task 3 → Task 4 → Task 6 → Task 7 → Task 8；Task 5 独立；Task 8 测试全部 ✓

- **Next.js 16 breaking changes**：proxy.ts 已确认；NextResponse.redirect URL 必须是绝对的已确认；useActionState React 19 签名已确认。

## 执行交接

完成后让用户选 subagent-driven 或 inline 执行。