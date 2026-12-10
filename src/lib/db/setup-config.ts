// src/lib/db/setup-config.ts
//
// 初始化向导第 ① 页：数据库连接配置的读写。
//
// 落点是 **.env**（不是单独的配置文件）：部署时本来就是
// `cp .env.example /opt/lottery/.env`，systemd 单元里也有
// `EnvironmentFile=/opt/lottery/.env` —— 一份配置，进程启动时就能拿到。
//
// 为什么需要「运行时写入」：新服务器上应用要先起来，用户才能打开 /setup
// 填数据库连接 —— 那一刻 .env 里还没有 MYSQL_*。写完之后：
//   · 当前进程立刻生效（见 db/client.ts 的懒连接池 + resetPool）；
//   · 下次重启由 systemd 的 EnvironmentFile 读同一份 .env，配置天然一致。
//
// 安全性：.env 里有 SESSION_SECRET 与数据库密码 → 写入时按 600 权限落盘。

import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface DbConnectionConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  poolSize: number;
}

/**
 * .env 文件路径。
 *
 * 默认 `<应用目录>/.env`；`LOTTERY_ENV_FILE` 可以改（测试用它指向临时文件，
 * 免得写到仓库真实的 .env 上）。
 */
export function envFilePath(): string {
  const override = process.env.LOTTERY_ENV_FILE;
  if (override && override.trim() !== '') {
    return override.trim();
  }
  return join(process.cwd(), '.env');
}

/** 解析 .env：返回键值对（忽略注释、空行与 export 前缀）。 */
export function parseEnvFile(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const withoutExport = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eq = withoutExport.indexOf('=');
    if (eq <= 0) continue;
    const key = withoutExport.slice(0, eq).trim();
    let value = withoutExport.slice(eq + 1).trim();
    // 去掉行尾注释（引号内不算）
    if (!/^["']/.test(value)) {
      const hash = value.indexOf(' #');
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key) out[key] = value;
  }
  return out;
}

/** 读取 .env（文件不存在返回空对象）。 */
export function readEnvFile(): Record<string, string> {
  try {
    const path = envFilePath();
    // turbopackIgnore：.env 是**运行时**的密钥文件（数据库密码 / SESSION_SECRET），
    // 绝不能被 trace 进构建产物；不加这个注释，Turbopack 会把整个项目都打进去。
    if (!existsSync(/*turbopackIgnore: true*/ path)) return {};
    return parseEnvFile(readFileSync(/*turbopackIgnore: true*/ path, 'utf8'));
  } catch (error) {
    console.error('[env-config] 读取 .env 失败：', error);
    return {};
  }
}

/** 需要写进 .env 的键（数据库连接）。 */
export function dbEnvValues(config: DbConnectionConfig): Record<string, string> {
  return {
    MYSQL_HOST: config.host,
    MYSQL_PORT: String(config.port),
    MYSQL_USER: config.user,
    MYSQL_PASSWORD: config.password,
    MYSQL_DATABASE: config.database,
    MYSQL_POOL_SIZE: String(config.poolSize),
  };
}

/**
 * 更新 .env 里的若干键，**保留文件里其它内容**（SESSION_SECRET、MCP_TOKEN 等）。
 *
 * 写法：先在内存里按行替换掉同名的键，再原子落盘（写临时文件 + rename），
 * 避免写到一半进程挂掉把 .env 弄坏。
 */
export function updateEnvFile(values: Record<string, string>): void {
  const path = envFilePath();
  let content = '';
  try {
    // turbopackIgnore：同 readEnvFile —— .env 是运行时密钥，不进构建产物。
    if (existsSync(/*turbopackIgnore: true*/ path)) {
      content = readFileSync(/*turbopackIgnore: true*/ path, 'utf8');
    }
  } catch (error) {
    console.error('[env-config] 读取 .env 失败，将新建：', error);
  }

  const lines = content === '' ? [] : content.split(/\r?\n/);
  const replaced = new Set<string>();
  const outLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      outLines.push(line);
      continue;
    }
    const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eq = withoutExport.indexOf('=');
    const key = eq > 0 ? withoutExport.slice(0, eq).trim() : '';
    if (key && Object.prototype.hasOwnProperty.call(values, key)) {
      if (!replaced.has(key)) {
        outLines.push(`${key}=${values[key]}`);
        replaced.add(key);
      }
      continue; // 重复的同名键：后出现的丢掉，只留第一处
    }
    outLines.push(line);
  }

  // 追加还没写过的键
  for (const [key, value] of Object.entries(values)) {
    if (!replaced.has(key)) outLines.push(`${key}=${value}`);
  }

  const next = `${outLines.join('\n').replace(/\n+$/, '')}\n`;
  const tmpPath = `${path}.tmp`;
  writeFileSync(tmpPath, next, 'utf8');
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    // 权限设置失败不阻断（Windows 上也只改只读标记）。
  }
  renameSync(tmpPath, path);
  try {
    chmodSync(path, 0o600);
  } catch {
    // 同上。
  }
}

/**
 * 读取数据库连接配置（从 .env）。
 *
 * 注意：进程环境变量（systemd 的 EnvironmentFile / Next 的 .env 加载）优先，
 * 这里只是「.env 里写了但进程没加载」的兜底 —— 例如直接 `node server.js`
 * 启动（standalone 不会自动读 .env）。
 */
export function readDbConfigFromEnvFile(): DbConnectionConfig | null {
  const values = readEnvFile();
  const host = values.MYSQL_HOST;
  const user = values.MYSQL_USER;
  const database = values.MYSQL_DATABASE;
  if (!host || !user || !database) return null;
  const port = Number.parseInt(values.MYSQL_PORT ?? '', 10);
  const poolSize = Number.parseInt(values.MYSQL_POOL_SIZE ?? '', 10);
  return {
    host,
    port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : 3306,
    user,
    password: values.MYSQL_PASSWORD ?? '',
    database,
    poolSize: Number.isInteger(poolSize) && poolSize > 0 ? poolSize : 10,
  };
}
