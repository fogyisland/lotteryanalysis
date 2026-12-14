// test/setup/wizard.test.ts
//
// 初始化向导四页：数据库连接 → 管理员 → 网站名称 → 初始化与 seeds。
import '../_lib/mock-client.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { countUsers } from '../../src/lib/auth/users';
import {
  parseEnvFile, readEnvFile, updateEnvFile, dbEnvValues, envFilePath,
} from '../../src/lib/db/setup-config';
import {
  describeDbConfig, getPoolConfig, readEnvDbConfig, clearDbConnectionOverride,
} from '../../src/lib/db/config';
import { getSiteConfig, getSiteName } from '../../src/lib/settings';

// 简易 cookie 罐：向导第 ① 页输对口令后会写一枚「已解锁」的密封 cookie，
// 后面几页靠它放行。真实运行时在浏览器里；测试里换成内存 Map。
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
let savedSecret: string | undefined;

beforeEach(async () => {
  await truncateAllTables(getTestPool());
  // 指向临时 .env：向导写的是部署目录下的 .env，不能写到仓库真的 .env 上。
  tmpEnv = join(mkdtempSync(join(tmpdir(), 'lottery-env-')), '.env');
  process.env.LOTTERY_ENV_FILE = tmpEnv;
  clearDbConnectionOverride();
  cookieJar.clear();

  // 第 ②③④ 页的用例默认「已经在第 ① 页输过口令」；口令门本身在
  // test/setup/gate.test.ts 里单独覆盖。
  //
  // 固定一把 SESSION_SECRET：已有可用密钥时 ensureSessionSecret() 不会
  // 往临时 .env 里写，下面「连不上时 .env 仍为空」之类的断言才成立。
  savedSecret = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'x'.repeat(48);
  const { grantSetupProof } = await import('../../src/lib/setup/token');
  await grantSetupProof();
});

