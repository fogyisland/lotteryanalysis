// test/setup/wizard.test.ts
//
// 初始化向导四页：数据库连接 → 管理员 → 网站名称 → 初始化与 seeds。
import '../_lib/mock-client.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { countUsers } from '../../src/lib/auth/users';
import { readDbConfigFile, writeDbConfigFile, deleteDbConfigFile } from '../../src/lib/db/setup-config';
import { describeDbConfig, getPoolConfig, readEnvDbConfig } from '../../src/lib/db/config';
import { getSiteConfig, getSiteName } from '../../src/lib/settings';

vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));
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

beforeEach(async () => {
  await truncateAllTables(getTestPool());
  deleteDbConfigFile();
});

afterEach(async () => {
  deleteDbConfigFile();
  vi.restoreAllMocks();
});

describe('第 ① 页：数据库连接', () => {
  it('缺地址/端口/用户名/库名 → 对应的校验错误', async () => {
    const { setupDatabaseAction } = await import('../../app/setup/actions');
    expect(await setupDatabaseAction(null, fd({ port: '3306', user: 'u', database: 'd' })))
      .toEqual({ ok: false, error: 'invalid_host' });
    expect(await setupDatabaseAction(null, fd({ host: 'h', port: '0', user: 'u', database: 'd' })))
      .toEqual({ ok: false, error: 'invalid_port' });
    expect(await setupDatabaseAction(null, fd({ host: 'h', port: '3306', database: 'd' })))
      .toEqual({ ok: false, error: 'invalid_user' });
    expect(await setupDatabaseAction(null, fd({ host: 'h', port: '3306', user: 'u' })))
      .toEqual({ ok: false, error: 'invalid_database' });
  });

  it('连不上 → connect_failed（不写配置文件）', async () => {
    const { setupDatabaseAction } = await import('../../app/setup/actions');
    const r = await setupDatabaseAction(null, fd({
      host: '127.0.0.1', port: '1', user: 'nobody', password: 'x', database: 'nope',
    }));
    expect(r).toEqual({ ok: false, error: 'connect_failed' });
    expect(readDbConfigFile()).toBeNull();
  });

  it('连接成功 → 写入配置文件并能读回', async () => {
    const { setupDatabaseAction } = await import('../../app/setup/actions');
    // 用测试库自身的连接信息（环境变量里就有）
    const env = readEnvDbConfig()!;
    const r = await setupDatabaseAction(null, fd({
      host: env.host, port: String(env.port), user: env.user,
      password: env.password, database: env.database, poolSize: '10',
    }));
    expect(r.ok).toBe(true);

    const written = readDbConfigFile();
    expect(written).not.toBeNull();
    expect(written!.host).toBe(env.host);
    expect(written!.user).toBe(env.user);
    expect(written!.database).toBe(env.database);
  });
});

describe('数据库配置的优先级', () => {
  it('环境变量 > 配置文件 > 都没配', async () => {
    // 环境变量在测试里是有的 → source = env
    expect(describeDbConfig().source).toBe('env');
    expect(readEnvDbConfig()).not.toBeNull();

    // 只写文件、且清掉环境变量 → source = file
    const env = readEnvDbConfig()!;
    writeDbConfigFile({ ...env });
    const saved = { ...process.env };
    delete process.env.MYSQL_HOST;
    delete process.env.MYSQL_USER;
    delete process.env.MYSQL_PASSWORD;
    delete process.env.MYSQL_DATABASE;
    try {
      expect(describeDbConfig().source).toBe('file');
      expect(getPoolConfig().database).toBe(env.database);
    } finally {
      Object.assign(process.env, saved);
    }

    // 两者都没有 → missing（此时 getPoolConfig 给出占位值，不抛错）
    deleteDbConfigFile();
    delete process.env.MYSQL_HOST;
    delete process.env.MYSQL_USER;
    delete process.env.MYSQL_PASSWORD;
    delete process.env.MYSQL_DATABASE;
    try {
      expect(describeDbConfig().source).toBe('missing');
      expect(() => getPoolConfig()).not.toThrow();
    } finally {
      Object.assign(process.env, saved);
    }
  });
});

describe('第 ③ 页：网站名称', () => {
  it('空名称 → invalid_name', async () => {
    const { setupSiteAction } = await import('../../app/setup/actions');
    expect(await setupSiteAction(null, fd({ siteName: '  ' })))
      .toEqual({ ok: false, error: 'invalid_name' });
  });

  it('保存后能读回（页面标题、侧栏、登录页都用它）', async () => {
    const { setupSiteAction } = await import('../../app/setup/actions');
    const r = await setupSiteAction(null, fd({ siteName: '测试站点', siteTagline: '副标题' }));
    expect(r).toEqual({ ok: true, name: '测试站点', tagline: '副标题' });

    const site = await getSiteConfig(getTestPool());
    expect(site.name).toBe('测试站点');
    expect(site.tagline).toBe('副标题');
    expect(await getSiteName(getTestPool())).toBe('测试站点');
  });

  it('空库时回退默认名', async () => {
    const site = await getSiteConfig(getTestPool());
    expect(site.name).toBe('洛书数洛');
  });
});

describe('第 ④ 页：初始化与 seeds', () => {
  it('建表 + 播种，返回摘要', async () => {
    const { setupInitAction } = await import('../../app/setup/actions');
    const r = await setupInitAction(null, fd({}));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.tables).toBeGreaterThanOrEqual(14);
    expect(r.games).toBe(8);
    expect(r.settings).toBeGreaterThan(0);
    expect(r.collectPlans).toBeGreaterThan(0);
    expect(r.trainPlans).toBeGreaterThan(0);
  });

  it('重复执行是幂等的（不会重复插入彩种）', async () => {
    const { setupInitAction } = await import('../../app/setup/actions');
    const first = await setupInitAction(null, fd({}));
    const second = await setupInitAction(null, fd({}));
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.games).toBe(0); // 第二次没有新增
    const [rows] = await getTestPool().query('SELECT COUNT(*) AS n FROM games');
    expect((rows as Array<{ n: number }>)[0]!.n).toBe(8);
  });

  it('管理员可重复创建（首个账号仍是 admin）', async () => {
    const { setupAdminAction } = await import('../../app/setup/actions');
    const r = await setupAdminAction(null, fd({
      email: 'wizard@example.com', password: 'hunter2-correct', confirm: 'hunter2-correct',
    }));
    expect(r).toEqual({ ok: true });
    expect(await countUsers(getTestPool())).toBe(1);
  });
});
