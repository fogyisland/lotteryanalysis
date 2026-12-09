import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockGetIronSession = vi.fn();
vi.mock('iron-session', () => ({
  getIronSession: (...args: unknown[]) => mockGetIronSession(...args),
}));

process.env.SESSION_SECRET = 'a'.repeat(64);

import { checkStageAuth, readSession } from '../../src/lib/auth/admin-guard';

function req(path: string): NextRequest {
  return new NextRequest(new URL(path, 'http://localhost:6660'));
}

async function withSession(session: Record<string, unknown>) {
  mockGetIronSession.mockResolvedValue(session);
}

beforeEach(() => mockGetIronSession.mockReset());

describe('三阶段鉴权 checkStageAuth', () => {
  it('未登录访问个人区 /app → 重定向登录页', async () => {
    await withSession({});
    const res = await checkStageAuth(req('/app'));
    expect(res).toBeDefined();
    expect(res!.headers.get('location')).toContain('/admin/login');
  });

  it('已登录 member 可进个人区', async () => {
    await withSession({ userId: 1, email: 'u@x.com', role: 'member', createdAt: 1 });
    expect(await checkStageAuth(req('/app/games'))).toBeUndefined();
  });

  it('已登录 admin 可进个人区', async () => {
    await withSession({ userId: 1, email: 'u@x.com', role: 'admin', createdAt: 1 });
    expect(await checkStageAuth(req('/app'))).toBeUndefined();
  });

  it('member 访问后台 /admin → 重定向个人区并带 admin_only 提示', async () => {
    await withSession({ userId: 1, email: 'u@x.com', role: 'member', createdAt: 1 });
    const res = await checkStageAuth(req('/admin'));
    expect(res).toBeDefined();
    const location = res!.headers.get('location') ?? '';
    expect(location).toContain('/app');
    expect(location).toContain('notice=admin_only');
  });

  it('admin 访问后台 /admin → 放行', async () => {
    await withSession({ userId: 1, email: 'u@x.com', role: 'admin', createdAt: 1 });
    expect(await checkStageAuth(req('/admin/settings'))).toBeUndefined();
  });

  it('未登录访问后台 → 重定向登录页', async () => {
    await withSession({});
    const res = await checkStageAuth(req('/admin'));
    expect(res!.headers.get('location')).toContain('/admin/login');
  });

  it('登录页永远放行', async () => {
    expect(await checkStageAuth(req('/admin/login'))).toBeUndefined();
    expect(mockGetIronSession).not.toHaveBeenCalled();
  });

  it('公开首页不经过守卫', async () => {
    expect(await checkStageAuth(req('/'))).toBeUndefined();
  });
});

describe('readSession 兼容', () => {
  it('旧会话无 role → 视为 member', async () => {
    await withSession({ userId: 1, email: 'u@x.com', createdAt: 1 });
    const s = await readSession(req('/app'));
    expect(s?.role).toBe('member');
  });

  it('无 userId → undefined', async () => {
    await withSession({ role: 'admin' });
    expect(await readSession(req('/app'))).toBeUndefined();
  });
});
