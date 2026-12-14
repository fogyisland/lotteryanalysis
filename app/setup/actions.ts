'use server';

import { redirect } from 'next/navigation';
import { createPool } from 'mysql2/promise';
import { pool, resetPool } from '../../src/lib/db/client';
import {
  updateEnvFile,
  dbEnvValues,
  envFilePath,
  formatEnvValue,
  isSetupCompletedInEnvFile,
  markSetupCompletedInEnvFile,
  clearSetupCompletedInEnvFile,
  readEnvFile,
  readDbConfigFromEnvFile,
} from '../../src/lib/db/setup-config';
import { setDbConnectionOverride, readEnvDbConfig } from '../../src/lib/db/config';
import {
  countAdmins,
  findUserByEmail,
  registerUser,
  updateUserRole,
} from '../../src/lib/auth/users';
import { createSession, ensureSessionSecret } from '../../src/lib/auth/session';
import { createProgressReporter } from '../../src/lib/setup/progress';
import {
  clearSetupProof,
  discardSetupToken,
  hasSetupProof,
  grantSetupProof,
  isReinitAllowed,
  verifySetupToken,
} from '../../src/lib/setup/token';
import { writeSetting, getSiteConfig } from '../../src/lib/settings';
import { seedDatabase } from '../../src/lib/db/seed';
import { ensureSchema } from '../../src/lib/db/client';
import {
  findSeedDataFiles,
  importSeedData,
  probeSeedDirs,
  seedDataDirs,
} from '../../src/lib/backup/seed-data';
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
 * 当前配置的数据库连不连得上。
 *
 * 用途：初始化向导第 ① 页的守卫 —— 标记存在时，若当前库**连不上**，
 * 说明站点本来就是坏的（改过密码 / 换了 IP / MySQL 重装），这时必须允许
 * 重新配置，否则用户既进不去后台、也改不了连接参数（死胡同）。
 *
 * 连得上 → 返回 true（站点是好的 → 保持安全护栏，拒绝重配）。
 */
