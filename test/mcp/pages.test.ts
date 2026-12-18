// MCP 令牌页面 SSR：个人空间页 + 后台页。
import '../_lib/mock-client.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import * as session from '../../src/lib/auth/session';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { createToken } from '../../src/lib/mcp/tokens';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));

// 页面用到的 app/lib/session.ts 带 'import "server-only"' 标记（防止误用在客户端
// 组件），这个包在测试环境里解析不到 —— 空实现即可。
vi.mock('server-only', () => ({}));

// 两个页面都把客户端组件（用 useState/useTransition）换掉，
// 让 async server component 能退化成同步 renderToString。
vi.mock('../../app/app/mcp/TokenManager', () => ({
  TokenManager: ({ tokens, canManage }: { tokens: Array<{ id: number; label: string; scope: string }>; canManage: boolean }) =>
    createElement('section', { 'data-testid': 'token-manager' },
      createElement('span', null, `canManage=${canManage}`),
      ...tokens.map((t) => createElement('span', { key: t.id }, `${t.label}:${t.scope}`)),
    ),
}));

vi.mock('../../app/admin/(authed)/mcp/AdminTokenTable', () => ({
  AdminTokenTable: ({ tokens }: { tokens: Array<{ id: number; label: string; email: string; scope: string }> }) =>
    createElement('section', { 'data-testid': 'admin-token-table' },
      ...tokens.map((t) => createElement('span', { key: t.id }, `${t.email}/${t.label}/${t.scope}`)),
    ),
}));

async function makeUser(email: string, role: 'admin' | 'member'): Promise<number> {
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe('个人空间 /app/mcp', () => {
  it('渲染我的令牌，并按角色决定能不能申请管理级', async () => {
    const pool = getTestPool();
    const userId = await makeUser('me@test.local', 'admin');
    await createToken(pool, { userId, label: '我的查询令牌', scope: 'query' });
    await createToken(pool, { userId, label: '我的管理令牌', scope: 'manage' });

    vi.spyOn(session, 'getActiveSession').mockResolvedValue({
      userId,
      email: 'me@test.local',
      role: 'admin',
    } as Awaited<ReturnType<typeof session.getActiveSession>>);

    const { default: Page } = await import('../../app/app/mcp/page');
    const html = renderToString(await Page());

    expect(html).toContain('data-testid="token-manager"');
    expect(html).toContain('我的查询令牌:query');
    expect(html).toContain('我的管理令牌:manage');
    expect(html).toContain('canManage=true');
  });

  it('普通成员看不到管理级选项', async () => {
    const pool = getTestPool();
    const userId = await makeUser('member@test.local', 'member');
    await createToken(pool, { userId, label: '只读令牌', scope: 'query' });

    vi.spyOn(session, 'getActiveSession').mockResolvedValue({
      userId,
      email: 'member@test.local',
      role: 'member',
    } as Awaited<ReturnType<typeof session.getActiveSession>>);

    const { default: Page } = await import('../../app/app/mcp/page');
    const html = renderToString(await Page());

    expect(html).toContain('只读令牌:query');
    expect(html).toContain('canManage=false');
  });

  it('未登录 → 重定向到登录页', async () => {
    vi.spyOn(session, 'getActiveSession').mockResolvedValue(undefined);
    const { default: Page } = await import('../../app/app/mcp/page');
    await expect(Page()).rejects.toThrow('REDIRECT:/admin/login');
  });
});

describe('后台 /admin/mcp', () => {
  it('列出全部令牌（含持有人与级别）', async () => {
    const pool = getTestPool();
    const a = await makeUser('a@test.local', 'member');
    const b = await makeUser('b@test.local', 'admin');
    await createToken(pool, { userId: a, label: 'A的令牌', scope: 'query' });
    await createToken(pool, { userId: b, label: 'B的令牌', scope: 'manage' });

    const { default: Page } = await import('../../app/admin/(authed)/mcp/page');
    const html = renderToString(await Page());

    expect(html).toContain('data-testid="admin-token-table"');
    expect(html).toContain('a@test.local/A的令牌/query');
    expect(html).toContain('b@test.local/B的令牌/manage');
  });
});
