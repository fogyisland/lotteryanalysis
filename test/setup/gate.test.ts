// test/setup/gate.test.ts
//
// 初始化向导的「口令门」与「重配逃生门」。
//
// 为什么单独测这个：`/setup` 的 server action 必须能在「一个账号都没有」时
// 工作，所以它们没有会话鉴权。谁能调它们，谁就能改写 .env 里的 MYSQL_*，
// 把应用指到自己的库，再在那边注册第一个用户（registerUser 会把首个用户
// 提成 admin）—— 整站接管。这条防线只有一把「服务器上的口令」，所以它的
// 语义（没输/输错/输对、以及已初始化后的死胡同）值得逐条钉死。
import '../_lib/mock-client.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 简易 cookie 罐：输对口令后写一枚 iron-session 密封的「已解锁」cookie。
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

function fd(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

let tmpEnv: string;
let savedEnvFile: string | undefined;
let savedSecret: string | undefined;
let savedReinit: string | undefined;
const savedMysql = new Map<string, string | undefined>();

const MYSQL_KEYS = ['MYSQL_HOST', 'MYSQL_PORT', 'MYSQL_USER', 'MYSQL_PASSWORD', 'MYSQL_DATABASE'];

beforeEach(() => {
  tmpEnv = join(mkdtempSync(join(tmpdir(), 'setup-gate-')), '.env');
  savedEnvFile = process.env.LOTTERY_ENV_FILE;
  process.env.LOTTERY_ENV_FILE = tmpEnv;
  savedSecret = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'x'.repeat(48);
  savedReinit = process.env.LOTTERY_ALLOW_REINIT;
  delete process.env.LOTTERY_ALLOW_REINIT;
  cookieJar.clear();
  for (const key of MYSQL_KEYS) savedMysql.set(key, process.env[key]);
});

afterEach(async () => {
  if (savedEnvFile === undefined) delete process.env.LOTTERY_ENV_FILE;
  else process.env.LOTTERY_ENV_FILE = savedEnvFile;
  if (savedSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = savedSecret;
  if (savedReinit === undefined) delete process.env.LOTTERY_ALLOW_REINIT;
  else process.env.LOTTERY_ALLOW_REINIT = savedReinit;
  for (const key of MYSQL_KEYS) {
    const value = savedMysql.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const { discardSetupToken } = await import('../../src/lib/setup/token');
  discardSetupToken();
  rmSync(tmpEnv, { force: true });
  vi.restoreAllMocks();
});

describe('第 ① 页：必须出示服务器上的口令', () => {
  it('没带口令 → setup_token_required（先校验字段，再要口令）', async () => {
    const { setupDatabaseAction } = await import('../../app/setup/actions');
    // 字段不合法时先报字段错误 —— 这类校验不碰数据库、也不泄露任何东西。
    expect(await setupDatabaseAction(null, fd({ port: '3306', user: 'u', database: 'd' })))
      .toEqual({ ok: false, error: 'invalid_host' });

    expect(await setupDatabaseAction(null, fd({
      host: '127.0.0.1', port: '1', user: 'nobody', password: 'x', database: 'nope',
    }))).toEqual({ ok: false, error: 'setup_token_required' });
  });

  it('口令不对 → setup_token_invalid', async () => {
    const { setupDatabaseAction } = await import('../../app/setup/actions');
    const r = await setupDatabaseAction(null, fd({
      host: '127.0.0.1', port: '1', user: 'nobody', password: 'x', database: 'nope',
      setupToken: 'not-the-token',
    }));
    expect(r).toEqual({ ok: false, error: 'setup_token_invalid' });
  });

  it('口令正确 → 放行到「连库」这一步，并记住已解锁（后面几页不用再输）', async () => {
    const { setupDatabaseAction } = await import('../../app/setup/actions');
    const { currentSetupToken } = await import('../../src/lib/setup/token');
    const r = await setupDatabaseAction(null, fd({
      host: '127.0.0.1', port: '1', user: 'nobody', password: 'x', database: 'nope',
      setupToken: currentSetupToken(),
    }));
    // 走到连接失败 = 已经越过口令门（而不是被门挡住）。
    expect(r).toEqual({ ok: false, error: 'connect_failed' });

    // 第 ② 页不再要求口令：用「两次密码不一致」这种**不碰数据库**的失败
    // 来证明门已经开了。
    const { setupAdminAction } = await import('../../app/setup/actions');
    const r2 = await setupAdminAction(null, fd({
      email: 'a@b.com', password: 'hunter2-correct', confirm: 'different',
    }));
    expect(r2).toEqual({ ok: false, error: 'password_mismatch' });
  });
});

describe('第 ②③④ 页：没解锁一律拒绝', () => {
  it('建管理员 / 网站名称 / 初始化 / 通知：都返回 setup_locked', async () => {
    const {
      setupAdminAction, setupSiteAction, setupInitAction, setupNotifyAction,
    } = await import('../../app/setup/actions');

    expect(await setupAdminAction(null, fd({
      email: 'a@b.com', password: 'hunter2-correct', confirm: 'hunter2-correct',
    }))).toEqual({ ok: false, error: 'setup_locked' });

    expect(await setupSiteAction(null, fd({ siteName: '站点' })))
      .toEqual({ ok: false, error: 'setup_locked' });

    expect(await setupInitAction(null, new FormData()))
      .toEqual({ ok: false, error: 'setup_locked' });

    expect(await setupNotifyAction(null, fd({ wecomUrl: 'https://qyapi.weixin.qq.com/send?key=abc' })))
      .toEqual({ ok: false, error: 'setup_locked' });
  });
});

describe('已初始化 + 库连不上：死胡同的逃生门', () => {
  function pointDbAtDeadPort(): void {
    process.env.MYSQL_HOST = '127.0.0.1';
    process.env.MYSQL_PORT = '1';
    process.env.MYSQL_USER = 'nobody';
    process.env.MYSQL_PASSWORD = 'x';
    process.env.MYSQL_DATABASE = 'nope';
  }

  it('没有 LOTTERY_ALLOW_REINIT → reinit_requires_flag（不能拿「连不上」当通行证）', async () => {
    const { setupDatabaseAction } = await import('../../app/setup/actions');
    const { markSetupCompletedInEnvFile, isSetupCompletedInEnvFile } =
      await import('../../src/lib/db/setup-config');
    const { currentSetupToken } = await import('../../src/lib/setup/token');
    markSetupCompletedInEnvFile();
    pointDbAtDeadPort();

    const r = await setupDatabaseAction(null, fd({
      host: '127.0.0.1', port: '1', user: 'nobody', password: 'x', database: 'nope',
      setupToken: currentSetupToken(),
    }));
    expect(r).toEqual({ ok: false, error: 'reinit_requires_flag' });
    // 标记不能被悄悄清掉：库抖一下就把守卫降级成空，等于没有守卫。
    expect(isSetupCompletedInEnvFile()).toBe(true);
  });

  it('显式打开 LOTTERY_ALLOW_REINIT=1 → 允许重配并清掉标记', async () => {
    const { setupDatabaseAction } = await import('../../app/setup/actions');
    const { markSetupCompletedInEnvFile, isSetupCompletedInEnvFile } =
      await import('../../src/lib/db/setup-config');
    const { currentSetupToken } = await import('../../src/lib/setup/token');
    markSetupCompletedInEnvFile();
    pointDbAtDeadPort();
    process.env.LOTTERY_ALLOW_REINIT = '1';

    const r = await setupDatabaseAction(null, fd({
      host: '127.0.0.1', port: '1', user: 'nobody', password: 'x', database: 'nope',
      setupToken: currentSetupToken(),
    }));
    expect(r).toEqual({ ok: false, error: 'connect_failed' });
    expect(isSetupCompletedInEnvFile()).toBe(false);
  });
});
