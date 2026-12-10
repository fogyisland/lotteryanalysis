// src/lib/mcp/tokens.ts —— 按人发放的 MCP 令牌。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import {
  createToken,
  listUserTokens,
  listAllTokens,
  revokeToken,
  resolveToken,
  extractBearerToken,
  hashMcpToken,
  tokenPrefix,
  normalizeTtlDays,
  maxScopeForRole,
  isExpired,
  toTimestamp,
  DEFAULT_TOKEN_TTL_DAYS,
  MIN_TOKEN_TTL_DAYS,
  MAX_TOKEN_TTL_DAYS,
} from '../../src/lib/mcp/tokens';

async function makeUser(email: string, role: 'admin' | 'member' = 'member'): Promise<number> {
  const pool = getTestPool();
  const [info] = await pool.query(
    "INSERT INTO users (email, password_hash, role) VALUES (?, 'x', ?)",
    [email, role],
  );
  return Number((info as { insertId: number }).insertId);
}

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

describe('令牌生成与摘要', () => {
  it('明文只返回一次，库里只存摘要', async () => {
    const pool = getTestPool();
    const userId = await makeUser('a@test.local');
    const { token, record } = await createToken(pool, { userId, label: '我的客户端', scope: 'query' });

    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(record.token_prefix).toBe(tokenPrefix(token));
    expect(record.token_prefix).not.toBe(token);

    const [rows] = await pool.query('SELECT token_hash FROM mcp_tokens WHERE id = ?', [record.id]);
    const stored = (rows as Array<{ token_hash: string }>)[0]!.token_hash;
    expect(stored).toBe(hashMcpToken(token));
    // 库里不能出现明文
    expect(stored).not.toBe(token);
  });

  it('两次生成的令牌不同（随机）', async () => {
    const pool = getTestPool();
    const userId = await makeUser('b@test.local');
    const first = await createToken(pool, { userId, label: 'a', scope: 'query' });
    const second = await createToken(pool, { userId, label: 'b', scope: 'query' });
    expect(first.token).not.toBe(second.token);
  });

  it('有效期默认 90 天，可自选', async () => {
    const pool = getTestPool();
    const userId = await makeUser('c@test.local');
    const { record } = await createToken(pool, { userId, label: 'x', scope: 'query' });
    const days = Math.round((toTimestamp(record.expires_at) - Date.now()) / 86_400_000);
    expect(days).toBeGreaterThanOrEqual(DEFAULT_TOKEN_TTL_DAYS - 1);
    expect(days).toBeLessThanOrEqual(DEFAULT_TOKEN_TTL_DAYS);

    const custom = await createToken(pool, { userId, label: 'y', scope: 'query', ttlDays: 7 });
    const customDays = Math.round((toTimestamp(custom.record.expires_at) - Date.now()) / 86_400_000);
    expect(customDays).toBe(7);
  });

  it('有效期越界收敛到边界', () => {
    expect(normalizeTtlDays(undefined)).toBe(DEFAULT_TOKEN_TTL_DAYS);
    expect(normalizeTtlDays(0)).toBe(MIN_TOKEN_TTL_DAYS);
    expect(normalizeTtlDays(9999)).toBe(MAX_TOKEN_TTL_DAYS);
    expect(normalizeTtlDays(30)).toBe(30);
  });
});

describe('角色决定能拿什么级别', () => {
  it('成员最高 query，管理员可以 manage', () => {
    expect(maxScopeForRole('member')).toBe('query');
    expect(maxScopeForRole('admin')).toBe('manage');
  });
});

