// MCP 令牌：按人发放的访问凭证。
//
// 模型（不是机器级环境变量）：
//
//   · 普通用户 → 自助生成「查询级」令牌，只能查数据（查开奖、频次、预测）。
//   · admin 角色 → 可生成「管理级」令牌，额外含触发采集、查任务、发企微。
//
// 安全要点：
//   · 明文只在创建时返回一次；库里只存 sha256 摘要（token_hash）。
//   · 默认 90 天过期，可自选、可随时吊销。
//   · 用户的角色被降级后，他的管理级令牌立即失效（校验时看 users.role）。
//   · 删账号 → 外键级联，令牌一起消失。

import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db/client';
import { firstRow } from '../db/util';
import type { UserRole } from '../auth/session';

/** 令牌级别：query = 只读查询；manage = 含服务器管理动作。 */
export type McpTokenScope = 'query' | 'manage';

export type McpTokenStatus = 'active' | 'revoked';

/**
 * 数据库里的时间值。
 *
 * mysql2 默认 `dateStrings: false` → DATETIME 列回来的是 **Date 对象**，
 * 不是字符串。写代码时不能假设是 string（`.replace()` 会炸）。
 */
export type DbDate = Date | string;

export interface McpTokenRow {
  id: number;
  user_id: number;
  email: string;
  role: UserRole;
  label: string;
  scope: McpTokenScope;
  token_prefix: string;
  status: McpTokenStatus;
  created_at: DbDate;
  expires_at: DbDate;
  last_used_at: DbDate | null;
  revoked_at: DbDate | null;
}

/** DbDate → 时间戳；解析不了返回 NaN。 */
export function toTimestamp(value: DbDate): number {
  if (value instanceof Date) return value.getTime();
  // MySQL 的 'YYYY-MM-DD HH:MM:SS' 不是 ISO 格式，Safari 等环境要补 'T'
  return new Date(value.replace(' ', 'T')).getTime();
}

/** 令牌有效期默认值与上下限（天）。 */
export const DEFAULT_TOKEN_TTL_DAYS = 90;
export const MIN_TOKEN_TTL_DAYS = 1;
export const MAX_TOKEN_TTL_DAYS = 365;

/** 令牌明文长度：32 字节随机 → base64url 约 43 字符。 */
const TOKEN_BYTES = 32;

/** 生成令牌明文（base64url，无 padding）。 */
export function generateMcpToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

/** 令牌摘要：sha256 十六进制。库里只存它。 */
export function hashMcpToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** 便于人眼辨认的前缀（列表里显示「前缀…」，不泄露完整令牌）。 */
export function tokenPrefix(token: string): string {
  return token.slice(0, 8);
}

/** 规范化有效期（天）：非法值回退默认，超界收敛到边界。 */
export function normalizeTtlDays(days: number | undefined): number {
  if (days === undefined || !Number.isFinite(days)) return DEFAULT_TOKEN_TTL_DAYS;
  const rounded = Math.floor(days);
  if (rounded < MIN_TOKEN_TTL_DAYS) return MIN_TOKEN_TTL_DAYS;
  if (rounded > MAX_TOKEN_TTL_DAYS) return MAX_TOKEN_TTL_DAYS;
  return rounded;
}

/**
 * 某角色能申请的最高令牌级别。
 *
 * 普通成员只能拿 query；admin 才能拿 manage。
 */
export function maxScopeForRole(role: UserRole): McpTokenScope {
  return role === 'admin' ? 'manage' : 'query';
}

const SELECT_COLUMNS = `
  t.id, t.user_id, u.email, u.role, t.label, t.scope, t.token_prefix,
  t.status, t.created_at, t.expires_at, t.last_used_at, t.revoked_at`;

/** 某个用户的令牌列表（新的在前）。 */
export async function listUserTokens(db: Db, userId: number): Promise<McpTokenRow[]> {
  const [rows] = await db.query(
    `SELECT ${SELECT_COLUMNS}
       FROM mcp_tokens t
       JOIN users u ON u.id = t.user_id
      WHERE t.user_id = ?
      ORDER BY t.created_at DESC, t.id DESC`,
    [userId],
  );
  return rows as McpTokenRow[];
}

/** 全部令牌（后台管理用），按创建时间倒序。 */
export async function listAllTokens(db: Db, limit = 500): Promise<McpTokenRow[]> {
  const [rows] = await db.query(
    `SELECT ${SELECT_COLUMNS}
       FROM mcp_tokens t
       JOIN users u ON u.id = t.user_id
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT ?`,
    [limit],
  );
  return rows as McpTokenRow[];
}

/**
 * 生成一个令牌。
 *
 * 明文只在返回值里出现一次，调用方必须立刻交给用户（只显示一次，之后无法找回）。
 */
