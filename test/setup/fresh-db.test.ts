// test/setup/fresh-db.test.ts
//
// 初始化向导在**全新空库**上的完整流程（回归测试）。
//
// 为什么要有这个测试：早先建表（ensureSchema）只放在向导第 ④ 页，
// 而第 ② 页（建管理员）要用 users 表、第 ③ 页（写设置）要用 settings 表 ——
// 于是在全新空库上，第 ② 页直接报
// 「Table 'xxx.users' doesn't exist」崩掉，向导永远走不到第 ④ 页。
// 这个 bug 只在「真的空库」上才出现，共享测试 schema 永远测不出来
// （globalSetup 已经把表建好了）。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPool, type Pool } from 'mysql2/promise';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 全新库上建 16 张表的 DDL 实测要 ~17 秒（每个用例都要重建一次库），
// 默认 20 秒超时不够。
vi.setConfig({ testTimeout: 90_000 });

// 这个文件**故意不引入** mock-client.js：它要把应用指向一个自己新建的空库，
// 而不是共享的测试 schema（共享 schema 的表早就建好了，测不出问题）。
const cookieJar = vi.hoisted(() => new Map<string, string>());
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers()),
  // 向导第 ① 页输对口令后写「已解锁」cookie，后面几页靠它放行。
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
  // createSession 需要请求上下文（cookies()）；这里只测「账号真的建出来了」。
  return { ...actual, createSession: vi.fn(async () => {}) };
});

// 每个用例用**自己的**库名 —— 不能固定名。
//
// 为什么：这个文件每个用例都会「DROP 掉同名库 → 再 CREATE 一个同名库」。
// MySQL 5.7 在同名库被 DROP 后立刻重建时，服务端的数据字典缓存
// （schema → share 的映射）不会马上失效 —— 表现是**新连接握手**时报
// ER_BAD_DB_ERROR「Unknown database 'xxx'」，而同一时刻 SHOW DATABASES
// 又能查到这个库（两个数据源互相矛盾），INFORMATION_SCHEMA.SCHEMATA 与
// SHOW DATABASES 甚至会给出相反的答案。
//
// 实测（MySQL 5.7.44，本机）：第 1 轮连接正常，第 2、3 轮直接
// 「Unknown database」；换成一个从未用过的库名就一切正常。
// 同名 DROP+CREATE 之所以还能「看起来正常」，是因为轮次之间恰好有别的
// 库操作把缓存刷掉了 —— 这就是它随机挂、且挂法各异的根本原因。
//
// 修法：库名带时间戳 + 随机后缀，跟 globalSetup 给共享库起名的做法一致
// （那里本来就是为了「两个 vitest 实例并行不互相删库」才这么做的）。
let FRESH_DB = '';

function freshDbName(): string {
  const rand = Math.floor(Math.random() * 1_000_000).toString(36).padStart(6, '0');
  return `lottery_fresh_setup_${Date.now()}_${rand}`;
}

