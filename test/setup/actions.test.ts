import '../_lib/mock-client.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { countUsers } from '../../src/lib/auth/users';

vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('../../src/lib/auth/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/auth/session')>();
  return { ...actual, createSession: vi.fn(async () => {}) };
});

// setup action 里的 redirect 在测试环境会抛 NEXT_REDIRECT；setupAdminAction 本身不 redirect
const pool = getTestPool;

beforeEach(async () => {
  await truncateAllTables(pool());
});

afterEach(() => vi.restoreAllMocks());

function fd(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

describe('setupAdminAction', () => {
  it('创建首个管理员并建立会话', async () => {
    const { setupAdminAction } = await import('../../app/setup/actions');
    const r = await setupAdminAction(null, fd({
      email: 'first@example.com',
      password: 'hunter2-correct',
      confirm: 'hunter2-correct',
    }));
    expect(r).toEqual({ ok: true });
    expect(await countUsers(pool())).toBe(1);
  });

  it('两次密码不一致 → password_mismatch', async () => {
    const { setupAdminAction } = await import('../../app/setup/actions');
    const r = await setupAdminAction(null, fd({
      email: 'first@example.com', password: 'hunter2-correct', confirm: 'different-pass',
    }));
    expect(r).toEqual({ ok: false, error: 'password_mismatch' });
    expect(await countUsers(pool())).toBe(0);
  });

  it('密码过短 → password_too_short', async () => {
    const { setupAdminAction } = await import('../../app/setup/actions');
    const r = await setupAdminAction(null, fd({
      email: 'first@example.com', password: 'short', confirm: 'short',
    }));
    expect(r).toEqual({ ok: false, error: 'password_too_short' });
  });

  it('已有用户时拒绝重复初始化', async () => {
    const { registerUser } = await import('../../src/lib/auth/users');
    await registerUser(pool(), 'existing@example.com', 'hunter2-correct');
    const { setupAdminAction } = await import('../../app/setup/actions');
    const r = await setupAdminAction(null, fd({
      email: 'second@example.com', password: 'hunter2-correct', confirm: 'hunter2-correct',
    }));
    expect(r).toEqual({ ok: false, error: 'already_initialized' });
    expect(await countUsers(pool())).toBe(1);
  });
});

describe('setupNotifyAction', () => {
  it('企微地址非法 → invalid_wecom', async () => {
    const { setupNotifyAction } = await import('../../app/setup/actions');
    const r = await setupNotifyAction(null, fd({ wecomUrl: 'not-a-url' }));
    expect(r).toEqual({ ok: false, error: 'invalid_wecom' });
  });

  it('合法企微地址 → 写入 notify 配置', async () => {
    const { setupNotifyAction } = await import('../../app/setup/actions');
    const { getNotifyConfig } = await import('../../src/lib/settings');
    const r = await setupNotifyAction(null, fd({
      wecomUrl: 'https://qyapi.weixin.qq.com/send?key=abc',
    }));
    expect(r).toEqual({ ok: true });
    const cfg = await getNotifyConfig(pool());
    expect(cfg.channels).toHaveLength(1);
    expect(cfg.channels[0]!.enabled).toBe(true);
  });

  it('合法 SMTP → 写入 smtp 配置', async () => {
    const { setupNotifyAction } = await import('../../app/setup/actions');
    const { getSmtpConfig } = await import('../../src/lib/settings');
    const r = await setupNotifyAction(null, fd({
      smtpHost: 'smtp.x.com', smtpPort: '465',
      smtpUser: 'u', smtpPass: 'p', smtpFrom: 'a@b.c', smtpTo: 'x@y.com, z@y.com',
    }));
    expect(r).toEqual({ ok: true });
    const cfg = await getSmtpConfig(pool());
    expect(cfg.enabled).toBe(true);
    expect(cfg.secure).toBe(true);
    expect(cfg.to).toEqual(['x@y.com', 'z@y.com']);
  });

  it('全部留空 → 不写任何配置但仍 ok', async () => {
    const { setupNotifyAction } = await import('../../app/setup/actions');
    const { getNotifyConfig, getSmtpConfig } = await import('../../src/lib/settings');
    const r = await setupNotifyAction(null, fd({}));
    expect(r).toEqual({ ok: true });
    expect((await getNotifyConfig(pool())).channels).toEqual([]);
    expect((await getSmtpConfig(pool())).enabled).toBe(false);
  });
});
