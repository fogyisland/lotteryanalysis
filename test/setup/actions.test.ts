import '../_lib/mock-client.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { countUsers } from '../../src/lib/auth/users';

// 简易 cookie 罐：向导的「已解锁」证明是一枚 iron-session 密封 cookie。
// 真实运行时由浏览器持有；这里是服务端的 cookies() 读写面，测试里换成内存 Map。
const cookieJar = vi.hoisted(() => new Map<string, string>());
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({
    get: (name: string) => {
      const value = cookieJar.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string) => { cookieJar.set(name, value); },
    delete: (name: string) => { cookieJar.delete(name); },
  })),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('../../src/lib/auth/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/auth/session')>();
  return { ...actual, createSession: vi.fn(async () => {}) };
});

// setup action 里的 redirect 在测试环境会抛 NEXT_REDIRECT；setupAdminAction 本身不 redirect
const pool = getTestPool;

// 第 ④ 页会把「初始化完成」标记写进 .env —— 必须指向临时文件，
// 否则会写进仓库真的 .env（把本机的 /setup 也标成「已完成」）。
let tmpEnv: string;
let savedEnvFile: string | undefined;
let savedSecret: string | undefined;

beforeEach(async () => {
  await truncateAllTables(pool());
  tmpEnv = join(mkdtempSync(join(tmpdir(), 'setup-actions-')), '.env');
  savedEnvFile = process.env.LOTTERY_ENV_FILE;
  process.env.LOTTERY_ENV_FILE = tmpEnv;
  cookieJar.clear();

  // 这些用例测的是「第 ②③④ 页的业务逻辑」，所以直接具备「已在第 ① 页
  // 输入过口令」的前提（真实流程由 app/setup/actions.ts 的 token 门负责，
  // 那些语义在 test/setup/gate.test.ts 里单独覆盖）。
  //
  // 固定一把 SESSION_SECRET：证明 cookie 用它密封，而 ensureSessionSecret()
  // 在已有可用密钥时**不会**往临时 .env 里写东西（下面有断言 .env 为空的用例）。
  savedSecret = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'x'.repeat(48);
  const { grantSetupProof } = await import('../../src/lib/setup/token');
  await grantSetupProof();
});

afterEach(() => {
  if (savedEnvFile === undefined) delete process.env.LOTTERY_ENV_FILE;
  else process.env.LOTTERY_ENV_FILE = savedEnvFile;
  if (savedSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = savedSecret;
  rmSync(tmpEnv, { force: true });
  vi.restoreAllMocks();
});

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

  it('初始化**已走完**时拒绝重复初始化（判据是 .env 的 SETUP_COMPLETED 标记）', async () => {
    const { setupAdminAction } = await import('../../app/setup/actions');
    const { markSetupCompletedInEnvFile } = await import('../../src/lib/db/setup-config');
    markSetupCompletedInEnvFile();

    const r = await setupAdminAction(null, fd({
      email: 'second@example.com', password: 'hunter2-correct', confirm: 'hunter2-correct',
    }));
    expect(r).toEqual({ ok: false, error: 'already_initialized' });
    expect(await countUsers(pool())).toBe(0);
  });

  it('已经有用户但初始化**没走完**时，仍允许建管理员（否则向导把自己锁死）', async () => {
    const { registerUser } = await import('../../src/lib/auth/users');
    await registerUser(pool(), 'existing@example.com', 'hunter2-correct');
    const { setupAdminAction } = await import('../../app/setup/actions');
    const r = await setupAdminAction(null, fd({
      email: 'second@example.com', password: 'hunter2-correct', confirm: 'hunter2-correct',
    }));
    // 第 ② 页自己就要建管理员 —— 拿「有没有用户」当判据会让人点完就跳走。
    expect(r).toEqual({ ok: true });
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
