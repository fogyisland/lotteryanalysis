import type { PoolOptions } from 'mysql2/promise';
import { readDbConfigFile, type DbConnectionConfig } from './setup-config';

const DEFAULT_MYSQL_PORT = 3306;
const DEFAULT_POOL_SIZE = 10;

/** 配置来源：环境变量 > 向导写入的配置文件 > 都没配。 */
export type DbConfigSource = 'env' | 'file' | 'missing';

/**
 * 从 process.env 读 MySQL 连接配置。
 *
 * 缺关键值（HOST / USER / PASSWORD / DATABASE）时返回 null —— 不抛错。
 *
 * 为什么不��旧版那样直接抛：初始化向导第 ① 页就是「填数据库连接」，
 * 那时还没有任何 MYSQL_* 环境变量。如果这里抛错，应用在 import 阶段就崩了，
 * /setup 根本打不开。改成「缺了也不抛」，由
 * `describeDbConfig()` 报告「未配置」，真正的查询会在那时失败并给出明确错误。
 *
 * 端口和连接池大小有默认值 (3306 / 10)。
 */
export function readEnvDbConfig(): DbConnectionConfig | null {
  const host = process.env.MYSQL_HOST;
  const user = process.env.MYSQL_USER;
  const password = process.env.MYSQL_PASSWORD;
  const database = process.env.MYSQL_DATABASE;
  if (!host || !user || !database || password === undefined || password === '') return null;

  return {
    host,
    port: parsePort(process.env.MYSQL_PORT, DEFAULT_MYSQL_PORT),
    user,
    password,
    database,
    poolSize: parsePoolSize(process.env.MYSQL_POOL_SIZE, DEFAULT_POOL_SIZE),
  };
}

/**
 * 连接池配置。
 *
 * 优先级：环境变量 > 向导写入的 data/db.json > 占位值。
 *
 * 占位值只在「完全没配置」时出现（第一次访问 /setup）：此时任何查询都会失败，
 * 但页面本身能正常渲染 —— 这正是向导第 ① 页需要的。
 */
export function getPoolConfig(): PoolOptions {
  const config = readEnvDbConfig() ?? readDbConfigFile() ?? placeholderConfig();
  return toPoolOptions(config);
}

/** 当前配置来源（用于提示与日志）。 */
export function describeDbConfig(): { source: DbConfigSource; config: DbConnectionConfig | null } {
  const env = readEnvDbConfig();
  if (env) return { source: 'env', config: env };
  const file = readDbConfigFile();
  if (file) return { source: 'file', config: file };
  return { source: 'missing', config: null };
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

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0 || n > 65535) {
    throw new Error(`MYSQL_PORT must be a valid port (got "${raw}")`);
  }
  return n;
}

function parsePoolSize(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`MYSQL_POOL_SIZE must be a positive integer (got "${raw}")`);
  }
  return n;
}
