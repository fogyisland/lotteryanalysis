'use server';

import { redirect } from 'next/navigation';
import { createPool } from 'mysql2/promise';
import { pool, resetPool } from '../../src/lib/db/client';
import { updateEnvFile, dbEnvValues, envFilePath, isSetupCompletedInEnvFile, markSetupCompletedInEnvFile } from '../../src/lib/db/setup-config';
import { setDbConnectionOverride } from '../../src/lib/db/config';
import { countUsers, registerUser } from '../../src/lib/auth/users';
import { createSession, ensureSessionSecret } from '../../src/lib/auth/session';
import { writeSetting, getSiteConfig } from '../../src/lib/settings';
import { seedDatabase } from '../../src/lib/db/seed';
import { ensureSchema } from '../../src/lib/db/client';
import { findSeedDataFiles, importSeedData, seedDataDirs } from '../../src/lib/backup/seed-data';
import { checkRate, recordFailure, resetRate } from '../../src/lib/auth/rate-limit';
import { clientIp } from '../../src/lib/auth/client-ip';
import type {
  SetupResult, NotifySetupResult, DbSetupResult, SiteSetupResult, InitSetupResult,
} from './action-types';

export type {
  SetupResult, NotifySetupResult, DbSetupResult, SiteSetupResult, InitSetupResult,
} from './action-types';

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * 第 ① 页：配置数据库连接。
 *
 * 配置写进 data/db.json（环境变量优先），然后重建连接池 —— 不需要重启服务。
 * 写完立刻试连一次：连不上就别让用户以为配好了。
 */
export async function setupDatabaseAction(
  _prev: DbSetupResult | null,
  formData: FormData,
): Promise<DbSetupResult> {
  const host = String(formData.get('host') ?? '').trim();
  const port = Number(formData.get('port') ?? 3306);
  const user = String(formData.get('user') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const database = String(formData.get('database') ?? '').trim();
  const poolSize = Number(formData.get('poolSize') ?? 10);

  if (!host) return { ok: false, error: 'invalid_host' };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'invalid_port' };
  if (!user) return { ok: false, error: 'invalid_user' };
  if (!database) return { ok: false, error: 'invalid_database' };

  const config = { host, port, user, password, database, poolSize: poolSize || 10 };

  // 用**填写的**配置单独试连 —— 不能走全局 pool：进程环境变量里的 MYSQL_* 优先级
  // 更高，走 pool 的话测的其实是环境变量那份，用户填错了也照样「连接成功」。
  const probe = createPool({
    host,
    port,
    user,
    password,
    database,
    connectionLimit: 1,
    connectTimeout: 5000,
  });
  try {
    const [rows] = await probe.query('SELECT DATABASE() AS db, VERSION() AS ver');
    const info = (rows as Array<{ db: string; ver: string }>)[0];

    // 连上了才落盘：连不上就别在 .env 里留下一个坏配置。
    // 只改 MYSQL_* 这几个键，.env 里其它内容（SECRET…）原样保留。
    try {
      const strategy = updateEnvFile(dbEnvValues(config));
      console.log(`[setup] 数据库连接已写入 ${envFilePath()}（${strategy === 'atomic' ? '原子替换' : '就地覆写'}）`);
    } catch (writeError) {
      // 写不进去（比如 systemd 的 ProtectSystem=strict 没放开 .env）：
      // 连接本身是通的，配置仍然对当前进程生效，但**重启后会丢** —— 必须说清楚。
      console.error('[setup] 写入 .env 失败：', writeError);
      setDbConnectionOverride(config);
      resetPool();
      return { ok: false, error: 'env_write_failed' };
    }

    // 会话密钥：没有就生成一个（写进 .env + 当前进程立刻生效）。
    //
    // 为什么必须在这里做：SESSION_SECRET 缺失时 sessionOptions() 会抛，
    // getSession()/createSession() 全挂 —— **/admin/login 直接 500**，
    // 而且向导第 ② 页（建管理员账号）也会失败，部署流程会被卡死。
    // 让人手动改配置文件再重启才能绕过，对第一次部署的人太不友好。
    const generatedSecret = ensureSessionSecret();
    if (generatedSecret) {
      console.log('[setup] 未检测到 SESSION_SECRET，已自动生成一个并写入配置文件。');
    }
    // 当前进程立刻生效（环境变量是启动时读的，改 .env 不会自动刷新），
    // 下次重启则由 systemd 的 EnvironmentFile 读同一份 .env。
    setDbConnectionOverride(config);
    resetPool();

    // 建表：第 ② 页要建管理员（users 表）、第 ③ 页要写设置（settings 表），
    // 它们都需要表已经存在。
    //
    // 早先把建表放在第 ④ 页 —— 于是在**全新空库**上向导根本走不到第 ④ 页：
    // 第 ② 页查 users 表就报「Table 'xxx.users' doesn't exist」直接崩，
    // 整个初始化流程卡死。现在第 ① 页连上就建表，后面三页才有的可用。
    // ensureSchema 全是幂等的（CREATE TABLE IF NOT EXISTS / 补列 / 补索引），
    // 重复执行安全。
    try {
      await ensureSchema();
    } catch (schemaError) {
      console.error('[setup] 建表失败：', schemaError);
      return { ok: false, error: 'schema_failed' };
    }

    return {
      ok: true,
      host,
      port,
      database: info?.db ?? database,
    };
  } catch (error) {
    console.error('[setup] 数据库连接测试失败：', error);
    return { ok: false, error: 'connect_failed' };
  } finally {
    void probe.end().catch(() => {
      // 关不掉也没关系：进程退出时会回收。
    });
  }
}

