// app/app/mcp/actions.ts —— MCP 令牌的生成与吊销（含角色护栏）。
import '../_lib/mock-client.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as session from '../../src/lib/auth/session';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { listUserTokens } from '../../src/lib/mcp/tokens';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

async function makeUser(email: string, role: 'admin' | 'member'): Promise<number> {
  const pool = getTestPool();
  const [info] = await pool.query(
    "INSERT INTO users (email, password_hash, role) VALUES (?, 'x', ?)",
    [email, role],
  );
  return Number((info as { insertId: number }).insertId);
}

function loginAs(userId: number, email: string, role: 'admin' | 'member'): void {
  vi.spyOn(session, 'getActiveSession').mockResolvedValue({
    userId,
    email,
    role,
  } as Awaited<ReturnType<typeof session.getActiveSession>>);
}

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createMcpTokenAction', () => {
  it('未登录 → no_session', async () => {
    vi.spyOn(session, 'getActiveSession').mockResolvedValue(undefined);
    const { createMcpTokenAction } = await import('../../app/app/mcp/actions');
    const r = await createMcpTokenAction({ label: 'x', scope: 'query', ttlDays: 90 });
    expect(r).toEqual({ ok: false, error: 'no_session' });
  });

  it('普通成员只能申请查询级 → 申请管理级被拒', async () => {
    const userId = await makeUser('m@test.local', 'member');
    loginAs(userId, 'm@test.local', 'member');
    const { createMcpTokenAction } = await import('../../app/app/mcp/actions');

    const denied = await createMcpTokenAction({ label: 'x', scope: 'manage', ttlDays: 90 });
    expect(denied).toEqual({ ok: false, error: 'forbidden' });

    const ok = await createMcpTokenAction({ label: 'x', scope: 'query', ttlDays: 90 });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.scope).toBe('query');
      expect(ok.token.length).toBeGreaterThan(20);
    }
    expect(await listUserTokens(getTestPool(), userId)).toHaveLength(1);
  });

  it('管理员可自助申请管理级 → 立即生效', async () => {
    const userId = await makeUser('a@test.local', 'admin');
    loginAs(userId, 'a@test.local', 'admin');
    const { createMcpTokenAction } = await import('../../app/app/mcp/actions');

    const r = await createMcpTokenAction({ label: '运维客户端', scope: 'manage', ttlDays: 30 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.scope).toBe('manage');

    const tokens = await listUserTokens(getTestPool(), userId);
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.scope).toBe('manage');
    expect(tokens[0]!.status).toBe('active');
    expect(tokens[0]!.label).toBe('运维客户端');
  });

  it('名称为空 / 超长 → invalid_label', async () => {
    const userId = await makeUser('a@test.local', 'member');
    loginAs(userId, 'a@test.local', 'member');
    const { createMcpTokenAction } = await import('../../app/app/mcp/actions');

    expect(await createMcpTokenAction({ label: '   ', scope: 'query', ttlDays: 90 }))
      .toEqual({ ok: false, error: 'invalid_label' });
    expect(await createMcpTokenAction({ label: 'x'.repeat(65), scope: 'query', ttlDays: 90 }))
      .toEqual({ ok: false, error: 'invalid_label' });
  });

  it('级别参数非法 → invalid_scope', async () => {
    const userId = await makeUser('a@test.local', 'admin');
    loginAs(userId, 'a@test.local', 'admin');
    const { createMcpTokenAction } = await import('../../app/app/mcp/actions');
    expect(await createMcpTokenAction({ label: 'x', scope: 'root', ttlDays: 90 }))
      .toEqual({ ok: false, error: 'invalid_scope' });
  });
});

describe('revokeMcpTokenAction', () => {
  it('只能吊销自己的令牌', async () => {
    const pool = getTestPool();
    const owner = await makeUser('o@test.local', 'member');
    const other = await makeUser('x@test.local', 'member');
    const { createToken } = await import('../../src/lib/mcp/tokens');
    const { record } = await createToken(pool, { userId: owner, label: 'x', scope: 'query' });

    loginAs(other, 'x@test.local', 'member');
    const { revokeMcpTokenAction } = await import('../../app/app/mcp/actions');
    expect(await revokeMcpTokenAction(record.id)).toEqual({ ok: false, error: 'not_found' });

    loginAs(owner, 'o@test.local', 'member');
    expect(await revokeMcpTokenAction(record.id)).toEqual({ ok: true });
    const tokens = await listUserTokens(pool, owner);
    expect(tokens[0]!.status).toBe('revoked');
  });

  it('未登录 → no_session', async () => {
    vi.spyOn(session, 'getActiveSession').mockResolvedValue(undefined);
    const { revokeMcpTokenAction } = await import('../../app/app/mcp/actions');
    expect(await revokeMcpTokenAction(1)).toEqual({ ok: false, error: 'no_session' });
  });
});

describe('管理员重置密码 → 连带吊销 MCP 令牌', () => {
  it('令牌立刻失效（凭据泄露的应急处置要断掉所有凭据）', async () => {
    const pool = getTestPool();
    const adminId = await makeUser('admin@test.local', 'admin');
    const victimId = await makeUser('victim@test.local', 'member');
    const { createToken, resolveToken } = await import('../../src/lib/mcp/tokens');
    const { token } = await createToken(pool, { userId: victimId, label: 'x', scope: 'query' });
    expect(await resolveToken(pool, token)).not.toBeNull();

    vi.spyOn(session, 'getSession').mockResolvedValue({
      userId: adminId,
      email: 'admin@test.local',
      role: 'admin',
    } as Awaited<ReturnType<typeof session.getSession>>);

    const { resetPasswordAction } = await import('../../app/admin/(authed)/users/actions');
    const r = await resetPasswordAction(victimId, 'NewPassword123');
    expect(r.ok).toBe(true);

    const tokens = await listUserTokens(pool, victimId);
    expect(tokens[0]!.status).toBe('revoked');
    expect(await resolveToken(pool, token)).toBeNull();
  });
});
