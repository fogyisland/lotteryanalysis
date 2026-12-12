import type { PoolOptions } from 'mysql2/promise';
import { readDbConfigFromEnvFile, type DbConnectionConfig } from './setup-config';

const DEFAULT_MYSQL_PORT = 3306;
const DEFAULT_POOL_SIZE = 10;

/** 配置来源：进程内覆盖（向导刚写的）> 进程环境变量 > .env 文件 > 都没配。 */
export type DbConfigSource = 'override' | 'env' | 'file' | 'missing';

/**
 * 进程内的连接覆盖。
 *
 * 初始化向导第 ① 页写完 .env 后，当前进程的环境变量还是旧的（systemd /
 * Next 只在启动时读一次 .env），所以需要一个进程内的覆盖值让新配置立刻生效。
 * 它是**临时**的：重启后由 .env / EnvironmentFile 提供权威值。
 */
let connectionOverride: DbConnectionConfig | null = null;

/** 设置进程内覆盖（向导写完 .env 后调用）。 */
export function setDbConnectionOverride(config: DbConnectionConfig): void {
  connectionOverride = config;
}

/** 清除进程内覆盖（测试用）。 */
export function clearDbConnectionOverride(): void {
  connectionOverride = null;
}

/**
 * 从 process.env 读 MySQL 连接配置。
 *
 * 缺关键值（HOST / USER / PASSWORD / DATABASE）时返回 null —— 不抛错。
 *
 * 为什么不（旧版）直接抛：初始化向导第 ① 页就是「填数据库连接」，那时还没有
 * 任何 MYSQL_* 配置。如果这里抛错，应用在 import 阶段就崩了，/setup 根本
 * 打不开。改成「缺了也不抛」，真正的查询会在那时失败并给出明确错误。
 *
 * `lenient = true` 时，非法端口 / 连接池大小回退默认值而不抛错 —— 给
 * 「描述当前配置」用（页面要显示，不能因为一个错别字就 500）。
 */
export function readEnvDbConfig(lenient = false): DbConnectionConfig | null {
  const host = process.env.MYSQL_HOST;
  const user = process.env.MYSQL_USER;
  const password = process.env.MYSQL_PASSWORD;
  const database = process.env.MYSQL_DATABASE;
  if (!host || !user || !database || password === undefined || password === '') return null;

  return {
    host,
    port: parsePort(process.env.MYSQL_PORT, DEFAULT_MYSQL_PORT, lenient),
    user,
    password,
    database,
    poolSize: parsePoolSize(process.env.MYSQL_POOL_SIZE, DEFAULT_POOL_SIZE, lenient),
  };
}

/**
 * 连接池配置。
 *
 * 优先级：进程内覆盖（向导刚写的）> 进程环境变量 > .env 文件 > 占位值。
 *
 * 占位值只在「完全没配置」时出现（第一次访问 /setup）：此时任何查询都会失败，
 * 但页面本身能正常渲染 —— 这正是向导第 ① 页需要的。
 */
export function getPoolConfig(): PoolOptions {
  const config =
    connectionOverride ??
    readEnvDbConfig() ??
    readDbConfigFromEnvFile() ??
    placeholderConfig();
  return toPoolOptions(config);
}

/** 当前配置来源（用于提示与日志）。 */
export function describeDbConfig(): { source: DbConfigSource; config: DbConnectionConfig | null } {
  if (connectionOverride) return { source: 'override', config: connectionOverride };
  // 宽松解析：这个函数只用来「描述现状」（页面上显示），不能因为
  // MYSQL_PORT 写错一个字符就让整个 /setup 页面 500。
  const env = readEnvDbConfig(true);
  if (env) return { source: 'env', config: env };
  const file = readDbConfigFromEnvFile();
  if (file) return { source: 'file', config: file };
  return { source: 'missing', config: null };
}

/**
 * 数据库连接是否已经配置好。
 *
 * 判定口径与 describeDbConfig 一致，但只给一个布尔值 —— 用来回答
 * 「系统是不是还没初始化」这个问题。
 *
 * 为什么不直接用 describeDbConfig().source === 'missing'：
 * 在 **proxy（中间件）** 里这个判断是安全关键路径 —— 判断错了就是
 * 整个站点要么进不去、要么永远停在 /setup。两点保证它不会出错：
 *   · 任何读取失败都被吞掉（readEnvFile 有 try/catch，readEnvDbConfig 是宽松解析），
 *     最坏情况是「认为没配置」→ 送去 /setup，而不是抛 500；
 *   · 判定同时看 **进程环境变量** 与 **配置文件**。向导第 ① 页写完 .env 后，
 *     当前进程的环境变量还是旧的（Next 只在启动时读一次 .env），
 *     但**文件**已经是新的 —— 所以写完立刻就能放行，不用重启服务。
 *
 * ⚠ proxy 与页面路由是**两个独立的 bundle**，模块内的进程内覆盖
 * （connectionOverride）在 proxy 里看不到 —— 所以这里只能靠
 * process.env 与文件，不能靠模块状态。
 */
export function isDbConfigured(): boolean {
  try {
    return describeDbConfig().source !== 'missing';
  } catch (error) {
    // 判断本身绝不能抛：抛了就是整站 500，比「误判成没配置」严重得多。
    console.error('[db-config] 判断数据库是否已配置时出错，按「未配置」处理：', error);
    return false;
  }
}

function placeholderConfig(): DbConnectionConfig {
  return {
    host: '127.0.0.1',
    port: DEFAULT_MYSQL_PORT,
    user: '',
    password: '',
    database: '',
    poolSize: DEFAULT_POOL_SIZE,
  };
}

function toPoolOptions(config: DbConnectionConfig): PoolOptions {
  return {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    connectionLimit: config.poolSize,
    waitForConnections: true,
    // Needed by `ensureSchema()` which runs the 7-statement SCHEMA via a single
    // `pool.query()`; mysql2 defaults to single-statement. Safe here because all
    // call sites use `?` placeholders (no SQL injection surface).
    multipleStatements: true,
    // 默认即可：charset utf8mb4 / dateStrings false / timezone local
  };
}

function parsePort(raw: string | undefined, fallback: number, lenient = false): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0 || n > 65535) {
    if (lenient) return fallback;
    throw new Error(`MYSQL_PORT must be a valid port (got "${raw}")`);
  }
  return n;
}

function parsePoolSize(raw: string | undefined, fallback: number, lenient = false): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) {
    if (lenient) return fallback;
    throw new Error(`MYSQL_POOL_SIZE must be a positive integer (got "${raw}")`);
  }
  return n;
}
