import type { Db } from '../db/client';

/** 记录一次登录尝试（成功或失败）。写失败不影响登录流程本身。 */
export interface LoginAttemptInput {
  email: string;
  ip: string;
  ok: boolean;
  reason?: string | null;
}

export async function recordLoginAttempt(db: Db, input: LoginAttemptInput): Promise<void> {
  try {
    await db.query(
      `INSERT INTO login_attempts (email, ip, ok, reason) VALUES (?, ?, ?, ?)`,
      [input.email.slice(0, 255), input.ip.slice(0, 64), input.ok ? 1 : 0, input.reason ?? null],
    );
  } catch (error) {
    console.error('[login-attempts] 写入登录记录失败：', error);
  }
}

export interface LoginAttemptRow {
  id: number;
  email: string;
  ip: string;
  ok: number;
  reason: string | null;
  created_at: string;
}

export async function listLoginAttempts(db: Db, limit = 30, email?: string): Promise<LoginAttemptRow[]> {
  const capped = Math.max(1, Math.min(limit, 200));
  const [rows] = email
    ? await db.query(
      `SELECT id, email, ip, ok, reason, created_at
         FROM login_attempts
        WHERE email LIKE ?
        ORDER BY id DESC
        LIMIT ?`,
      [`%${email}%`, capped],
    )
    : await db.query(
      `SELECT id, email, ip, ok, reason, created_at
         FROM login_attempts
        ORDER BY id DESC
        LIMIT ?`,
      [capped],
    );
  return rows as LoginAttemptRow[];
}

/** 保留策略：删除早于 N 天的登录记录，返回删除行数。 */
export async function deleteOldLoginAttempts(db: Db, olderThanDays = 30): Promise<number> {
  const [result] = await db.query(
    `DELETE FROM login_attempts WHERE created_at < DATE_SUB(NOW(), INTERVAL ? DAY)`,
    [olderThanDays],
  );
  return (result as { affectedRows?: number }).affectedRows ?? 0;
}