function fd(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

let adminPool: Pool;
let tmpEnv: string;
let savedSecret: string | undefined;
let savedSeedDir: string | undefined;

beforeEach(async () => {
  const { getPoolConfig } = await import('../../src/lib/db/config');
  const cfg = getPoolConfig();
  adminPool = createPool({
    host: cfg.host ?? '127.0.0.1',
    port: cfg.port,
    user: cfg.user ?? '',
    password: cfg.password ?? '',
  });
  // 兜底清理上一个用例留下的库（名字唯一，正常不会重名）
  if (FRESH_DB) {
    await adminPool.query(`DROP DATABASE IF EXISTS \`${FRESH_DB}\``).catch(() => undefined);
  }
  FRESH_DB = freshDbName();
  await adminPool.query(
    `CREATE DATABASE \`${FRESH_DB}\` DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  );
  tmpEnv = join(mkdtempSync(join(tmpdir(), 'fresh-setup-')), '.env');
  process.env.LOTTERY_ENV_FILE = tmpEnv;
  cookieJar.clear();
  savedSecret = process.env.SESSION_SECRET;
  savedSeedDir = process.env.LOTTERY_SEED_DIR;
  delete process.env.SESSION_SECRET;   // 模拟「服务器上没配密钥」
});

afterEach(async () => {
  const { resetPool } = await import('../../src/lib/db/client');
  const { clearDbConnectionOverride } = await import('../../src/lib/db/config');
  resetPool();
  clearDbConnectionOverride();
  if (savedSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = savedSecret;
  if (savedSeedDir === undefined) delete process.env.LOTTERY_SEED_DIR;
  else process.env.LOTTERY_SEED_DIR = savedSeedDir;
  delete process.env.LOTTERY_ENV_FILE;
  await adminPool.query(`DROP DATABASE IF EXISTS \`${FRESH_DB}\``).catch(() => undefined);
  await adminPool.end().catch(() => undefined);
  rmSync(tmpEnv, { force: true });
  vi.restoreAllMocks();
});

/** 用新建的空库跑第 ① 步（写配置 + 建表 + 补密钥）。 */
async function connectToFreshDb(): Promise<void> {
  const { setupDatabaseAction } = await import('../../app/setup/actions');
  const { getPoolConfig } = await import('../../src/lib/db/config');
  const { currentSetupToken } = await import('../../src/lib/setup/token');
  const cfg = getPoolConfig();
  const result = await setupDatabaseAction(null, fd({
    host: cfg.host ?? '127.0.0.1',
    port: String(cfg.port ?? 3306),
    user: cfg.user ?? '',
    password: cfg.password ?? '',
    database: FRESH_DB,
    poolSize: '10',
    // 第 ① 页要求「服务器上的初始化口令」—— 运维是从 data/setup-token
    // 或启动日志里拿到的，这里直接读同一个函数。
    setupToken: currentSetupToken(),
  }));
  expect(result.ok).toBe(true);
}

describe('全新空库上的初始化流程', () => {
  it('第 ① 步连上后就把表建好 —— 否则第 ② 步（建管理员）必然崩', async () => {
    await connectToFreshDb();

    // 建表必须在第 ① 步就完成 —— 第 ② 步要用 users 表。
    const [tables] = await adminPool.query(
      'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?',
      [FRESH_DB],
    );
    const names = (tables as Array<{ TABLE_NAME: string }>).map((t) => t.TABLE_NAME);
    expect(names).toContain('users');
    expect(names).toContain('settings');
    expect(names.length).toBeGreaterThanOrEqual(15);

    // 第 ② 步：建管理员（以前在这里直接崩：Table 'users' doesn't exist）
    const { setupAdminAction } = await import('../../app/setup/actions');
    const r2 = await setupAdminAction(null, fd({
      email: 'admin@test.local', password: 'Passw0rd!2026', confirm: 'Passw0rd!2026',
    }));
    expect(r2.ok).toBe(true);

    const [users] = await adminPool.query(`SELECT email, role FROM \`${FRESH_DB}\`.users`);
    expect(users).toHaveLength(1);
    expect((users as unknown as Array<{ role: string }>)[0]!.role).toBe('admin');
  });

  it('缺 SESSION_SECRET 时第 ① 步自动补一个（写进配置 + 当前进程立刻生效）', async () => {
    expect(process.env.SESSION_SECRET).toBeUndefined();
    await connectToFreshDb();

    // 当前进程立刻可用（不用重启）
    expect(process.env.SESSION_SECRET).toBeTruthy();
    expect((process.env.SESSION_SECRET ?? '').length).toBeGreaterThanOrEqual(32);
  });

  it('四步走完：彩种 / 设置 / 计划都播种好了，管理员也在', async () => {
    const { setupAdminAction, setupSiteAction, setupInitAction } =
      await import('../../app/setup/actions');
    const { isSetupCompletedInEnvFile } = await import('../../src/lib/db/setup-config');

    await connectToFreshDb();
    // 第 ② 页建完管理员后**不能**算「已完成初始化」——
    // 否则向导把自己锁死（点完就跳走 / 提示「系统已完成初始化」）。
    await setupAdminAction(null, fd({
      email: 'admin@test.local', password: 'Passw0rd!2026', confirm: 'Passw0rd!2026',
    }));
    expect(isSetupCompletedInEnvFile()).toBe(false);

    await setupSiteAction(null, fd({ siteName: '验证站', siteTagline: '标语' }));
    const r4 = await setupInitAction(null, new FormData());
    expect(r4.ok).toBe(true);

    // 第 ④ 页成功才写标记
    expect(isSetupCompletedInEnvFile()).toBe(true);

    const count = async (table: string): Promise<number> => {
      const [rows] = await adminPool.query(
        `SELECT COUNT(*) n FROM \`${FRESH_DB}\`.\`${table}\``,
      );
      const first = (rows as unknown as Array<{ n: number }>)[0];
      return first?.n ?? 0;
    };
    expect(await count('games')).toBe(8);
    expect(await count('settings')).toBeGreaterThanOrEqual(10);
    expect(await count('users')).toBe(1);
    expect(await count('collect_plans')).toBeGreaterThanOrEqual(2);
    expect(await count('train_plans')).toBe(3);

    // 站点名写进去了
    const [siteRows] = await adminPool.query(
      `SELECT value FROM \`${FRESH_DB}\`.settings WHERE \`key\` = 'site'`,
    );
    const site = (siteRows as unknown as Array<{ value: string }>)[0]!;
    expect(JSON.parse(site.value).name).toBe('验证站');
    // 超时放宽：第 ④ 页会导入历史数据包（3.8 万期），并行时 MySQL 争用很慢。
  }, 300_000);

  it('历史数据包在目录里时会被导入（没有就跳过 —— 数据包不进 git）', async () => {
    const { setupInitAction } = await import('../../app/setup/actions');
    await connectToFreshDb();

    const seedDir = join(process.cwd(), 'data', 'backups');
    const hasZip = existsSync(join(seedDir, 'lottery-backup-2026-12-11-2244.zip'));
    if (hasZip) process.env.LOTTERY_SEED_DIR = seedDir;

    const r4 = await setupInitAction(null, new FormData());
    expect(r4.ok).toBe(true);

    if (hasZip && r4.ok && 'seedData' in r4) {
      const imported = r4.seedData.find((f) => f.file.includes('lottery-backup'));
      expect(imported?.ok).toBe(true);
    }
    const [rows] = await adminPool.query(`SELECT COUNT(*) n FROM \`${FRESH_DB}\`.draws`);
    const draws = (rows as unknown as Array<{ n: number }>)[0]?.n ?? 0;
    expect(draws).toBeGreaterThan(0);
    // 超时要放宽：这里会**真的导入 3.8 万期**历史数据（数据包在仓库的
    // data/backups/ 里），并行跑其它用例时 MySQL 争用，单个用例要 100 秒以上。
  }, 300_000);
});