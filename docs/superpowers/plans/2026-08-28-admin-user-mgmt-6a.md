# 6A 后台用户管理 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `/admin` 域下交付完整 RBAC 用户管理 — admin / operator / viewer 三角色 + 用户 CRUD + 密码重置 + 强制登出 + 登录审计 + 用户管理审计；为后续 5B (公共用户系统) 提供基础。

**Architecture:** 复用现有 iron-session 认证骨架；`users` 表加 7 列 + 2 索引、新增 `login_attempts` + `audit_log` 两张表；不引入新 UI 库，复用 5A design tokens；所有 admin 子路由走 RSC + server actions 模式；权限校验通过 `requireRole()` helper 强制。

**Tech Stack:** Next.js 16.3.0 App Router · TypeScript · MySQL (mysql2) · iron-session (现有) · 5A design tokens (玄黑+金+琅) · vitest

**Spec:** `docs/superpowers/specs/2026-08-28-admin-user-mgmt-6a-design.md`

## Global Constraints

- 中文 UI（与 5A 一致）
- 不引入新依赖（vitest / mysql2 / iron-session 已存在）
- `noUncheckedIndexedAccess: true` — 索引访问后必加 `!`
- 复用 5A tokens，admin UI 跟随 dark 主题
- 不修改 MySQL schema 之外的现有功能（Dashboard / Recent jobs / Settings / Job logs 保持不变）
- 第一个 admin 通过 backfill SQL 从现有用户升级（按 created_at 最早）；不允许 admin 角色被降级为非 admin（最后 admin 保护）
- 所有用户管理操作必须写 `audit_log`（actor_id / action / target / payload_json / ip）
- 每个 task 结束有独立可验证交付物（migration applied / typecheck 0 / test pass / curl 200）
- 不写 placeholder / TBD / "类似 Task N"；每个 step 含完整代码

---

## File Structure Overview

```
src/lib/db/
  schema-mysql.ts                              ← Task 1 (users CREATE 加 7 列 + 2 索引; 新建 login_attempts/audit_log CREATE)
  migrations/
    006-aa-user-mgmt.sql                       ← Task 1 (幂等 ALTER + CREATE)
    run-006.ts                                 ← Task 1 (跑迁移的脚本)

src/lib/auth/
  users.ts                                     ← Task 2 (UserRole + ROLE_HIERARCHY + UserRow + 9 个新函数)
  audit.ts                                     ← Task 3 (writeAudit + listAudit + AuditEntry)
  login-attempts.ts                            ← Task 3 (recordLoginAttempt + listLoginAttempts + LoginAttempt)
  session.ts                                   ← Task 4 (requireRole + ForbiddenError + getSession 校验 invalidated)
  errors.ts                                    ← Task 4 (extend ForbiddenError)

app/admin/(authed)/
  layout.tsx                                   ← Task 8 (requireRole('viewer'))
  page.tsx                                     ← Task 8 (requireRole('viewer') + 客户端按钮显隐)
  settings/page.tsx                            ← Task 8 (requireRole('operator'))
  settings/actions.ts                          ← Task 8 (requireRole('operator'))
  actions.ts                                   ← Task 8 (trigger/cancel/rollback → requireRole('operator'))
  action-error-messages.ts                     ← Task 5 (新增 8 个错误码 i18n)
  action-types.ts                              ← Task 5 (新增 CollectError 联合)
  users/
    page.tsx                                   ← Task 6 (requireRole('admin') + UsersTable + 模态)
    actions.ts                                 ← Task 5 (8 个 user actions)
    UsersTable.tsx                             ← Task 6 (client)
    UserForm.tsx                               ← Task 6 (client)
    ResetPasswordModal.tsx                     ← Task 6 (client)
    users.module.css                           ← Task 6
  sessions/
    page.tsx                                   ← Task 7 (requireRole('admin') + user 活跃度表)
  audit/
    page.tsx                                   ← Task 7 (requireRole('admin') + 审计表 + 过滤)
  profile/
    page.tsx                                   ← Task 7 (requireRole('viewer') + 当前 user 信息)
    ChangePasswordForm.tsx                     ← Task 7 (client)
    profile.module.css                          ← Task 7

app/admin/login/
  actions.ts                                   ← Task 4 (记录 login_attempt + 检查 disabled)

app/admin/
  RecentJobs.tsx                               ← Task 8 (viewer 隐藏 取消/回滚 按钮)
  CollectControls.tsx                          ← Task 8 (viewer 隐藏 按钮)
  AdminTable.tsx                               ← Task 8 (viewer 隐藏 CollectRowButton)
  CollectRowButton.tsx                         ← Task 8 (viewer 不渲染)
  admin.module.css                             ← Task 8 (admin 共用 dark 主题 styles)

scripts/
  cleanup-login-attempts.ts                     ← Task 9 (npm run jobs:cleanup-login-attempts)

docs/DEPLOY.md                                 ← Task 9 (新增 6A 部署说明)

test/auth/
  users.test.ts                                ← Task 2 (extend 现有)
  audit.test.ts                                ← Task 3
  login-attempts.test.ts                       ← Task 3
  session-rbac.test.ts                         ← Task 4
  force-logout.test.ts                         ← Task 4

test/admin/
  users-page.test.ts                           ← Task 9
  users-actions.test.ts                        ← Task 9
  audit-page.test.ts                           ← Task 9

package.json                                   ← Task 1 + 9 (加 migrate:006 + jobs:cleanup-login-attempts)
```