/** 第 ② 页：创建首个管理员账号并建立会话。 */
export async function setupAdminAction(
  _prev: SetupResult | null,
  formData: FormData,
): Promise<SetupResult> {
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const confirm = String(formData.get('confirm') ?? '');
  const ip = await clientIp();

  if (!checkRate(ip)) return { ok: false, error: 'too_many_attempts' };
  if (password !== confirm) return { ok: false, error: 'password_mismatch' };
  // 「已经初始化过」的判据是 .env 里的 SETUP_COMPLETED 标记（第 ④ 页写），
  // **不是**「users 表里有没有人」—— 第 ② 页自己就要建管理员，用「有用户」
  // 当判据会把自己锁死：建完就提示「系统已完成初始化」。
  if (isSetupCompletedInEnvFile()) {
    return { ok: false, error: 'already_initialized' };
  }

  try {
    const user = await registerUser(pool, email, password);
    // 种子：8 个彩种 + 默认设置，保证进入系统后即可采集。
    // 建表（ensureSchema）在第 ④ 页统一做：那里才有「初始化」这个动作。
    await seedDatabase(pool);
    await createSession({
      userId: user.id,
      email: user.email,
      role: user.role,
      epoch: user.session_epoch ?? 0,
    });
    resetRate(ip);
    return { ok: true };
  } catch (e) {
    await delay(500);
    recordFailure(ip);
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes('password_too_short')) return { ok: false, error: 'password_too_short' };
    if (msg.includes('invalid_email')) return { ok: false, error: 'invalid_email' };
    if (msg.includes('email_taken')) return { ok: false, error: 'email_taken' };
    return { ok: false, error: 'unknown' };
  }
}

/** 第 ③ 页：网站名称与一句话介绍。 */
export async function setupSiteAction(
  _prev: SiteSetupResult | null,
  formData: FormData,
): Promise<SiteSetupResult> {
  const name = String(formData.get('siteName') ?? '').trim();
  const tagline = String(formData.get('siteTagline') ?? '').trim();
  if (!name || name.length > 64) return { ok: false, error: 'invalid_name' };
  if (tagline.length > 120) return { ok: false, error: 'invalid_name' };

  try {
    await writeSetting(pool, 'site', { name, tagline });
    return { ok: true, name, tagline };
  } catch (error) {
    console.error('[setup] 保存站点设置失败：', error);
    return { ok: false, error: 'unknown' };
  }
}

/**
 * 第 ④ 页：建表 + 播种。
 *
 * 建表（CREATE TABLE / 补列 / 补索引）与播种（彩种元数据、默认设置、
 * 采集与训练计划）都是幂等的 —— 重复点「重新初始化」不会破坏已有数据。
 */
