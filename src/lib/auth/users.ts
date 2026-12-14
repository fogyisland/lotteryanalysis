import type { Db } from '../db/client';
import { tx } from '../db/client';
import { firstRow } from '../db/util';
import { hashPassword, verifyPassword } from './password';
import type { UserRole } from './session';
import {
  BadCredentialsError, PasswordTooShortError, InvalidEmailError, EmailTakenError,
} from './errors';

export interface UserRow {
  id: number;
  email: string;
  password_hash: string;
  role: UserRole;
  created_at: string;
  last_login_at: string | null;
  session_epoch?: number;
}

export const MIN_PASSWORD_LENGTH = 8;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * 「用户不存在」分支用来把耗时补齐的假哈希（bcrypt cost=12，与真实哈希同代）。
 *
 * 用固定值而不是每次现算：现算反而会多花一次完整 hash 的时间（是 compare
 * 的数倍），把两条路径又拉开。内容无所谓 —— 没有任何真实密码能匹配它。
 */
const DUMMY_HASH = '$2b$12$TT6r3Hzuj4jmp9lparJ78Obw3x2G88KuTyUVi/WmFkSgcIsTLAsEi';

/** 后台用户管理用：不含 password_hash 的安全投影。 */
export interface UserSummary {
  id: number;
  email: string;
  role: UserRole;
  created_at: string;
  last_login_at: string | null;
}

/**
 * 用户数。
 *
 * 表还不存在时返回 0，而不是抛错。
 *
 * 为什么：初始化向导第 ② 页（建管理员）会先问「已经初始化过了吗」——
 * 而在**全新空库**上 users 表要到建表那一步才存在。不兜住的话，
 * 第 ② 页会直接崩成 "Table 'xxx.users' doesn't exist"，
 * 向导卡死在第 ① 页后面，后面几步永远走不到。
 */
export async function countUsers(db: Db): Promise<number> {
  try {
    const [rows] = await db.query('SELECT count(*) AS n FROM users', []);
    return firstRow<{ n: number }>(rows)?.n ?? 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("doesn't exist") || message.includes('ER_NO_SUCH_TABLE')) {
      return 0; // 还没建表 = 还没有用户
    }
    throw error;
  }
}

export async function countAdmins(db: Db): Promise<number> {
  const [rows] = await db.query(`SELECT count(*) AS n FROM users WHERE role = 'admin'`, []);
  return firstRow<{ n: number }>(rows)?.n ?? 0;
}

/** 后台用户列表：按注册顺序，绝不返回密码哈希。 */
export async function listUsers(db: Db): Promise<UserSummary[]> {
  const [rows] = await db.query(
    `SELECT id, email, role, created_at, last_login_at
       FROM users
      ORDER BY id ASC`,
    [],
  );
  return rows as UserSummary[];
}

export async function updateUserRole(db: Db, userId: number, role: UserRole): Promise<void> {
  // 变更角色同时使旧会话失效，防止降权后仍凭旧 cookie 访问管理接口
  await db.query(
    'UPDATE users SET role = ?, session_epoch = session_epoch + 1 WHERE id = ?',
    [role, userId],
  );
}

/** 后台「新建用户」：与开放注册同一套校验，但角色由管理员指定。 */
export async function createUser(
  db: Db,
  input: { email: string; password: string; role: UserRole },
): Promise<UserSummary> {
  if (input.password.length < MIN_PASSWORD_LENGTH) throw new PasswordTooShortError(MIN_PASSWORD_LENGTH);
  if (!EMAIL_RE.test(input.email)) throw new InvalidEmailError();

  const hash = await hashPassword(input.password);
  try {
    const [info] = await db.query(
      'INSERT INTO users (email, password_hash, role) VALUES (?, ?, ?)',
      [input.email, hash, input.role],
    );
    const insertId = (info as { insertId: number }).insertId;
    const [rows] = await db.query(
      'SELECT id, email, role, created_at, last_login_at FROM users WHERE id = ?',
      [insertId],
    );
    const row = firstRow<UserSummary>(rows);
    if (!row) throw new Error('createUser succeeded but SELECT returned no row');
    return row;
  } catch (e) {
    if ((e as { code?: string }).code === 'ER_DUP_ENTRY') throw new EmailTakenError();
    throw e;
  }
}

/** 重置密码：同时 +1 session_epoch，使该用户已有的登录会话立即失效。 */
export async function resetUserPassword(db: Db, userId: number, newPassword: string): Promise<void> {
  if (newPassword.length < MIN_PASSWORD_LENGTH) throw new PasswordTooShortError(MIN_PASSWORD_LENGTH);
  const hash = await hashPassword(newPassword);
  await db.query(
    'UPDATE users SET password_hash = ?, session_epoch = session_epoch + 1 WHERE id = ?',
    [hash, userId],
  );
}