async function canConnectCurrentDb(): Promise<boolean> {
  const config = readEnvDbConfig() ?? readDbConfigFromEnvFile();
  if (!config) return false; // 压根没配 → 连不上
  const probe = createPool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    connectionLimit: 1,
    connectTimeout: 5000,
  });
  try {
    await probe.query('SELECT 1');
    return true;
  } catch {
    return false;
  } finally {
    void probe.end().catch(() => {
      // 关不掉也无所谓：进程退出时会被回收
    });
  }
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
  // 进度上报：建表要十几秒，页面不能只有一个转圈的按钮。
  const progress = createProgressReporter(
    String(formData.get('progressId') ?? ''),
    1,
  );
  progress?.update(5, '正在测试数据库连接…');
  const host = String(formData.get('host') ?? '').trim();
  const port = Number(formData.get('port') ?? 3306);
  const user = String(formData.get('user') ?? '').trim();
  const database = String(formData.get('database') ?? '').trim();
  const poolSize = Number(formData.get('poolSize') ?? 10);
  // 密码框**不回显**（任何地方都不该回显密码），所以「已配置过数据库、
  // 这次只想改别的」时用户不会重打密码 → 提交上来是空串。
  //
  // 空密码直接落盘会把配置文件里存好的密码**清空**，而且当前进程也切成
  // 空密码（随后连库失败）。所以：提交为空 → 沿用**当前生效**的密码。
  //
  // ⚠ 「当前生效的密码」要按应用自己的优先级取：**进程环境变量 > 配置文件**
  // （与 src/lib/db/config.ts 的约定一致）。
  // 早先只读配置文件 → 开发机上会取到 .env 里那个过时的占位密码
  // （真实密码在 .env.local 里，走的是进程环境变量）→ 用旧密码连库 → 连不上。
  const submittedPassword = String(formData.get('password') ?? '');
  const savedPassword = readEnvDbConfig()?.password ?? readEnvFile().MYSQL_PASSWORD ?? '';
  const password = submittedPassword === '' ? savedPassword : submittedPassword;

  if (!host) return { ok: false, error: 'invalid_host' };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'invalid_port' };
  if (!user) return { ok: false, error: 'invalid_user' };
  if (!database) return { ok: false, error: 'invalid_database' };

  const config = { host, port, user, password, database, poolSize: poolSize || 10 };

  // 已经初始化过 → 不再允许重新初始化。
  //
  // 这一条同时是**安全护栏**：/setup 的这些 action 本身没有鉴权（它必须能在
  // 「还没有任何账号」时工作），所以一旦系统初始化完成，就必须拒绝任何
  // 进一步的调用 —— 否则未认证的人可以直接 POST 改写配置文件里的 MYSQL_*，
  // 把应用连到他自己的库，再建一个 admin 行就能接管站点。
  //
  // ⚠ 但「标记还在、而数据库连不上」是个**死胡同**：标记挡住第 ① 页，
  // 登录页又因为连不上库而用不了 → 用户既进不去后台、也改不了连接参数，
  // 只能手工去 .env 删 SETUP_COMPLETED 才能脱困。
  //
  // ⚠ 「连不上」**不能**直接当作通行证：数据库抖动、连接数被打满、MySQL
  // 正在重启，都会让 canConnectCurrentDb() 返回 false —— 任何人都能等到
  // 那一刻来重写配置（DoS 一下库就能把守卫降级成空）。所以这条逃生门要求
  // 运维在服务器上显式开：LOTTERY_ALLOW_REINIT=1（写在 .env 或 systemd 环境）。
  if (isSetupCompletedInEnvFile()) {
    if (await canConnectCurrentDb()) {
      return { ok: false, error: 'already_initialized' };
    }
    if (!isReinitAllowed()) {
      console.warn(
        '[setup] 标记存在但当前数据库连不上；未设置 LOTTERY_ALLOW_REINIT=1 → 拒绝重新配置。'
        + '确需重配：在 .env（或 systemd 环境变量）里加 LOTTERY_ALLOW_REINIT=1 后重启服务。',
      );
      return { ok: false, error: 'reinit_requires_flag' };
    }
    console.warn('[setup] LOTTERY_ALLOW_REINIT=1 → 允许重新配置并清除「初始化完成」标记。');
  }

  // 初始化口令：第 ① 页是**唯一**的输入点，之后靠密封 cookie（2 小时）放行。
  //
  // 为什么第 ① 页必须验口令：在「一个账号都没有」的状态下，走到这一步的人
  // 就能把 MYSQL_* 指到自己的库，再在那里注册第一个用户（自动成为 admin）。
  // 口令只能从服务器上拿到（.env 的 SETUP_TOKEN，或 data/setup-token 文件），
  // 纯 HTTP 面上拿不到。详见 src/lib/setup/token.ts。
  if (!(await hasSetupProof())) {
    const submittedToken = String(formData.get('setupToken') ?? '');
    if (!submittedToken) {
      return { ok: false, error: 'setup_token_required' };
    }
    if (!verifySetupToken(submittedToken)) {
      // 与登录一致：口令错也拖 500ms，别让「立刻返回」成为试探的信号。
      await delay(500);
      console.warn('[setup] 初始化口令不正确 → 拒绝配置数据库。');
      return { ok: false, error: 'setup_token_invalid' };
    }
    await grantSetupProof();
  }

  // 口令过了才清标记（重新配置 = 「从头再来」，第 ④ 页会重新写上）。
  if (isSetupCompletedInEnvFile()) {
    clearSetupCompletedInEnvFile();
  }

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
    //
    // ⚠ 先判定「这些值能不能无损写进 .env」：含 $ / 换行 / 单引号且含引号或
    // 反斜杠的组合做不到（dotenv 与 systemd 的转义规则相反）——
    // 与其写一个注定读不回来的密码，不如当场说清楚。
    try {
      for (const value of Object.values(config)) formatEnvValue(String(value));
    } catch (formatError) {
      console.error('[setup] 数据库配置无法写入配置文件：', formatError);
      return { ok: false, error: 'invalid_password_chars' };
    }
    //
    // ⚠ 写失败**不是死路**：下面的密钥生成与建表必须继续做。
    // 早先这里直接 return，把向导永久卡在第 ① 页 —— 而错误提示却说
    // 「当前进程已生效」，其实什么都没生效（没建密钥、没建表）。
    let envWritten = true;
    try {
      progress?.update(25, '正在写入配置文件…');
      const strategy = updateEnvFile(dbEnvValues(config));
      console.log(`[setup] 数据库连接已写入 ${envFilePath()}（${strategy === 'atomic' ? '原子替换' : '就地覆写'}）`);
    } catch (writeError) {
      // 写不进去（比如 systemd 的 ProtectSystem=strict 没放开 .env）：
      // 连接本身是通的，配置仍然对当前进程生效，但**重启后会丢** —— 必须说清楚。
      console.error('[setup] 写入 .env 失败：', writeError);
      envWritten = false;
    }

    // 会话密钥：没有就生成一个（写进 .env + 当前进程立刻生效）。
    //
    // 为什么必须在这里做：SESSION_SECRET 缺失时 sessionOptions() 会抛，
    // getSession()/createSession() 全挂 —— **/admin/login 直接 500**，
    // 而且向导第 ② 页（建管理员账号）也会失败，部署流程会被卡死。
    // 让人手动改配置文件再重启才能绕过，对第一次部署的人太不友好。
    progress?.update(45, '正在准备会话密钥…');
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
      progress?.update(60, '正在建表（16 张表，DDL 比较慢）…');
      await ensureSchema();
    } catch (schemaError) {
      console.error('[setup] 建表失败：', schemaError);
      progress?.fail('建表失败', setupFailureDetail('schema'));
      return { ok: false, error: 'schema_failed' };
    }
    progress?.done('连接成功，表已建好');

    return {
      ok: true,
      host,
      port,
      database: info?.db ?? database,
      // .env 写不进去时**照样继续**（只是提醒：重启后这条配置会丢）。
      ...(envWritten ? {} : { warning: 'env_write_failed' as const }),
    };
  } catch (error) {
    console.error('[setup] 数据库连接测试失败：', error);
    progress?.fail('连接失败', setupFailureDetail('connect'));
    return { ok: false, error: 'connect_failed' };
  } finally {
    void probe.end().catch(() => {
      // 关不掉也没关系：进程退出时会回收。
    });
  }
}