export async function createToken(
  db: Db,
  input: { userId: number; label: string; scope: McpTokenScope; ttlDays?: number },
): Promise<{ token: string; record: McpTokenRow }> {
  const ttlDays = normalizeTtlDays(input.ttlDays);
  const token = generateMcpToken();
  const hash = hashMcpToken(token);
  const prefix = tokenPrefix(token);
  const label = input.label.trim() || '未命名令牌';

  const [info] = await db.query(
    `INSERT INTO mcp_tokens (user_id, label, scope, token_hash, token_prefix, status, expires_at)
     VALUES (?, ?, ?, ?, ?, 'active', DATE_ADD(NOW(), INTERVAL ? DAY))`,
    [input.userId, label, input.scope, hash, prefix, ttlDays],
  );
  const insertId = Number((info as { insertId: number }).insertId);

  const [rows] = await db.query(
    `SELECT ${SELECT_COLUMNS}
       FROM mcp_tokens t
       JOIN users u ON u.id = t.user_id
      WHERE t.id = ?`,
    [insertId],
  );
  const record = firstRow<McpTokenRow>(rows);
  if (!record) throw new Error('createToken succeeded but SELECT returned no row');
  return { token, record };
}

/**
 * 吊销令牌。
 *
 * `ownerUserId` 传了就是「只能吊销自己的」；不传是后台强制吊销（任何人的）。
 * 返回是否真的改了状态（已经吊销过的算 false）。
 */
export async function revokeToken(
  db: Db,
  tokenId: number,
  ownerUserId?: number,
): Promise<boolean> {
  const params: unknown[] = [tokenId];
  let sql = `UPDATE mcp_tokens SET status = 'revoked', revoked_at = NOW()
              WHERE id = ? AND status = 'active'`;
  if (ownerUserId !== undefined) {
    sql += ' AND user_id = ?';
    params.push(ownerUserId);
  }
  const [info] = await db.query(sql, params);
  return ((info as { affectedRows?: number }).affectedRows ?? 0) > 0;
}

/**
 * 吊销某个用户的**全部**生效令牌，返回吊销了几条。
 *
 * 什么时候用：账号凭据疑似泄露时的应急处置 —— 重置密码的同时把他的 MCP 令牌
 * 也断掉（否则「改了密码但令牌还能用」等于没改）。
 *
 * 与「强制下线」的区别：强制下线只踢网页会话（epoch+1），不动 MCP 令牌 ——
 * 那通常是管理员临时把人踢出后台，不是账号被盗。
 */
export async function revokeUserTokens(db: Db, userId: number): Promise<number> {
  const [info] = await db.query(
    `UPDATE mcp_tokens SET status = 'revoked', revoked_at = NOW()
      WHERE user_id = ? AND status = 'active'`,
    [userId],
  );
  return (info as { affectedRows?: number }).affectedRows ?? 0;
}

/** 令牌是否已过期（按当前时间判断，不用数据库时钟）。 */
export function isExpired(record: { expires_at: DbDate }, now = new Date()): boolean {
  const expires = toTimestamp(record.expires_at);
  if (Number.isNaN(expires)) return true; // 解析不了就当过期（fail-closed）
  return expires <= now.getTime();
}

export interface ResolvedMcpToken {
  tokenId: number;
  userId: number;
  email: string;
  role: UserRole;
  scope: McpTokenScope;
}

/**
 * 用令牌明文换取身份与级别。
 *
 * 依次判：存在 → 未吊销 → 未过期 → 角色仍配得上该级别。
 * 任何一步不过都返回 null（端点据此 401）。
 *
 * `manage` 令牌如果持有人已被降级为 member，管理权限立即收回 ——
 * 令牌级别是「发放时按角色定」，但**校验时还要看当前角色**。
 */
export async function resolveToken(db: Db, token: string): Promise<ResolvedMcpToken | null> {
  if (!token) return null;
  const hash = hashMcpToken(token);
  const [rows] = await db.query(
    `SELECT ${SELECT_COLUMNS}
       FROM mcp_tokens t
       JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = ?
      LIMIT 1`,
    [hash],
  );
  const record = firstRow<McpTokenRow>(rows);
  if (!record) return null;
  if (record.status !== 'active') return null;
  if (isExpired(record)) return null;

  const scope: McpTokenScope = record.scope === 'manage' ? 'manage' : 'query';
  if (scope === 'manage' && record.role !== 'admin') return null;

  // 使用时间只用于「这令牌还在用吗」的展示，写失败不影响鉴权结果。
  void db
    .query('UPDATE mcp_tokens SET last_used_at = NOW() WHERE id = ?', [record.id])
    .catch((error: unknown) => {
      console.error('[mcp] 更新 last_used_at 失败：', error);
    });

  return {
    tokenId: record.id,
    userId: record.user_id,
    email: record.email,
    role: record.role,
    scope,
  };
}

/** 从 Authorization 头里取出 Bearer 令牌（取不到返回 null）。 */
export function extractBearerToken(authorization: string | null): string | null {
  const header = (authorization ?? '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  return token === '' ? null : token;
}
