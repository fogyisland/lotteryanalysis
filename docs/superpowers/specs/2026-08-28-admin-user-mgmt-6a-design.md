# 6A 后台用户管理 (User/Role Management) — Design Spec

> **For agentic workers:** This is the design spec. Implementation will be planned separately in `docs/superpowers/plans/2026-08-28-admin-user-mgmt-6a.md`.

**Goal:** 在 `/admin` 域下交付完整 RBAC 用户管理 — admin / operator / viewer 三角色 + 用户 CRUD + 密码重置 + 强制登出 + 登录审计 + 用户管理审计；为后续 5B (公共用户系统) 提供基础。

**Architecture:** 复用现有 iron-session 认证骨架；`users` 表加 7 列、新增 `login_attempts` + `audit_log` 两张表；不引入新 UI 库，复用 5A design tokens；所有 admin 子路由走 RSC + server actions 模式；权限校验通过 `requireRole()` helper 强制。

**Tech Stack:** Next.js 16.3.0 App Router · TypeScript · MySQL (mysql2) · iron-session (现有) · 5A design tokens (玄黑+金+琅) · vitest

## Global Constraints

- 中文 UI（与 5A 一致）
- 不引入新依赖（vitest / mysql2 / iron-session 已存在）
- `noUncheckedIndexedAccess: true` — 索引访问后必加 `!`
- 复用 5A tokens，admin UI 跟随 dark 主题
- 不修改 MySQL schema 之外的现有功能（Dashboard / Recent jobs / Settings / Job logs 保持不变）
- 第一个 admin 通过 backfill SQL 从现有用户升级（按 created_at 最早）；不允许 admin 角色被降级为非 admin（最后 admin 保护）
- 所有用户管理操作必须写 `audit_log`（actor_id / action / target / payload_json / ip）

---

## 1. 角色矩阵 (RBAC)

| 操作 | admin | operator | viewer | 备注 |
|---|---|---|---|---|
| 查看用户列表 / 自己 profile | ✓ | ✓ | ✓ | |
| 创建用户 | ✓ | ✗ | ✗ | |
| 编辑用户（角色 / 启用 / 禁用） | ✓ | ✗ | ✗ | |
| 删除用户 | ✓ | ✗ | ✗ | 最后一个 admin 不可删 |
| 重置他人密码 | ✓ | ✗ | ✗ | admin 自己密码走 changeOwnPassword |
| 强制登出（他人） | ✓ | ✗ | ✗ | admin 自己不可强制自己 |
| 改自己密码 | ✓ | ✓ | ✓ | |
| 触发采集 / 取消 / 回滚 | ✓ | ✓ | ✗ | 现有 actions 加 requireRole |
| 改 settings | ✓ | ✓ | ✗ | |
| 查看 audit log | ✓ | ✗ | ✗ | |

权限矩阵在所有 server actions 顶部用 `requireRole('xxx')` 强制；前端按钮按角色显隐。

---

## 2. 数据模型

### 2.1 修改 `users` 表（加 7 列 + 2 索引）

```sql
ALTER TABLE users
  ADD COLUMN role ENUM('admin','operator','viewer') NOT NULL DEFAULT 'viewer',
  ADD COLUMN disabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN last_login_at DATETIME NULL,
  ADD COLUMN last_login_ip VARCHAR(45) NULL,
  ADD COLUMN password_reset_required BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN created_by INT NULL,
  ADD COLUMN sessions_invalidated_at DATETIME NULL;
CREATE INDEX idx_users_role ON users(role);
CREATE INDEX idx_users_disabled ON users(disabled);
```

`created_by` 是创建者（FK to users.id，无 ON DELETE 约束 — admin 删用户不级联清理 created_by，留 NULL）。

### 2.2 新建 `login_attempts` 表

