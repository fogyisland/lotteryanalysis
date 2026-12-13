// test/setup/proxy-guard.test.ts
//
// 「初始化没走完 → 把用户送去 /setup」这条守卫。
//
// 为什么要有：首页是纯营销页（读本地文案，不查库），所以**只要 .env 里填了
// MYSQL_* 就能正常渲染** —— 用户会以为部署成功了，实际种子数据一行都没写、
// 历史数据一期没导，进去是个空站点（实测踩过：填完连接参数就进了首页）。
//
// 判据是「向导有没有走完」（.env 里的 SETUP_COMPLETED 标记），
// **不是**「数据库配没配」—— 后者回答的是「能不能连上库」，不是「能不能用了」。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

// admin-guard 需要 SESSION_SECRET
process.env.SESSION_SECRET = 'a'.repeat(64);

import * as setupConfig from '../../src/lib/db/setup-config';
import { proxy } from '../../proxy';

function makeReq(path: string): NextRequest {
  return new NextRequest(new URL(path, 'http://localhost:6660'));
}

/** mock「初始化有没有走完」。 */
function mockInitialized(initialized: boolean): void {
  vi.spyOn(setupConfig, 'isSetupCompletedInEnvFile').mockReturnValue(initialized);
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('初始化没走完时的守卫', () => {
  it('首页 → 重定向到 /setup', async () => {
    mockInitialized(false);
    const res = await proxy(makeReq('/'));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('/setup');
  });

  it('数据页（/game/ssq）→ 重定向到 /setup', async () => {
    mockInitialized(false);
    const res = await proxy(makeReq('/game/ssq'));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('/setup');
  });

  it('后台（/admin）→ 重定向到 /setup（不是登录页 —— 站点根本还没初始化）', async () => {
    mockInitialized(false);
    const res = await proxy(makeReq('/admin'));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('/setup');
  });

  it('/setup 本身放行（否则会自己重定向自己 → 死循环）', async () => {
    mockInitialized(false);
    const res = await proxy(makeReq('/setup'));
    expect(res.headers.get('location')).toBeNull();
  });

  it('/setup 的子路径也放行', async () => {
    mockInitialized(false);
    const res = await proxy(makeReq('/setup/step'));
    expect(res.headers.get('location')).toBeNull();
  });

  it('登录页放行（并列的初始化入口：首个注册账号即管理员）', async () => {
    // 不豁免它的话，这条路走不通：注册完会被弹回 /setup，
    // 而向导要等第 ④ 页才写「初始化完成」标记 —— 管理员永远进不去后台。
    mockInitialized(false);
    const res = await proxy(makeReq('/admin/login'));
    expect(res.headers.get('location')).toBeNull();
  });

  it('API 不重定向（客户端要的是 JSON 错误，不是 302 到 HTML）', async () => {
    mockInitialized(false);
    const res = await proxy(makeReq('/api/mcp'));
    expect(res.headers.get('location')).toBeNull();
  });

  it('静态资源不重定向', async () => {
    mockInitialized(false);
    const res = await proxy(makeReq('/favicon.ico'));
    expect(res.headers.get('location')).toBeNull();
  });
});

describe('初始化完成后', () => {
  it('首页正常放行', async () => {
    mockInitialized(true);
    const res = await proxy(makeReq('/'));
    expect(res.headers.get('location')).toBeNull();
  });

  it('未登录访问 /admin 仍然跳登录（原有守卫不受影响）', async () => {
    mockInitialized(true);
    const res = await proxy(makeReq('/admin'));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('/admin/login');
  });
});
