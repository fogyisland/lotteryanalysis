// test/setup/proxy-guard.test.ts
//
// 「系统还没初始化 → 把用户送去 /setup」这条守卫。
//
// 为什么要有：首页是纯营销页（读本地文案，不查库），没配数据库时也能正常渲染
// —— 用户会以为部署成功了，实际后面每个功能都是空的。第一次部署最该看到的是
// 初始化向导。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

// admin-guard 需要 SESSION_SECRET
process.env.SESSION_SECRET = 'a'.repeat(64);

import * as dbConfig from '../../src/lib/db/config';
import { proxy } from '../../proxy';

function makeReq(path: string): NextRequest {
  return new NextRequest(new URL(path, 'http://localhost:6660'));
}

function mockConfigured(configured: boolean): void {
  vi.spyOn(dbConfig, 'isDbConfigured').mockReturnValue(configured);
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('未初始化时的守卫', () => {
  it('首页 → 重定向到 /setup', async () => {
    mockConfigured(false);
    const res = await proxy(makeReq('/'));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('/setup');
  });

  it('数据页（/game/ssq）→ 重定向到 /setup', async () => {
    mockConfigured(false);
    const res = await proxy(makeReq('/game/ssq'));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('/setup');
  });

  it('/setup 本身放行（否则会自己重定向自己 → 死循环）', async () => {
    mockConfigured(false);
    const res = await proxy(makeReq('/setup'));
    expect(res.headers.get('location')).toBeNull();
  });

  it('/setup 的子路径也放行', async () => {
    mockConfigured(false);
    const res = await proxy(makeReq('/setup/step'));
    expect(res.headers.get('location')).toBeNull();
  });

  it('API 不重定向（客户端要的是 JSON 错误，不是 302 到 HTML）', async () => {
    mockConfigured(false);
    const res = await proxy(makeReq('/api/mcp'));
    expect(res.headers.get('location')).toBeNull();
  });

  it('静态资源不重定向', async () => {
    mockConfigured(false);
    const res = await proxy(makeReq('/favicon.ico'));
    expect(res.headers.get('location')).toBeNull();
  });
});

describe('已初始化时', () => {
  it('首页正常放行', async () => {
    mockConfigured(true);
    const res = await proxy(makeReq('/'));
    expect(res.headers.get('location')).toBeNull();
  });

  it('未登录访问 /admin 仍然跳登录（原有守卫不受影响）', async () => {
    mockConfigured(true);
    const res = await proxy(makeReq('/admin'));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('/admin/login');
  });
});