```sql
CREATE TABLE IF NOT EXISTS login_attempts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NULL,
  email VARCHAR(255) NOT NULL,
  ip VARCHAR(45) NOT NULL,
  user_agent VARCHAR(255) NULL,
  success BOOLEAN NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_attempts_user (user_id, created_at),
  INDEX idx_attempts_email (email, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

保留 90 天滚动清理（`scripts/cleanup-login-attempts.ts` + `npm run jobs:cleanup-login-attempts`）。

### 2.3 新建 `audit_log` 表

```sql
CREATE TABLE IF NOT EXISTS audit_log (
  id INT AUTO_INCREMENT PRIMARY KEY,
  actor_id INT NOT NULL,
  action VARCHAR(64) NOT NULL,
  target_type VARCHAR(32) NULL,
  target_id VARCHAR(64) NULL,
  payload_json JSON NULL,
  ip VARCHAR(45) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_actor (actor_id, created_at),
  INDEX idx_audit_target (target_type, target_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

仅写关键动作（不写每一次 read），payload_json 只存变更前/后的 diff（角色变更、密码重置、强制登出、用户 CRUD）。

---

## 3. 强制登出机制

**不建新表，零额外存储。** 在 `users.sessions_invalidated_at` 列：

- 强制登出 = `UPDATE users SET sessions_invalidated_at = NOW() WHERE id = ?`
- `getSession()` 流程：读 cookie → 拿 `session.createdAt` → 查 `users.sessions_invalidated_at` → 若 `invalidated_at > createdAt` → 销毁 cookie + 返回 undefined

代价 = 每次请求多一次轻量 SELECT（`SELECT sessions_invalidated_at FROM users WHERE id = ?`），可接受（admin 域用户量小）。

---

## 4. Library API Surface

### 4.1 `src/lib/auth/users.ts` (extend)

```ts
export type UserRole = 'admin' | 'operator' | 'viewer';
export const ROLE_HIERARCHY: Record<UserRole, number> = { admin: 3, operator: 2, viewer: 1 };

export interface UserRow {
  id: number;
  email: string;
  role: UserRole;
  disabled: boolean;
  lastLoginAt: string | null;
  lastLoginIp: string | null;
  passwordResetRequired: boolean;
  createdAt: string;
  createdBy: number | null;
  sessionsInvalidatedAt: string | null;
}

// 现有函数保留：countUsers / registerUser / signInUser
// 新增：
export async function listUsers(db: Db): Promise<UserRow[]>;
export async function getUser(db: Db, id: number): Promise<UserRow | null>;
export async function getUserByEmail(db: Db, email: string): Promise<UserRow | null>;
export async function createUser(db: Db, opts: {email: string; password: string; role: UserRole; createdBy: number}): Promise<UserRow>;
export async function updateUserRole(db: Db, id: number, role: UserRole, actorId: number, ip: string): Promise<void>;
export async function setUserDisabled(db: Db, id: number, disabled: boolean, actorId: number, ip: string): Promise<void>;
export async function resetUserPassword(db: Db, id: number, actorId: number, ip: string): Promise<{ tempPassword: string }>;
export async function deleteUser(db: Db, id: number, actorId: number, ip: string): Promise<void>;
export async function changeOwnPassword(db: Db, id: number, oldPw: string, newPw: string): Promise<void>;
export async function forceLogoutUser(db: Db, id: number, actorId: number, ip: string): Promise<void>;
export async function updateUserAfterLogin(db: Db, id: number, ip: string): Promise<void>;
export async function countAdmins(db: Db): Promise<number>;  // 防删最后 admin
```

`resetUserPassword` 生成 16 字节随机密码（crypto.randomBytes），bcrypt 哈希入库，明文仅在 server action 返回时暴露一次。

### 4.2 `src/lib/auth/audit.ts` (new)

```ts
export interface AuditEntry {
  id: number;
  actorId: number;
  actorEmail: string;  // join users
  action: string;
  targetType: string | null;
  targetId: string | null;
  payloadJson: unknown;
  ip: string | null;
  createdAt: string;
}

export async function writeAudit(db: Db, entry: {
  actorId: number;
  action: string;
  targetType?: string;
  targetId?: string;
  payload?: unknown;
  ip?: string;
}): Promise<void>;

export async function listAudit(db: Db, opts?: {
  actorId?: number;
  action?: string;
  targetType?: string;
  targetId?: string;
  limit?: number;
}): Promise<AuditEntry[]>;
```

### 4.3 `src/lib/auth/login-attempts.ts` (new)

```ts
export interface LoginAttempt {
  id: number;
  userId: number | null;
  email: string;
  ip: string;
  userAgent: string | null;
  success: boolean;
  createdAt: string;
}

export async function recordLoginAttempt(db: Db, opts: {
  email: string; ip: string; userAgent: string | null;
  success: boolean; userId: number | null;
}): Promise<void>;

export async function listLoginAttempts(db: Db, opts?: {
  userId?: number; limit?: number;
}): Promise<LoginAttempt[]>;
```

### 4.4 `src/lib/auth/session.ts` (extend)

```ts
// 现有 getSession / createSession / destroySession / requireSession / sessionOptions / validateSessionSecret
// 新增：

import { ROLE_HIERARCHY, type UserRole } from './users';

export async function requireRole(minRole: UserRole): Promise<SessionPayload> {
  const session = await requireSession();
  if (ROLE_HIERARCHY[session.role] < ROLE_HIERARCHY[minRole]) {
    throw new ForbiddenError(`requires ${minRole}, have ${session.role}`);
  }
  return session;
}

// 修改 getSession：读 cookie → DB 校验 sessions_invalidated_at → 是则 destroySession + return undefined
```

`getSession()` 现在会查 DB，所以 `app/admin/(authed)/layout.tsx` 顶部不能继续用缓存 session。`requireRole()` 内已经处理。

---

## 5. Server Actions

### 5.1 `app/admin/(authed)/users/actions.ts` (new)

```ts
'use server';
// 统一响应：Result<T> = { ok: true; data: T } | { ok: false; error: ErrorCode }
// 错误码 union:
// 'no_session' | 'forbidden' | 'not_found'
// | 'cannot_target_self' | 'last_admin' | 'invalid_email'
// | 'weak_password' | 'email_in_use' | 'wrong_old_password' | 'unknown'

export async function createUserAction(input: {email: string; password: string; role: UserRole}): Promise<Result<UserRow>>;
export async function updateRoleAction(userId: number, role: UserRole): Promise<Result>;
export async function disableUserAction(userId: number): Promise<Result>;
export async function enableUserAction(userId: number): Promise<Result>;
export async function resetPasswordAction(userId: number): Promise<Result<{tempPassword: string}>>;
export async function deleteUserAction(userId: number): Promise<Result>;
export async function forceLogoutAction(userId: number): Promise<Result>;
export async function changeOwnPasswordAction(input: {oldPassword: string; newPassword: string}): Promise<Result>;
```

所有 action 顶部：
```ts
const session = await requireRole('admin');
const ip = (await headers()).get('x-forwarded-for') ?? 'unknown';
```

### 5.2 `app/admin/(authed)/sessions/actions.ts` (new)

```ts
export async function forceLogoutAction(userId: number): Promise<Result>;
// 注意与 users/actions.ts 重名 — 实际合并到 users/actions.ts（仅 admin-only force-logout 入口）
```

### 5.3 `app/admin/(authed)/actions.ts` (existing — extend)

每个现有 action 顶部加 `requireRole(...)`：
- `triggerCollectAction` / `triggerCollectAllAction` → `requireRole('operator')`
- `cancelJobAction` / `rollbackJobAction` → `requireRole('operator')`

### 5.4 `app/admin/login/actions.ts` (existing — modify)

```ts
export async function loginAction(email, password): Promise<LoginResult> {
  const ip = headers().get('x-forwarded-for') ?? 'unknown';
  const ua = headers().get('user-agent') ?? null;
  const user = await signInUser(db, email, password);
  if (!user) {
    await recordLoginAttempt(db, {email, ip, userAgent: ua, success: false, userId: null});
    return { ok: false, error: 'invalid_credentials' };
  }
  if (user.disabled) {
    await recordLoginAttempt(db, {email, ip, userAgent: ua, success: false, userId: user.id});
    return { ok: false, error: 'disabled' };
  }
  await createSession({userId: user.id, role: user.role});
  await recordLoginAttempt(db, {email, ip, userAgent: ua, success: true, userId: user.id});
  await updateUserAfterLogin(db, user.id, ip);
  redirect('/admin');
}
```

### 5.5 `app/admin/(authed)/settings/actions.ts` (existing — extend)

顶部加 `requireRole('operator')`。

---

## 6. UI 路由与组件

### 6.1 `/admin/users`

**`page.tsx`** (RSC)：
- `await requireRole('admin')`
- 并发取 `listUsers` + `listAudit(db, {limit: 50})`
- 渲染 `UsersTable` + 「+ 新建用户」按钮 → 触发 `UserForm` 模态

**`UsersTable.tsx`** (client)：
- 列：邮箱 / 角色 Badge / 状态 Badge / 最后登录 / 创建时间 / 操作
- 操作按钮：编辑（角色下拉 inline 编辑）/ 重置密码 / 启用·禁用 / 删除
- 每行 disable 「自己」的所有操作（除改自己密码 — 跳独立页面）
- 失败 inline 错误条（用现有 `action-error-messages.ts` 模式扩展）

**`UserForm.tsx`** (client)：
- 字段：邮箱 / 初始密码（可手填或点「生成 16 字节随机」）/ 角色下拉
- 提交 `createUserAction`
- 创建成功 → 关闭模态 + 提示「请通过安全渠道发送初始密码给用户（标记 password_reset_required=true，下次登录强制改）」

**`ResetPasswordModal.tsx`** (client)：
- 显示 server 返回的明文 tempPassword + 「复制」按钮 + 「已发送，下一步」
- 显示一次即关闭（不缓存）

### 6.2 `/admin/sessions`

**`page.tsx`** (RSC)：
- `await requireRole('admin')`
- 取 `listUsers` 按 `lastLoginAt DESC`
- 渲染表格：邮箱 / 最后登录时间 / 最后 IP / UA 截断 / 操作（强制登出）
- ⚠️ **简化告知**：页面顶部一句灰色提示「Session 列表 = 用户活跃度列表；iron-session cookie 不在服务端可枚举。如需完整 session 审计见 /admin/audit」

### 6.3 `/admin/audit`

**`page.tsx`** (RSC)：
- `await requireRole('admin')`
- 并发取 `listAudit`（默认 limit=100）+ 全部用户 map（join 显示 actor email）
- 渲染表格：时间 / actor / action / target / IP / payload 摘要
- 顶部过滤表单：actor 下拉 / action 下拉 / target 类型下拉

### 6.4 `/admin/profile` (new — change own password)

**`page.tsx`** (RSC)：
- `await requireRole('viewer')`
- 取 `getUser(db, session.userId)` 显示当前 profile + 改密码表单

**`ChangePasswordForm.tsx`** (client)：
- 字段：旧密码 / 新密码 / 确认新密码
- 提交 `changeOwnPasswordAction`
- 成功 → 提示「下次登录生效」（session cookie 不需清）

### 6.5 现有页面 RBAC 加固

- `app/admin/(authed)/page.tsx`：顶部加 `await requireRole('viewer')`（已是 authed）
- `app/admin/(authed)/settings/page.tsx`：加 `await requireRole('operator')`
- `RecentJobs` 客户端组件：`viewer` 不显示「取消」「回滚」按钮
- `CollectControls` 客户端组件：`viewer` 不渲染「全量重跑」按钮
- `AdminTable` 客户端组件：`viewer` 不渲染每行的 `CollectRowButton`

---

## 7. 错误处理（i18n）

扩展 `app/admin/(authed)/action-error-messages.ts`：

```ts
const COLLECT_ERROR_MESSAGES: Record<CollectError, string> = {
  no_session: '未登录',
  forbidden: '权限不足',
  not_found: '用户不存在',
  cannot_target_self: '不能对自己执行此操作',
  last_admin: '至少保留一个管理员账户',
  invalid_email: '邮箱格式不正确',
  weak_password: '密码至少 8 位',
  email_in_use: '邮箱已被使用',
  wrong_old_password: '旧密码错误',
  unknown: '未知错误，请重试',
};
```

UI 通过 `collectErrorMessage(err)` 映射。

---

## 8. RBAC enforcement 矩阵落地

| 路径 | RSC 顶部 | Client 按钮显隐 |
|---|---|---|
| `/admin` | requireRole('viewer') | viewer: 隐藏采集/取消/回滚按钮 |
| `/admin/settings` | requireRole('operator') | (无额外按钮) |
| `/admin/users` | requireRole('admin') | viewer/operator 重定向到 `/admin` |
| `/admin/sessions` | requireRole('admin') | 同上 |
| `/admin/audit` | requireRole('admin') | 同上 |
| `/admin/profile` | requireRole('viewer') | 所有角色可见 |

**RSC 守卫是真理**；Client 按钮显隐只是 UX 优化（防误操作），不能替代服务端校验。

---

## 9. 文件结构

```
docs/DEPLOY.md                                  ← 修改：新增 6A 部署说明
docs/superpowers/specs/2026-08-28-admin-user-mgmt-6a-design.md   ← 本文件
docs/superpowers/plans/2026-08-28-admin-user-mgmt-6a.md          ← 实现 plan (writing-plans 产出)

src/lib/auth/
  users.ts                ← extend: UserRole + 9 个新函数
  audit.ts                ← new
  login-attempts.ts       ← new
  session.ts              ← extend: requireRole + getSession 校验 invalidated
  errors.ts               ← extend: ForbiddenError

src/lib/db/
  schema-mysql.ts         ← modify: users 表加 7 列 + 2 索引 + 新建 login_attempts + audit_log
  migrations/
    006-aa-user-mgmt.sql  ← new: 幂等迁移脚本
    run-006.ts            ← new: 跑迁移的脚本

scripts/
  cleanup-login-attempts.ts  ← new: 删除 > 90 天的 login_attempts

app/admin/(authed)/
  layout.tsx              ← 修改：requireRole('viewer')
  page.tsx                ← 修改：requireRole('viewer')
  settings/page.tsx       ← 修改：requireRole('operator')
  settings/actions.ts     ← 修改：requireRole('operator')
  actions.ts              ← 修改：trigger/cancel/rollback → requireRole('operator')
  users/
    page.tsx              ← new
    actions.ts            ← new
    UsersTable.tsx        ← new
    UserForm.tsx          ← new
    ResetPasswordModal.tsx ← new
  sessions/
    page.tsx              ← new
  audit/
    page.tsx              ← new
  profile/
    page.tsx              ← new
    ChangePasswordForm.tsx ← new
  action-error-messages.ts ← modify: 新增 8 个错误码 i18n

app/admin/login/
  actions.ts              ← modify: 记录 login_attempt + 检查 disabled

package.json              ← modify: 加 "migrate:006" + "jobs:cleanup-login-attempts"

test/auth/
  users.test.ts           ← extend: 现有 + 新增 8 个 case
  audit.test.ts           ← new: writeAudit + listAudit 过滤
  login-attempts.test.ts  ← new: 成功/失败登录记录
  session-rbac.test.ts    ← new: requireRole 拒绝越权
  force-logout.test.ts    ← new: 强制登出后 getSession 返 undefined

test/admin/
  users-page.test.ts      ← new: RSC 渲染 + RBAC 拦截
  users-actions.test.ts   ← new: 8 个 action 全部 case
  audit-page.test.ts      ← new
```

---

## 10. 任务分解（9 task，预估 ~45 文件 / ~2500 行）

| Task | 内容 | 复杂度 | 模型 |
|---|---|---|---|
| 1 | schema 迁移 + users/audit/login_attempts + 幂等迁移脚本 + migrate:006 | 中 | Sonnet |
| 2 | lib/auth/users.ts 9 个新函数 + 单测 | 中 | Sonnet |
| 3 | lib/auth/audit.ts + lib/auth/login-attempts.ts + 单测 | 小 | Sonnet |
| 4 | session.ts 修改 + requireRole + login/actions.ts 改动 + 单测 | 中 | Sonnet |
| 5 | server actions (users/actions.ts + sessions/actions.ts) + error i18n | 中 | Sonnet |
| 6 | UI 组件 (users/page + UsersTable + UserForm + ResetPasswordModal) | 中 | Sonnet |
| 7 | UI 组件 (sessions/page + audit/page + profile/page + ChangePasswordForm) | 小 | Sonnet |
| 8 | RBAC 中间件（layout/page 加固 + 客户端按钮显隐）+ 现有 actions 加固 | 中 | Sonnet |
| 9 | 集成测试 + DEPLOY.md + cleanup-login-attempts + commit + tag | 小 | Sonnet |

每 task 走标准 implementer → reviewer → fix loop（与 5A 同样）。

---

## 11. 测试策略

- **单元**（vitest）：5 个 test/auth/*.test.ts（tasks 2-4 产出）
- **集成**（vitest）：3 个 test/admin/*.test.ts（task 9 产出）
- **E2E**：不引入。curl + dev server 手动验证（与 5A 同样模式）
- 现有 271 个测试不能回归（baseline 保持）

---

## 12. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 现有 admin 用户被默认 viewer 锁死 | Backfill SQL 升级最早 created_at 用户为 admin |
| `password_reset_required` 字段忘记清，用户卡住 | 用户改完密码服务端自动清；profile 页面大 banner 提醒 |
| 强制登出 race（用户已在请求中） | 每次请求都校验 invalidated_at，atomic SQL UPDATE |
| audit_log 涨太快 | 仅写关键动作（CRUD + 角色变更 + 密码重置 + 强制登出） |
| login_attempts 涨太快 | 月度清理（npm run jobs:cleanup-login-attempts） |
| iron-session role 缓存 vs DB 实际 role | `requireRole` 始终查 DB（角色变更后下次请求生效，无需清 cookie） |
| viewer 误触发采集 | triggerCollectAction 顶部 `requireRole('operator')` |
| 唯一 admin 误删 | `deleteUserAction` 检 `countAdmins(db) > 1` 才允许 |
| 6A 与 5B (公共用户系统) schema 冲突 | 6A 仅改 admin `users` 表；5B 后续可新建 `public_users` 表或加 role='public' 枚举 |

---

## 13. Out of Scope (6A 明确不做)

- 2FA / TOTP（成本高）
- 邮件通知（无 SMTP）
- Org / 多租户
- 公共用户自助注册（5B 负责）
- API Key 管理（5C/6G）
- 完整 session 列表（仅 user 活跃度 + 强制登出）
- Audit log 全文搜索 / CSV 导出（v1 LIKE 过滤即可）
- 暗色模式切换（admin 跟随 marketing dark 主题）

---

## 14. Verification

| Check | 期望 |
|---|---|
| `npm run migrate:006` | 幂等成功（首次 + 重跑都成功） |
| `npm run typecheck` | 0 errors |
| `npm test` | 271 个老测试全过 + 5 个新 test/auth/*.test.ts + 3 个新 test/admin/*.test.ts 全过 |
| `npm run build` | 0 errors，0 新 warnings |
| Curl `/admin/login` POST (admin 凭据) | 302 → /admin |
| Curl `/admin/users` (admin cookie) | 200 + 用户列表 |
| Curl `/admin/users` (viewer cookie) | 302 → /admin |
| Curl `/admin/users` (无 cookie) | 302 → /admin/login |
| 创建用户 → 重置密码 → 该用户登录 → 强制改密 → 流程闭环 | 全成功 |
| audit log 显示：user.create / user.role_change / session.force_logout / user.password_reset 全部记录 | ✓ |

---

## 15. References

- 现有 auth 骨架：`src/lib/auth/{users,session,password}.ts`、`app/admin/login/actions.ts`
- 现有 admin RBAC 占位：所有 admin 页面目前视为同等权限（无 role 概念）
- 5A design tokens：`app/globals.css`（admin 也复用）
- Schema 当前：`src/lib/db/schema-mysql.ts`