afterEach(async () => {
  delete process.env.LOTTERY_ENV_FILE;
  clearDbConnectionOverride();
  if (savedSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = savedSecret;
  rmSync(tmpEnv, { force: true });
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

  it('连不上 → connect_failed（不写 .env）', async () => {
    const { setupDatabaseAction } = await import('../../app/setup/actions');
    const r = await setupDatabaseAction(null, fd({
      host: '127.0.0.1', port: '1', user: 'nobody', password: 'x', database: 'nope',
    }));
    expect(r).toEqual({ ok: false, error: 'connect_failed' });
    expect(readEnvFile()).toEqual({});
  });

  it('连接成功 → 写进 .env 并保留文件里其它键', async () => {
    const { setupDatabaseAction } = await import('../../app/setup/actions');
    // 先放一个别的键，验证不会被冲掉
    updateEnvFile({ SESSION_SECRET: 'keep-me' });

    const env = readEnvDbConfig()!;
    const r = await setupDatabaseAction(null, fd({
      host: env.host, port: String(env.port), user: env.user,
      password: env.password, database: env.database, poolSize: '10',
    }));
    expect(r.ok).toBe(true);

    const written = readEnvFile();
    expect(written.SESSION_SECRET).toBe('keep-me');
    expect(written.MYSQL_HOST).toBe(env.host);
    expect(written.MYSQL_USER).toBe(env.user);
    expect(written.MYSQL_DATABASE).toBe(env.database);
    // 写进 .env 后，进程内立刻生效（环境变量是启动时读的）
    expect(describeDbConfig().source).toBe('override');
  });

  it('.env 写不进去 → 非致命警告（连接通了，向导继续往下走）', async () => {
    const { setupDatabaseAction } = await import('../../app/setup/actions');
    // 指向一个不存在的目录 → 原子写与就地覆写都会 ENOENT
    process.env.LOTTERY_ENV_FILE = join(tmpEnv, 'no-such-dir', '.env');

    const env = readEnvDbConfig()!;
    const r = await setupDatabaseAction(null, fd({
      host: env.host, port: String(env.port), user: env.user,
      password: env.password, database: env.database, poolSize: '10',
    }));

    // 写不进去**不是死路**：当前进程用上新配置，向导继续（只是提醒重启后会丢）。
    // 早先这里直接 return，把向导永久卡在第 ① 页 —— 而且没建密钥、没建表，
    // 错误提示却说「当前进程已生效」，其实什么都没生效。
    expect(r.ok).toBe(true);
    expect(r.ok && r.warning).toBe('env_write_failed');
    // 写失败也要让当前进程用上新配置（否则用户得手动重启）
    expect(describeDbConfig().source).toBe('override');
  });
});

describe('.env 解析与更新', () => {
  it('解析：注释、空行、export、引号、行尾注释', () => {
    const parsed = parseEnvFile([
      '# 注释',
      '',
      'MYSQL_HOST=db.local',
      'export MYSQL_PORT=3307',
      'SESSION_SECRET="abc#123"',
      "OTHER='x y'",
      'PLAIN=value # 行尾注释',
      'BAD_LINE',
    ].join('\n'));
    expect(parsed.MYSQL_HOST).toBe('db.local');
    expect(parsed.MYSQL_PORT).toBe('3307');
    expect(parsed.SESSION_SECRET).toBe('abc#123');
    expect(parsed.OTHER).toBe('x y');
    expect(parsed.PLAIN).toBe('value');
    expect(parsed.BAD_LINE).toBeUndefined();
  });

  it('更新同名键：只保留第一处，值被替换，其它键不动', () => {
    updateEnvFile({ MYSQL_HOST: 'new-host', NEW_KEY: 'v' });
    updateEnvFile({ MYSQL_HOST: 'newer-host' });
    const values = readEnvFile();
    expect(values.MYSQL_HOST).toBe('newer-host');
    expect(values.NEW_KEY).toBe('v');
    // 文件里 MYSQL_HOST 只出现一次
    const content = readFileSync(envFilePath(), 'utf8');
    expect(content.match(/^MYSQL_HOST=/gm)?.length).toBe(1);
  });

  it('dbEnvValues 覆盖连接所需的六个键', () => {
    const values = dbEnvValues({
      host: 'h', port: 3306, user: 'u', password: 'p', database: 'd', poolSize: 10,
    });
    expect(Object.keys(values).sort()).toEqual([
      'MYSQL_DATABASE', 'MYSQL_HOST', 'MYSQL_PASSWORD', 'MYSQL_POOL_SIZE', 'MYSQL_PORT', 'MYSQL_USER',
    ]);
  });
});

describe('数据库配置的优先级', () => {
  it('MYSQL_PORT 非法 → 描述用的接口不抛，取连接参数的接口抛', () => {
    const saved = process.env.MYSQL_PORT;
    process.env.MYSQL_PORT = 'abc';
    try {
      // 页面要显示当前配置 —— 不能因为一个错别字就 500
      expect(() => describeDbConfig()).not.toThrow();
      expect(describeDbConfig().source).toBe('env');
      expect(describeDbConfig().config?.port).toBe(3306);
      // 真正建连接池时仍然要炸（fail-fast）
      expect(() => getPoolConfig()).toThrow(/MYSQL_PORT/);
    } finally {
      if (saved === undefined) delete process.env.MYSQL_PORT;
      else process.env.MYSQL_PORT = saved;
    }
  });

  it('进程内覆盖 > 环境变量 > .env 文件 > 都没配', async () => {
    const env = readEnvDbConfig()!;
    // 环境变量在测试里是有的 → source = env
    expect(describeDbConfig().source).toBe('env');

    // 只写 .env、且清掉环境变量 → source = file
    updateEnvFile(dbEnvValues(env));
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

    // 都没有 → missing（此时 getPoolConfig 给出占位值，不抛错）
    rmSync(envFilePath(), { force: true });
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
    expect(r.tables).toBeGreaterThanOrEqual(15);
    expect(r.games).toBe(8);
    expect(r.settings).toBeGreaterThan(0);
    expect(r.collectPlans).toBeGreaterThan(0);
    expect(r.trainPlans).toBeGreaterThan(0);
    // 超时要放宽：第 ④ 页现在会**真的导入历史数据包**（种子搜索路径里有
    // data/backups），38,543 期入库要几十秒（默认 20 秒会超时）。
  }, 180_000);

  it('重复执行是幂等的（不会重复插入彩种）', async () => {
    const { setupInitAction } = await import('../../app/setup/actions');
    const first = await setupInitAction(null, fd({}));
    const second = await setupInitAction(null, fd({}));
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.games).toBe(0); // 第二次没有新增
    const [rows] = await getTestPool().query('SELECT COUNT(*) AS n FROM games');
    expect((rows as Array<{ n: number }>)[0]!.n).toBe(8);
  }, 180_000);

  it('管理员可重复创建（首个账号仍是 admin）', async () => {
    const { setupAdminAction } = await import('../../app/setup/actions');
    const r = await setupAdminAction(null, fd({
      email: 'wizard@example.com', password: 'hunter2-correct', confirm: 'hunter2-correct',
    }));
    expect(r).toEqual({ ok: true });
    expect(await countUsers(getTestPool())).toBe(1);
  });
});