describe('令牌校验', () => {
  it('有效令牌 → 拿到身份与级别', async () => {
    const pool = getTestPool();
    const userId = await makeUser('d@test.local', 'admin');
    const { token } = await createToken(pool, { userId, label: 'x', scope: 'manage' });

    const resolved = await resolveToken(pool, token);
    expect(resolved).not.toBeNull();
    expect(resolved!.userId).toBe(userId);
    expect(resolved!.scope).toBe('manage');
    expect(resolved!.email).toBe('d@test.local');
  });

  it('不存在的令牌 → null', async () => {
    const pool = getTestPool();
    expect(await resolveToken(pool, 'never-issued-token')).toBeNull();
  });

  it('吊销后 → null', async () => {
    const pool = getTestPool();
    const userId = await makeUser('e@test.local');
    const { token, record } = await createToken(pool, { userId, label: 'x', scope: 'query' });

    expect(await resolveToken(pool, token)).not.toBeNull();
    expect(await revokeToken(pool, record.id, userId)).toBe(true);
    expect(await resolveToken(pool, token)).toBeNull();
    // 重复吊销返回 false
    expect(await revokeToken(pool, record.id, userId)).toBe(false);
  });

  it('过期 → null', async () => {
    const pool = getTestPool();
    const userId = await makeUser('f@test.local');
    const { token, record } = await createToken(pool, { userId, label: 'x', scope: 'query' });
    // 手动把到期时间改成过去
    await pool.query(
      "UPDATE mcp_tokens SET expires_at = DATE_SUB(NOW(), INTERVAL 1 DAY) WHERE id = ?",
      [record.id],
    );
    expect(await resolveToken(pool, token)).toBeNull();
  });

  it('持有人被降级为成员 → 管理级令牌立即失效', async () => {
    const pool = getTestPool();
    const userId = await makeUser('g@test.local', 'admin');
    const { token } = await createToken(pool, { userId, label: 'x', scope: 'manage' });
    expect((await resolveToken(pool, token))?.scope).toBe('manage');

    await pool.query("UPDATE users SET role = 'member' WHERE id = ?", [userId]);
    expect(await resolveToken(pool, token)).toBeNull();
  });

  it('只能吊销自己的令牌', async () => {
    const pool = getTestPool();
    const owner = await makeUser('h@test.local');
    const other = await makeUser('i@test.local');
    const { record } = await createToken(pool, { userId: owner, label: 'x', scope: 'query' });

    expect(await revokeToken(pool, record.id, other)).toBe(false);
    expect((await listUserTokens(pool, owner))[0]!.status).toBe('active');
    expect(await revokeToken(pool, record.id, owner)).toBe(true);
  });

  it('到期判定：解析不了的时间当过期', () => {
    expect(isExpired({ expires_at: 'not-a-date' })).toBe(true);
    expect(isExpired({ expires_at: '2999-01-01 00:00:00' })).toBe(false);
  });
});

describe('列表', () => {
  it('按人列出，后台能列出全部', async () => {
    const pool = getTestPool();
    const a = await makeUser('j@test.local');
    const b = await makeUser('k@test.local');
    await createToken(pool, { userId: a, label: 'a1', scope: 'query' });
    await createToken(pool, { userId: a, label: 'a2', scope: 'manage' });
    await createToken(pool, { userId: b, label: 'b1', scope: 'query' });

    expect(await listUserTokens(pool, a)).toHaveLength(2);
    expect(await listUserTokens(pool, b)).toHaveLength(1);
    expect(await listAllTokens(pool)).toHaveLength(3);
  });

  it('列表里带持有人邮箱与角色', async () => {
    const pool = getTestPool();
    const userId = await makeUser('l@test.local', 'admin');
    await createToken(pool, { userId, label: 'x', scope: 'manage' });
    const [row] = await listUserTokens(pool, userId);
    expect(row!.email).toBe('l@test.local');
    expect(row!.role).toBe('admin');
  });
});

describe('Bearer 头解析', () => {
  it('取得到 / 取不到', () => {
    expect(extractBearerToken('Bearer abc')).toBe('abc');
    expect(extractBearerToken('bearer abc')).toBe('abc');
    expect(extractBearerToken('Bearer  ')).toBeNull();
    expect(extractBearerToken('Basic abc')).toBeNull();
    expect(extractBearerToken(null)).toBeNull();
  });
});