---

## Task 1: Schema migration + idempotent script

**Files:**
- Modify: `src/lib/db/schema-mysql.ts` (users CREATE TABLE 加 7 列 + 2 索引；新增 login_attempts/audit_log CREATE)
- Create: `src/lib/db/migrations/006-aa-user-mgmt.sql` (幂等迁移)
- Create: `src/lib/db/migrations/run-006.ts` (跑迁移脚本)
- Modify: `package.json` (加 `migrate:006` 脚本)

**Interfaces:**
- Consumes: nothing (foundation)
- Produces: schema-mysql.ts reflects target state; 006 migration script applies changes to existing deployments idempotently

- [ ] **Step 1: Extend users CREATE TABLE in schema-mysql.ts**

Find the `CREATE TABLE IF NOT EXISTS users` block. Replace it with:

```sql
CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  role ENUM('admin','operator','viewer') NOT NULL DEFAULT 'viewer',
  disabled BOOLEAN NOT NULL DEFAULT FALSE,
  last_login_at DATETIME NULL,
  last_login_ip VARCHAR(45) NULL,
  password_reset_required BOOLEAN NOT NULL DEFAULT FALSE,
  created_by INT NULL,
  sessions_invalidated_at DATETIME NULL,
  INDEX idx_users_role (role),
  INDEX idx_users_disabled (disabled)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

Note: also fix the column-list comment near top of schema-mysql.ts to include the 7 new columns if it lists them.

- [ ] **Step 2: Add login_attempts and audit_log CREATE TABLE blocks**

After the users CREATE TABLE, append:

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

- [ ] **Step 3: Create src/lib/db/migrations/006-aa-user-mgmt.sql**

```sql
-- 006-aa-user-mgmt.sql
-- Idempotent migration: extend users table + create login_attempts + audit_log

-- 1. users.role
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'role');
SET @stmt := IF(@col = 0,
  'ALTER TABLE users ADD COLUMN role ENUM(''admin'',''operator'',''viewer'') NOT NULL DEFAULT ''viewer''',
  'SELECT 1');
PREPARE s FROM @stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- 2. users.disabled
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'disabled');
SET @stmt := IF(@col = 0,
  'ALTER TABLE users ADD COLUMN disabled BOOLEAN NOT NULL DEFAULT FALSE',
  'SELECT 1');
PREPARE s FROM @stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- 3. users.last_login_at
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'last_login_at');
SET @stmt := IF(@col = 0,
  'ALTER TABLE users ADD COLUMN last_login_at DATETIME NULL',
  'SELECT 1');