/** 读取当前 session_epoch；用户不存在返回 null。 */
export async function getSessionEpoch(db: Db, userId: number): Promise<number | null> {
  const [rows] = await db.query('SELECT session_epoch FROM users WHERE id = ?', [userId]);
  const row = firstRow<{ session_epoch: number | string | null }>(rows);
  if (!row) return null;
  return Number(row.session_epoch ?? 0);
}

/** 强制下线：版本号 +1，旧 cookie 的 epoch 不再匹配。返回新版本号。 */
export async function bumpSessionEpoch(db: Db, userId: number): Promise<number | null> {
  await db.query('UPDATE users SET session_epoch = session_epoch + 1 WHERE id = ?', [userId]);
  return getSessionEpoch(db, userId);
}

/**
 * 删除用户。
 *
 * jobs.trigger_user_id 的外键没有 ON DELETE SET NULL，直接删用户会因外键约束
 * 失败；先把该用户触发的任务归属解绑（保留任务历史），再删除账号。
 */
export async function deleteUser(db: Db, userId: number): Promise<void> {
  await tx(async (conn) => {
    await conn.query('UPDATE jobs SET trigger_user_id = NULL WHERE trigger_user_id = ?', [userId]);
    await conn.query('DELETE FROM users WHERE id = ?', [userId]);
  });
}

/**
 * 按邮箱查用户（找不到返回 null）。
 *
 * 用途：初始化向导第 ② 页要区分「这个邮箱的管理员已经存在」（可以跳过）
 * 与「库里是**别人**的管理员、本次填的邮箱根本不存在」（不能跳过，
 * 否则运维填的账号建不出来、最后没有后台账号）。
 */
export async function findUserByEmail(db: Db, email: string): Promise<UserRow | null> {
  const [rows] = await db.query('SELECT * FROM users WHERE email = ?', [email]);
  return firstRow<UserRow>(rows) ?? null;
}

/**
 * 开放注册：任何人都可以注册个人账号。
 * 首个用户自动成为 admin（用于初始化系统），后续用户均为 member。
 */
export async function registerUser(db: Db, email: string, password: string): Promise<UserRow> {
  if (password.length < MIN_PASSWORD_LENGTH) throw new PasswordTooShortError(MIN_PASSWORD_LENGTH);
  if (!EMAIL_RE.test(email)) throw new InvalidEmailError();

  const hash = await hashPassword(password);
  try {
    return await tx(async (conn) => {
      const [countRows] = await conn.query('SELECT COUNT(*) AS n FROM users FOR UPDATE');
      const count = Number(firstRow<{ n: number | string }>(countRows)?.n ?? 0);
      const role: UserRole = count === 0 ? 'admin' : 'member';
      const [info] = await conn.query(
        'INSERT INTO users (email, password_hash, role) VALUES (?, ?, ?)',
        [email, hash, role],
      );
      const insertId = (info as { insertId: number }).insertId;
      const [rows] = await conn.query('SELECT * FROM users WHERE id = ?', [insertId]);
      return firstRow<UserRow>(rows) as UserRow;
    });
  } catch (e) {
    if ((e as { code?: string }).code === 'ER_DUP_ENTRY') {
      throw new EmailTakenError();
    }
    throw e;
  }
}

export async function signInUser(db: Db, email: string, password: string): Promise<UserRow> {
  const [rows] = await db.query('SELECT * FROM users WHERE email = ?', [email]);
  const row = firstRow<UserRow>(rows);
  if (!row) {
    // 用户不存在时也要跑一次 bcrypt。
    //
    // 否则「有没有这个邮箱」可以用响应时间来分辨：bcrypt cost=12 约 200–300ms，
    // 而「查不到用户」几乎立刻返回。攻击者先枚举出哪些邮箱注册过，再对这些
    // 账号做密码爆破（限流只按 IP 计数，换 IP 即可）。这里比对一个固定的
    // 假哈希，把两条路径的耗时拉平。
    await verifyPassword(password, DUMMY_HASH);
    throw new BadCredentialsError();
  }
  const ok = await verifyPassword(password, row.password_hash);
  if (!ok) throw new BadCredentialsError();
  // Pin UPDATE + SELECT on one connection: pool round-robin + REPEATABLE-READ
  // can otherwise let the SELECT miss the just-written last_login_at.
  const lastLoginAt = await tx<string | null>(async (conn) => {
    await conn.query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [row.id]);
    const [lastRows] = await conn.query('SELECT last_login_at FROM users WHERE id = ?', [row.id]);
    return firstRow<{ last_login_at: string }>(lastRows)?.last_login_at ?? row.last_login_at;
  });
  return { ...row, last_login_at: lastLoginAt };
}
