// src/lib/db/setup-config.ts
//
// 初始化向导第 ① 页用的数据库连接配置文件。
//
// 为什么要有文件而不是只认环境变量：
//   · 新服务器上应用要先起来，用户才能打开 /setup 填数据库连接 ——
//     那一刻还没有任何 MYSQL_* 环境变量，所以配置必须能在运行时写入并生效；
//   · 环境变量仍然优先（部署时用 .env 显式配置就是最高优先级），
//     文件只是「环境变量没配时」的兜底。
//
// 安全性：文件里含数据库密码 → 放在 data/（已被 .gitignore 忽略），
// 写入时按 600 权限落盘（POSIX）。

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface DbConnectionConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  poolSize: number;
}

/** 配置文件路径：<应用目录>/data/db.json */
export function dbConfigPath(): string {
  return join(process.cwd(), 'data', 'db.json');
}

/**
 * 读取数据库连接配置；文件不存在或内容不合法时返回 null（不抛错）。
 */
export function readDbConfigFile(): DbConnectionConfig | null {
  const path = dbConfigPath();
  try {
    if (!existsSync(path)) return null;
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) return null;
    const raw = parsed as Partial<DbConnectionConfig>;
    if (typeof raw.host !== 'string' || raw.host === '') return null;
    if (typeof raw.user !== 'string' || raw.user === '') return null;
    if (typeof raw.database !== 'string' || raw.database === '') return null;
    return {
      host: raw.host,
      port: Number.isInteger(raw.port) ? (raw.port as number) : 3306,
      user: raw.user,
      password: typeof raw.password === 'string' ? raw.password : '',
      database: raw.database,
      poolSize: Number.isInteger(raw.poolSize) ? (raw.poolSize as number) : 10,
    };
  } catch (error) {
    console.error('[db-config] 读取配置文件失败，忽略：', error);
    return null;
  }
}

/**
 * 写入数据库连接配置（覆盖）。
 *
 * 写完不需要重启应用：调用方负责 `resetPool()`，下次查询会用新配置重建连接池。
 */
export function writeDbConfigFile(config: DbConnectionConfig): void {
  const path = dbConfigPath();
  mkdirSync(join(process.cwd(), 'data'), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify(
      {
        host: config.host,
        port: config.port,
        user: config.user,
        password: config.password,
        database: config.database,
        poolSize: config.poolSize,
      },
      null,
      2,
    ),
    'utf8',
  );
  try {
    // 含密码 → 只有属主可读写（Windows 上 chmod 只是改只读标记，忽略即可）
    chmodSync(path, 0o600);
  } catch {
    // 权限设置失败不阻断：文件本身在 data/ 下，且 data/ 不进版本库。
  }
}

/** 删除配置文件（测试与「重新配置」用）。 */
export function deleteDbConfigFile(): void {
  try {
    const path = dbConfigPath();
    if (existsSync(path)) rmSync(path, { force: true });
  } catch (error) {
    console.error('[db-config] 删除配置文件失败：', error);
  }
}