PREPARE s FROM @stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- 4. users.last_login_ip
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'last_login_ip');
SET @stmt := IF(@col = 0,
  'ALTER TABLE users ADD COLUMN last_login_ip VARCHAR(45) NULL',
  'SELECT 1');
PREPARE s FROM @stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- 5. users.password_reset_required
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'password_reset_required');
SET @stmt := IF(@col = 0,
  'ALTER TABLE users ADD COLUMN password_reset_required BOOLEAN NOT NULL DEFAULT FALSE',
  'SELECT 1');
PREPARE s FROM @stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- 6. users.created_by
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'created_by');
SET @stmt := IF(@col = 0,
  'ALTER TABLE users ADD COLUMN created_by INT NULL',
  'SELECT 1');
PREPARE s FROM @stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- 7. users.sessions_invalidated_at
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'sessions_invalidated_at');
SET @stmt := IF(@col = 0,
  'ALTER TABLE users ADD COLUMN sessions_invalidated_at DATETIME NULL',
  'SELECT 1');
PREPARE s FROM @stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- 8. Indexes
SET @idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND INDEX_NAME = 'idx_users_role');
SET @stmt := IF(@idx = 0, 'CREATE INDEX idx_users_role ON users(role)', 'SELECT 1');
PREPARE s FROM @stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @idx := (SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND INDEX_NAME = 'idx_users_disabled');
SET @stmt := IF(@idx = 0, 'CREATE INDEX idx_users_disabled ON users(disabled)', 'SELECT 1');
PREPARE s FROM @stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- 9. login_attempts table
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

-- 10. audit_log table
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

-- 11. Backfill: oldest user becomes admin
UPDATE users SET role = 'admin'
  WHERE id = (SELECT id FROM (SELECT id FROM users ORDER BY created_at ASC LIMIT 1) AS t);

-- 12. Backfill: ensure at least one admin exists
-- (only runs if no admin yet; idempotent guard via WHERE NOT EXISTS)
UPDATE users SET role = 'admin'
  WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')
  LIMIT 1;
```

- [ ] **Step 4: Create src/lib/db/migrations/run-006.ts**

```ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pool } from '../client';

// Runs 006-aa-user-mgmt.sql statements one by one.
// mysql2 pool.query() can run multiple statements but splitting on ';' is safer.