export async function setupInitAction(
  _prev: InitSetupResult | null,
  _formData: FormData,
): Promise<InitSetupResult> {
  try {
    await ensureSchema();
    const result = await seedDatabase(pool);
    const [tables] = await pool.query('SHOW TABLES');

    // 历史数据包（开奖历史）：目录里放了 ZIP 就顺手导进来。
    // 种子（彩种/设置/计划）已经落库，即使数据包有问题也不该让初始化失败 ——
    // 失败如实报告，运维还能去后台手动上传。
    const seedFiles = findSeedDataFiles(seedDataDirs());
    const seedData = await importSeedData(pool, seedFiles);

    // 标记初始化完成：写进 .env（不是数据库）。
    //
    // 为什么写 .env 而不是 settings 表：判定「是否已初始化」时不依赖数据库 ——
    // MySQL 正在重启时 /setup 照样能打开并给出正确提示。
    // 为什么第 ④ 页才写：第 ② 页刚建完管理员时初始化**还没走完**（网站名、
    // 历史数据都没导），那时写标记会让人以为已经装好了。
    markSetupCompletedInEnvFile();

    return {
      ok: true,
      games: result.gamesInserted,
      settings: result.settingsInserted,
      collectPlans: result.plansInserted,
      trainPlans: result.trainPlansInserted,
      tables: (tables as unknown[]).length,
      seedData,
    };
  } catch (error) {
    console.error('[setup] 初始化失败：', error);
    const message = error instanceof Error ? error.message : String(error);
    if (/ECONNREFUSED|ER_ACCESS_DENIED|Cannot find module/i.test(message)) {
      return { ok: false, error: 'db_unavailable' };
    }
    return { ok: false, error: 'unknown' };
  }
}

/** 第 ④ 页可选：通知配置（也可以留到后台「通知与调度」里配）。 */
export async function setupNotifyAction(
  _prev: NotifySetupResult | null,
  formData: FormData,
): Promise<NotifySetupResult> {
  const wecomUrl = String(formData.get('wecomUrl') ?? '').trim();
  const smtpHost = String(formData.get('smtpHost') ?? '').trim();
  const smtpPort = Number(formData.get('smtpPort') ?? 587);
  const smtpUser = String(formData.get('smtpUser') ?? '').trim();
  const smtpPass = String(formData.get('smtpPass') ?? '');
  const smtpFrom = String(formData.get('smtpFrom') ?? '').trim();
  const smtpTo = String(formData.get('smtpTo') ?? '').trim();

  try {
    if (wecomUrl) {
      if (!/^https?:\/\//.test(wecomUrl)) return { ok: false, error: 'invalid_wecom' };
      await writeSetting(pool, 'notify', {
        channels: [{
          id: 'setup-group',
          name: '初始化群',
          webhookUrl: wecomUrl,
          enabled: true,
          events: ['test', 'collect_done', 'new_draw', 'job_failed', 'watchdog', 'schedule_failed', 'predict'],
        }],
      });
    }
    if (smtpHost && smtpTo) {
      if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
        return { ok: false, error: 'invalid_smtp' };
      }
      await writeSetting(pool, 'smtp', {
        enabled: true,
        host: smtpHost,
        port: smtpPort,
        secure: smtpPort === 465,
        user: smtpUser,
        pass: smtpPass,
        from: smtpFrom || smtpUser,
        to: smtpTo.split(/[,;，；\n]/).map((x) => x.trim()).filter(Boolean),
        events: ['test', 'collect_done', 'new_draw', 'job_failed', 'watchdog', 'schedule_failed', 'predict'],
      });
    }
    return { ok: true };
  } catch (e) {
    console.error('[setup] save notify failed:', e);
    return { ok: false, error: 'unknown' };
  }
}

export async function finishSetupAction(): Promise<never> {
  redirect('/app');
}

export async function redirectToLoginAction(): Promise<never> {
  redirect('/admin/login');
}

/** 当前站点品牌（向导第 ③ 页预填用）。 */
export async function currentSiteAction(): Promise<{ name: string; tagline: string }> {
  return getSiteConfig(pool);
}