/**
 * 进度面板里的失败原因：**只写映射后的中文**，绝不把 error.message 原文塞进去。
 *
 * 为什么要这样：进度 JSON 会经 /api/progress 回给浏览器，而向导未完成时那个
 * 接口是**不需要登录**的（否则第 ① 页的进度条永远不动）。把驱动/MySQL 的原始
 * 报错写进去 = 任何人凭一个 UUID 就能读到「Access denied for user
 * 'root'@'10.0.0.1'」「Table 'xxx.users' doesn't exist」这类东西 —— 账号、
 * 内网主机、库名、表结构全泄露。原始错误只进服务端日志。
 */
function setupFailureDetail(kind: 'connect' | 'schema' | 'init'): string {
  if (kind === 'connect') {
    return '无法连接数据库：请核对主机、端口、账号、密码与库名，并确认该账号允许从本机连接';
  }
  if (kind === 'schema') {
    return '建表失败：请确认该数据库账号具备 CREATE / ALTER / INDEX 权限';
  }
  return '初始化失败：详细原因见服务端日志（宝塔 Node 项目日志或 journalctl）';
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
  // 未在第 ① 页输过初始化口令 → 不许建账号。
  //
  // 这条挡的是「先到先得」：注册表里的人如果不是运维，向导后面会把他
  // 提升成 admin（见下文的说明），等于把站点交出去。
  if (!(await hasSetupProof())) {
    return { ok: false, error: 'setup_locked' };
  }

  // 管理员**已经存在**（上一步建成功了、然后用户刷新了页面）→ 让他继续往下走。
  //
  // 为什么需要：向导的步进状态只存在客户端（useState），一刷新就回到第 ① 页；
  // 而第 ① 页重做后到第 ② 页，registerUser 会撞「邮箱已被注册」——
  // 于是第 ③、④ 页永远走不到（实测：刷新后卡死在第 ② 页）。
  //
  // ⚠ 但要确认「跳过的这个管理员是不是本次提交的那个」：若别人抢先用
  // /admin/login 的开放注册占了 admin（首个注册者即 admin），运维自己填的
  // 邮箱/密码**根本没被创建**，向导却显示成功 → 运维最后没有后台账号。
  // 所以：邮箱对不上就明确报错，别静默跳过。
  //
  // ⚠ countAdmins 也要容错：表还没建（users 表是第 ① 页 ensureSchema 建的，
  // 但建表本身可能失败）时它会抛 —— 直接冒出去就是 server action 500，
  // 用户看到「服务出错」而不是「建表失败，请重试第 ① 页」。
  let admins = 0;
  try {
    admins = await countAdmins(pool);
  } catch (error) {
    console.error('[setup] 查询管理员数量失败（users 表可能还没建）：', error);
    return { ok: false, error: 'unknown' };
  }
  if (admins > 0) {
    const existing = await findUserByEmail(pool, email).catch((error) => {
      console.error('[setup] 查询用户失败：', error);
      return null;
    });
    if (existing && existing.role === 'admin') {
      console.log('[setup] 管理员账号已存在，跳过创建（继续下一步）。');
      await seedDatabase(pool).catch((error) => {
        console.error('[setup] 播种失败（第 ④ 页会重试）：', error);
      });
      resetRate(ip);
      return { ok: true };
    }
    // 库里有管理员，但不是这个邮箱 → 运维填的账号建不出来。
    if (existing) {
      return { ok: false, error: 'email_taken' };
    }
    console.log('[setup] 库中已有其它管理员账号，但本次填写的邮箱不存在 —— 继续创建。');
  }

  let user;
  try {
    user = await registerUser(pool, email, password);
  } catch (e) {
    await delay(500);
    const msg = e instanceof Error ? e.message : String(e);
    // 只有**系统性错误**才计入失败次数。
    //
    // 校验类错误（邮箱格式不对、密码太短、邮箱已注册）不是「攻击尝试」——
    // 第一次部署的人把邮箱打错是常事，计 5 次就把向导锁 5 分钟
    // （而向导没有跳过路径），登录页那边同类错误是不计数的。
    if (msg.includes('password_too_short')) return { ok: false, error: 'password_too_short' };
    if (msg.includes('invalid_email')) return { ok: false, error: 'invalid_email' };
    if (msg.includes('email_taken')) return { ok: false, error: 'email_taken' };
    recordFailure(ip);
    return { ok: false, error: 'unknown' };
  }

  // ⚠ registerUser 只把**第一个**用户给 admin。若库里已经有普通成员
  // （比如别人先用开放注册注册了账号），这里建出来的是 **member** ——
  // 向导却一路放行，而系统从此**永远没有管理员**（后台的建用户/改角色
  // 都要管理员会话，只能手工改库）。
  // 所以：建完发现不是 admin，就把它提升为 admin。
  if (user.role !== 'admin') {
    await updateUserRole(pool, user.id, 'admin');
    user = { ...user, role: 'admin' as const };
    console.log('[setup] 库中已有其它账号，已把本次创建的账号提升为管理员。');
  }

  try {
    // 种子：8 个彩种 + 默认设置，保证进入系统后即可采集。
    // 建表（ensureSchema）在第 ① 步做（连接成功就建），这里只播种。
    await seedDatabase(pool);
  } catch (error) {
    // 播种失败不影响账号本身 —— 账号已经建好了，第 ④ 页还会再播种一次（幂等）。
    console.error('[setup] 播种失败（第 ④ 页会重试）：', error);
  }

  try {
    await createSession({
      userId: user.id,
      email: user.email,
      role: user.role,
      epoch: user.session_epoch ?? 0,
    });
  } catch (error) {
    // **账号已经建好了**，只是会话没建起来（极少见的 cookie/加密异常）。
    // 这里不能报失败 —— 用户会以为没建成功而重试，结果撞上「邮箱已被注册」，
    // 更困惑。账号在、密码对，照样能去登录页登录。
    console.error('[setup] 建立会话失败（账号已创建，可直接用该账号登录）：', error);
  }

  resetRate(ip);
  return { ok: true };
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
  // 初始化完成后不允许再改 —— 与第 ① 步同样的安全护栏（action 本身无鉴权）。
  if (isSetupCompletedInEnvFile()) {
    return { ok: false, error: 'already_initialized' };
  }
  // 没在第 ① 页输过初始化口令 → 不许往下走（见 src/lib/setup/token.ts）。
  if (!(await hasSetupProof())) {
    return { ok: false, error: 'setup_locked' };
  }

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
  formData: FormData,
): Promise<InitSetupResult> {
  if (isSetupCompletedInEnvFile()) {
    return { ok: false, error: 'already_initialized' };
  }
  if (!(await hasSetupProof())) {
    return { ok: false, error: 'setup_locked' };
  }

  // 进度上报：导入 3.8 万期历史数据要十几秒，页面不能只有一个转圈的按钮。
  const progress = createProgressReporter(
    String(formData.get('progressId') ?? ''),
    4,
  );
  try {
    progress?.update(5, '正在建表…');
    await ensureSchema();
    progress?.update(18, '正在写入种子数据…');
    const result = await seedDatabase(pool);
    const [tables] = await pool.query('SHOW TABLES');

    // 历史数据包（开奖历史）：目录里放了 ZIP 就顺手导进来。
    // 种子（彩种/设置/计划）已经落库，即使数据包有问题也不该让初始化失败 ——
    // 失败如实报告，运维还能去后台手动上传。
    const seedDirs = seedDataDirs();
    progress?.update(30, '正在查找历史数据包…');
    const seedFiles = findSeedDataFiles(seedDirs);
    const seedProbes = probeSeedDirs(seedDirs);
    if (seedFiles.length === 0) {
      // ⚠ 明确告诉用户「没找到数据包」以及**为什么**——
      // 早先这里是静默跳过：页面显示「导入 0 期」，用户根本不知道
      // 是数据包没找到、文件名不对、还是文件坏了（实测踩过好几次）。
      console.warn(
        `[setup] 没有找到历史数据包。探查结果：${JSON.stringify(seedProbes)}`,
      );
      progress?.update(88, '没有找到历史数据包（可稍后从后台上传）');
    }
    const seedData = await importSeedData(
      pool,
      seedFiles,
      undefined,
      (info) => {
        // 导入阶段占 35%–90%：解压/解析 → 写库。
        const span = 55;
        const base = 35;
        const offset = info.phase === 'read' ? 0 : info.phase === 'parse' ? 0.35 : 0.7;
        const percent = base + span * ((info.index + offset) / Math.max(1, info.total));
        const stage = info.phase === 'read'
          ? `正在读取数据包 ${info.index + 1}/${info.total}…`
          : info.phase === 'parse'
            ? `正在解析 ${info.file}…`
            : `正在写入数据库（${info.file}）…`;
        const detail = info.phase === 'parse'
          ? `已解析 ${(info.draws ?? 0).toLocaleString('zh-CN')} 期`
          : info.phase === 'import'
            ? `已写入 ${(info.imported ?? 0).toLocaleString('zh-CN')} 期`
            : '';
        progress?.update(percent, stage, detail);
      },
    );

    // 标记初始化完成：写进 .env（不是数据库）。
    //
    // 为什么写 .env 而不是 settings 表：判定「是否已初始化」时不依赖数据库 ——
    // MySQL 正在重启时 /setup 照样能打开并给出正确提示。
    //
    // **只有管理员账号存在时才写**：未认证的人抢先把标记写上，第 ② 页就再也
    // 建不了管理员了（DoS）—— 标记一写，向导就锁死了。有管理员才写，
    // 语义也更准确：初始化完成 = 有管理员 + 种子齐了。
    //
    // （哨兵之外还有一道门：走到这里必须已经输过初始化口令，见上面的
    //   hasSetupProof 检查与 src/lib/setup/token.ts。）
    progress?.update(94, '正在写入初始化完成标记…');
    const adminCount = await countAdmins(pool).catch((error) => {
      console.error('[setup] 查询管理员数量失败：', error);
      return 0;
    });
    let marked = false;
    let markerWritten = true;
    if (adminCount > 0) {
      markerWritten = markSetupCompletedInEnvFile();
      marked = true;
    } else {
      console.warn('[setup] 还没有管理员账号 —— 不写「初始化完成」标记（否则向导会被锁死）。');
    }
    if (marked && markerWritten) {
      // 口令的使命结束：删掉 + 清掉「已解锁」cookie。
      // 留着的话，以后谁按旧文档手工删掉 SETUP_COMPLETED，它立刻又能用。
      discardSetupToken();
      await clearSetupProof();
    }
    progress?.done(
      marked ? '初始化完成' : '初始化完成（还差一个管理员账号）',
      markerWritten ? '' : '「初始化完成」标记没能写进配置文件',
    );

    return {
      ok: true,
      games: result.gamesInserted,
      settings: result.settingsInserted,
      collectPlans: result.plansInserted,
      trainPlans: result.trainPlansInserted,
      tables: (tables as unknown[]).length,
      marked,
      // ⚠ 标记写不进去 → 代理的守卫会把整个站点挡在 /setup 前面（进不去后台）。
      // 必须明确告诉操作员「把 .env 设为可写」。
      markerWritten,
      seedData,
      /** 找过哪些目录（页面要显示出来，用户才知道该把文件放哪）。 */
      seedDirs,
      /** 每个目录的探查结果（存在吗？有没有匹配的文件？文件名不对的是哪些？）。 */
      seedProbes: seedProbes.map((p) => ({
        dir: p.dir,
        exists: p.exists,
        matches: p.matches,
        others: p.others,
      })),
    };
  } catch (error) {
    console.error('[setup] 初始化失败：', error);
    progress?.fail('初始化失败', setupFailureDetail('init'));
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
  if (isSetupCompletedInEnvFile()) {
    return { ok: false, error: 'already_initialized' };
  }
  // 未解锁时：匿名调用方能把通知通道指向自己的服务器，等运维走完向导，
  // 站点就会持续把开奖 / 采集 / 预测事件 POST 到攻击者那里。
  if (!(await hasSetupProof())) {
    return { ok: false, error: 'setup_locked' };
  }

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