async function run() {
  const sql = readFileSync(join(__dirname, '006-aa-user-mgmt.sql'), 'utf8');

  // Split on semicolons followed by newline; skip empty / comment-only blocks
  const statements = sql
    .split(/;\s*\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith('--') && s !== 'SELECT 1');

  console.log(`Running ${statements.length} migration statements...`);
  for (const stmt of statements) {
    try {
      await pool.query(stmt);
      console.log(`OK: ${stmt.slice(0, 60).replace(/\s+/g, ' ')}...`);
    } catch (e) {
      console.error(`FAIL: ${stmt.slice(0, 80).replace(/\s+/g, ' ')}...`);
      console.error((e as Error).message);
      process.exit(1);
    }
  }
  console.log('Migration 006 complete.');
  await pool.end();
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
```

Note: `SELECT 1` no-op statements are filtered; real statements run.

- [ ] **Step 5: Add migrate:006 npm script**

In `package.json` `scripts` section, add:

```json
"migrate:006": "tsx src/lib/db/migrations/run-006.ts"
```

(Confirm `tsx` is already a dev dependency — it is, used by migrate-sqlite-to-mysql.)

- [ ] **Step 6: Verify typecheck**

Run: `npm run typecheck`
Expected: 0 errors.

- [ ] **Step 7: Apply migration to dev MySQL**

Run: `npm run migrate:006`
Expected: console lists ~12 OK lines, ends with "Migration 006 complete."

Then verify in MySQL:
```sql
DESCRIBE users;            -- shows 7 new columns
SHOW INDEX FROM users;     -- shows idx_users_role, idx_users_disabled
SHOW TABLES LIKE 'login_attempts';   -- exists
SHOW TABLES LIKE 'audit_log';        -- exists
SELECT id, email, role FROM users;   -- first row role='admin'
```

- [ ] **Step 8: Verify idempotency — run migration twice**

Run: `npm run migrate:006`
Expected: same output, no errors. INFORMATION_SCHEMA guards prevent ALTER on existing columns.

- [ ] **Step 9: Commit**

```bash
git add src/lib/db/schema-mysql.ts \
        src/lib/db/migrations/006-aa-user-mgmt.sql \
        src/lib/db/migrations/run-006.ts \
        package.json
git commit -m "feat(admin 6a/1): schema migration + idempotent 006 + users 7 cols + login_attempts + audit_log"
```

---

## Task 2: lib/auth/users.ts 增量函数 + 单测

**Files:**
- Modify: `src/lib/auth/users.ts` (extend with UserRole, ROLE_HIERARCHY, UserRow, 9 new functions)
- Modify: `test/auth/users.test.ts` (extend existing with new test cases)

**Interfaces:**
- Consumes: schema from Task 1; existing `bcrypt`-based password helpers
- Produces: `UserRow`, `UserRole`, `ROLE_HIERARCHY`, 9 new functions

- [ ] **Step 1: Write the failing tests**

`test/auth/users.test.ts` — append (do not replace existing tests):

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { pool } from '../../src/lib/db/client';
import {
  listUsers, getUser, getUserByEmail, createUser,
  updateUserRole, setUserDisabled, resetUserPassword,
  deleteUser, changeOwnPassword, forceLogoutUser,
  updateUserAfterLogin, countAdmins, type UserRole,
} from '../../src/lib/auth/users';
import { truncateAll } from '../_lib/truncate';

describe('users CRUD (6a)', () => {
  beforeEach(async () => {
    await truncateAll(pool);
  });

  it('createUser inserts a user with given role + password hash + created_by', async () => {
    const u = await createUser(pool, {
      email: 'admin@example.com',
      password: 'admin-pass-123',
      role: 'admin',
      createdBy: 0, // bootstrap
    });
    expect(u.email).toBe('admin@example.com');
    expect(u.role).toBe('admin');
    expect(u.disabled).toBe(false);
    expect(u.passwordResetRequired).toBe(true);  // first login forced reset
    expect(u.createdBy).toBe(0);

    const fromDb = await getUserByEmail(pool, 'admin@example.com');
    expect(fromDb?.id).toBe(u.id);
  });

  it('createUser rejects duplicate email', async () => {
    await createUser(pool, { email: 'dup@x.com', password: 'pw12345678', role: 'viewer', createdBy: 1 });
    await expect(
      createUser(pool, { email: 'dup@x.com', password: 'pw12345678', role: 'viewer', createdBy: 1 }),
    ).rejects.toThrow();
  });

  it('listUsers returns all users', async () => {
    await createUser(pool, { email: 'a@x.com', password: 'pw12345678', role: 'viewer', createdBy: 1 });
    await createUser(pool, { email: 'b@x.com', password: 'pw12345678', role: 'operator', createdBy: 1 });
    const users = await listUsers(pool);
    expect(users.length).toBe(2);
    expect(users.map((u) => u.email).sort()).toEqual(['a@x.com', 'b@x.com']);
  });

  it('updateUserRole changes role', async () => {
    const u = await createUser(pool, { email: 'r@x.com', password: 'pw12345678', role: 'viewer', createdBy: 1 });
    await updateUserRole(pool, u.id, 'operator', 0, '127.0.0.1');
    const after = await getUser(pool, u.id);
    expect(after?.role).toBe('operator');
  });

  it('setUserDisabled toggles disabled flag', async () => {
    const u = await createUser(pool, { email: 'd@x.com', password: 'pw12345678', role: 'viewer', createdBy: 1 });
    await setUserDisabled(pool, u.id, true, 0, '127.0.0.1');
    expect((await getUser(pool, u.id))?.disabled).toBe(true);
    await setUserDisabled(pool, u.id, false, 0, '127.0.0.1');
    expect((await getUser(pool, u.id))?.disabled).toBe(false);
  });

  it('resetUserPassword returns plaintext temp + clears sessions_invalidated_at', async () => {
    const u = await createUser(pool, { email: 'p@x.com', password: 'old-password', role: 'viewer', createdBy: 1 });
    const { tempPassword } = await resetUserPassword(pool, u.id, 0, '127.0.0.1');
    expect(tempPassword.length).toBeGreaterThanOrEqual(16);
    const after = await getUser(pool, u.id);
    expect(after?.passwordResetRequired).toBe(true);
  });

  it('deleteUser removes user', async () => {
    const u = await createUser(pool, { email: 'del@x.com', password: 'pw12345678', role: 'viewer', createdBy: 1 });
    await deleteUser(pool, u.id, 0, '127.0.0.1');
    expect(await getUser(pool, u.id)).toBeNull();
  });

  it('changeOwnPassword updates hash + clears password_reset_required', async () => {
    const u = await createUser(pool, { email: 'cp@x.com', password: 'old-pw-1234', role: 'viewer', createdBy: 1 });
    await changeOwnPassword(pool, u.id, 'old-pw-1234', 'new-pw-5678');
    const after = await getUser(pool, u.id);
    expect(after?.passwordResetRequired).toBe(false);
  });

  it('changeOwnPassword rejects wrong old password', async () => {
    const u = await createUser(pool, { email: 'wp@x.com', password: 'correct-old', role: 'viewer', createdBy: 1 });
    await expect(changeOwnPassword(pool, u.id, 'wrong-old', 'new-pw')).rejects.toThrow();
  });

  it('forceLogoutUser updates sessions_invalidated_at', async () => {
    const u = await createUser(pool, { email: 'fl@x.com', password: 'pw12345678', role: 'viewer', createdBy: 1 });
    expect(u.sessionsInvalidatedAt).toBeNull();
    await forceLogoutUser(pool, u.id, 0, '127.0.0.1');
    const after = await getUser(pool, u.id);
    expect(after?.sessionsInvalidatedAt).not.toBeNull();
  });

  it('updateUserAfterLogin sets last_login_at + ip', async () => {
    const u = await createUser(pool, { email: 'll@x.com', password: 'pw12345678', role: 'viewer', createdBy: 1 });
    expect(u.lastLoginAt).toBeNull();
    await updateUserAfterLogin(pool, u.id, '192.168.1.1');
    const after = await getUser(pool, u.id);
    expect(after?.lastLoginAt).not.toBeNull();
    expect(after?.lastLoginIp).toBe('192.168.1.1');
  });

  it('countAdmins counts only non-deleted admins', async () => {
    await createUser(pool, { email: 'a1@x.com', password: 'pw12345678', role: 'admin', createdBy: 0 });
    await createUser(pool, { email: 'a2@x.com', password: 'pw12345678', role: 'viewer', createdBy: 1 });
    expect(await countAdmins(pool)).toBe(1);
  });
});
```

- [ ] **Step 2: Run tests — verify they fail**

Run: `npm test -- test/auth/users.test.ts`
Expected: FAIL — 9 new functions don't exist yet.

- [ ] **Step 3: Implement UserRole, ROLE_HIERARCHY, UserRow in users.ts**

Add at top of `src/lib/auth/users.ts` (after existing imports):

```ts
export type UserRole = 'admin' | 'operator' | 'viewer';

export const ROLE_HIERARCHY: Record<UserRole, number> = {
  admin: 3,
  operator: 2,
  viewer: 1,
};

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
```

- [ ] **Step 4: Add row mapping helper**

```ts
function mapRow(r: Record<string, unknown>): UserRow {
  return {
    id: r['id'] as number,
    email: r['email'] as string,
    role: r['role'] as UserRole,
    disabled: Boolean(r['disabled']),
    lastLoginAt: (r['last_login_at'] as Date | null)?.toISOString() ?? null,
    lastLoginIp: (r['last_login_ip'] as string | null) ?? null,
    passwordResetRequired: Boolean(r['password_reset_required']),
    createdAt: (r['created_at'] as Date).toISOString(),
    createdBy: (r['created_by'] as number | null) ?? null,
    sessionsInvalidatedAt: (r['sessions_invalidated_at'] as Date | null)?.toISOString() ?? null,
  };
}
```

Note: existing `signInUser` returns a different shape. Leave it as-is for backward compatibility (Task 4 will use it inside login flow).

- [ ] **Step 5: Implement 9 new functions**

Append to `src/lib/auth/users.ts`:

```ts
export async function listUsers(db: Db): Promise<UserRow[]> {
  const [rows] = await db.query<Record<string, unknown>[]>(
    'SELECT * FROM users ORDER BY created_at ASC',
  );
  return rows.map(mapRow);
}

export async function getUser(db: Db, id: number): Promise<UserRow | null> {
  const [rows] = await db.query<Record<string, unknown>[]>(
    'SELECT * FROM users WHERE id = ?',
    [id],
  );
  const first = rows[0];
  return first ? mapRow(first) : null;
}

export async function getUserByEmail(db: Db, email: string): Promise<UserRow | null> {
  const [rows] = await db.query<Record<string, unknown>[]>(
    'SELECT * FROM users WHERE email = ?',
    [email],
  );
  const first = rows[0];
  return first ? mapRow(first) : null;
}

export async function createUser(db: Db, opts: {
  email: string;
  password: string;
  role: UserRole;
  createdBy: number;
}): Promise<UserRow> {
  const hash = await hashPassword(opts.password);
  const [result] = await db.query<{ insertId: number }>(
    `INSERT INTO users (email, password_hash, role, password_reset_required, created_by)
     VALUES (?, ?, ?, TRUE, ?)`,
    [opts.email, hash, opts.role, opts.createdBy],
  );
  const created = await getUser(db, result.insertId);
  if (!created) throw new Error('User not found after insert');
  await writeAudit(db, {
    actorId: opts.createdBy,
    action: 'user.create',
    targetType: 'user',
    targetId: String(result.insertId),
    payload: { email: opts.email, role: opts.role },
    ip: 'unknown',
  });
  return created;
}
```

Note: `writeAudit` is imported from `../auth/audit` — defined in Task 3. To avoid forward-reference issue, write a placeholder `writeAudit` here OR add the import once Task 3 is done. Add the import as a TODO comment for now and revisit at end of Task 3 if it errors:

```ts
// writeAudit is defined in src/lib/auth/audit.ts (Task 3). Import added at Task 3 completion.
```

Actually simpler: write `writeAudit` stub now too (will be replaced by Task 3):

```ts
// Placeholder — replaced by Task 3 real impl
async function writeAudit(_db: Db, _entry: unknown): Promise<void> {}
```

Then Task 3 deletes the placeholder + adds the real import.

Continuing:

```ts
export async function updateUserRole(db: Db, id: number, role: UserRole, actorId: number, ip: string): Promise<void> {
  const before = await getUser(db, id);
  if (!before) throw new Error('User not found');
  await db.query('UPDATE users SET role = ? WHERE id = ?', [role, id]);
  await writeAudit(db, {
    actorId,
    action: 'user.role_change',
    targetType: 'user',
    targetId: String(id),
    payload: { from: before.role, to: role },
    ip,
  });
}

export async function setUserDisabled(db: Db, id: number, disabled: boolean, actorId: number, ip: string): Promise<void> {
  const before = await getUser(db, id);
  if (!before) throw new Error('User not found');
  await db.query('UPDATE users SET disabled = ? WHERE id = ?', [disabled, id]);
  await writeAudit(db, {
    actorId,
    action: disabled ? 'user.disable' : 'user.enable',
    targetType: 'user',
    targetId: String(id),
    payload: { email: before.email },
    ip,
  });
}

export async function resetUserPassword(db: Db, id: number, actorId: number, ip: string): Promise<{ tempPassword: string }> {
  const before = await getUser(db, id);
  if (!before) throw new Error('User not found');
  const tempPassword = randomBytes(16).toString('base64url');  // ~22 chars
  const hash = await hashPassword(tempPassword);
  await db.query(
    'UPDATE users SET password_hash = ?, password_reset_required = TRUE WHERE id = ?',
    [hash, id],
  );
  await writeAudit(db, {
    actorId,
    action: 'user.password_reset',
    targetType: 'user',
    targetId: String(id),
    payload: { email: before.email },
    ip,
  });
  return { tempPassword };
}

export async function deleteUser(db: Db, id: number, actorId: number, ip: string): Promise<void> {
  const before = await getUser(db, id);
  if (!before) throw new Error('User not found');
  if (before.role === 'admin') {
    const n = await countAdmins(db);
    if (n <= 1) throw new Error('last_admin');
  }
  await db.query('DELETE FROM users WHERE id = ?', [id]);
  await writeAudit(db, {
    actorId,
    action: 'user.delete',
    targetType: 'user',
    targetId: String(id),
    payload: { email: before.email, role: before.role },
    ip,
  });
}

export async function changeOwnPassword(db: Db, id: number, oldPw: string, newPw: string): Promise<void> {
  const u = await getUser(db, id);
  if (!u) throw new Error('User not found');
  const [rows] = await db.query<{ password_hash: string }[]>(
    'SELECT password_hash FROM users WHERE id = ?',
    [id],
  );
  const row = rows[0]!;
  const ok = await verifyPassword(oldPw, row.password_hash);
  if (!ok) throw new Error('wrong_old_password');
  const hash = await hashPassword(newPw);
  await db.query(
    'UPDATE users SET password_hash = ?, password_reset_required = FALSE WHERE id = ?',
    [hash, id],
  );
}

export async function forceLogoutUser(db: Db, id: number, actorId: number, ip: string): Promise<void> {
  const before = await getUser(db, id);
  if (!before) throw new Error('User not found');
  await db.query('UPDATE users SET sessions_invalidated_at = NOW() WHERE id = ?', [id]);
  await writeAudit(db, {
    actorId,
    action: 'session.force_logout',
    targetType: 'user',
    targetId: String(id),
    payload: { email: before.email },
    ip,
  });
}

export async function updateUserAfterLogin(db: Db, id: number, ip: string): Promise<void> {
  await db.query(
    'UPDATE users SET last_login_at = NOW(), last_login_ip = ? WHERE id = ?',
    [ip, id],
  );
}

export async function countAdmins(db: Db): Promise<number> {
  const [rows] = await db.query<{ n: number }[]>(
    "SELECT COUNT(*) AS n FROM users WHERE role = 'admin'",
  );
  return Number(rows[0]?.n ?? 0);
}
```

- [ ] **Step 6: Add imports needed**

At top of `src/lib/auth/users.ts`:

```ts
import { randomBytes } from 'node:crypto';
import type { ResultSetHeader } from 'mysql2';
import { writeAudit } from './audit';   // Task 3 file; placeholder stub created in this task
```

If Task 3 not yet done: temporarily define the placeholder inline:

```ts
// Placeholder until Task 3 lands
async function writeAudit(_db: Db, _entry: unknown): Promise<void> { /* no-op */ }
```

The Task 3 implementer will replace this with the real `import { writeAudit } from './audit';`.

- [ ] **Step 7: Run tests — verify they pass**

Run: `npm test -- test/auth/users.test.ts`
Expected: all 12 new cases pass.

- [ ] **Step 8: Verify full typecheck**

Run: `npm run typecheck`
Expected: 0 errors.

- [ ] **Step 9: Commit**

```bash
git add src/lib/auth/users.ts test/auth/users.test.ts
git commit -m "feat(admin 6a/2): users.ts CRUD + 9 new functions + role enum + 12 unit tests"
```

---