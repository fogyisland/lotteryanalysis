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

import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface DbConnectionConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  poolSize: number;
}

/** 同一条警告只打一次（envFilePath 会被反复调用）。 */
const warned = new Set<string>();

function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
}

/**
 * 是否运行在 Next 的 standalone 产物里。
 *
 * standalone 的 server.js 里有 `process.chdir(__dirname)` —— 于是
 * `process.cwd()` 变成 `.next/standalone/`，而不是项目根目录。
 *
 * 这个差异是致命的：生产部署里 `.env` 在 `/opt/lottery/.env`（systemd 的
 * `EnvironmentFile` 读的那一份），而 standalone 模式下默认路径会指向
 * `.next/standalone/.env` —— 写进去的配置 systemd 读不到，**重启就丢**。
 * 所以生产必须显式设 `LOTTERY_ENV_FILE=/opt/lottery/.env`（systemd 单元里已配）。
 */
export function isStandaloneRuntime(): boolean {
  return typeof process.env.__NEXT_PRIVATE_STANDALONE_CONFIG === 'string';
}

/**
 * .env 文件路径。
 *
 * 优先级：`LOTTERY_ENV_FILE`（生产由 systemd 单元指定）> `<当前工作目录>/.env`。
 *
 * 测试用 `LOTTERY_ENV_FILE` 指向临时文件，免得写到仓库真实的 .env 上。
 */
export function envFilePath(): string {
  const override = process.env.LOTTERY_ENV_FILE;
  if (override && override.trim() !== '') {
    return override.trim();
  }
  if (isStandaloneRuntime()) {
    warnOnce(
      'standalone-env-path',
      '[env-config] 警告：运行在 standalone 产物里，但未设置 LOTTERY_ENV_FILE。' +
        `写入的 .env 会落在 ${join(process.cwd(), '.env')}（standalone 目录），` +
        'systemd 的 EnvironmentFile 读不到它 —— 重启后配置会丢失。' +
        '请在 systemd 单元里加：Environment=LOTTERY_ENV_FILE=/opt/lottery/.env',
    );
  }
  return join(process.cwd(), '.env');
}

/**
 * 把值安全地写成 `KEY=value`。
 *
 * ## 为什么必须转义
 *
 * 密码里含**空格 / # / 引号 / 换行**时，裸写 `KEY=value` 会被读坏：
 *   · 尾随空格被 .trim() 吃掉 → 密码少了几个字符；
 *   · `my #pass` 被当成行尾注释截断 → 密码只剩 `my`；
 *   · 含换行 → **配置文件结构被破坏**（后面的行变成独立的键）。
 *
 * ## 为什么用单引号
 *
 * 同一个文件被**四个解析器**读，规则必须一致：
 *   · Next.js 的 dotenv 16.x（`next start` / `next dev` 用的就是它）
 *   · systemd 的 `EnvironmentFile=` 解析器
 *   · 本模块的 parseEnvFile（应用自己读配置）
 *   · src/lib/mcp/load-env.ts 的 parseEnvContent（现已复用本模块）
 *
 * 实测两者的转义规则**并不一致**：
 *   · dotenv 16.3.1：双引号里**只**解 `\n` 与 `\r`，`\"` `\\` `\t` 原样保留；
 *   · systemd：双引号里解 `\"` `\\` `\n` `\r` `\t` …
 *   → 同一个 `\"`，两边读出来**不一样**。
 *
 * 而**单引号在两边都是纯字面量**（dotenv 的单引号分支不做任何反转义，
 * systemd 的单引号也是字面量）→ 引号内的空格、`#`、反斜杠、制表符都原样保留 ✓
 *
 * 例外：值里**同时**有单引号和换行/回车时，单引号装不下（换行会破坏文件结构），
 * 只能退回双引号 + 转义 —— 这时 dotenv 读到的 `\"` `\\` 会比原值多一个反斜杠
 * （极罕见，写的时候会给警告）。
 */
export function formatEnvValue(value: string): string {
  if (/['\n\r]/.test(value)) {
    // 双引号兜底：值里含单引号（或换行）时单引号装不下。
    // 而 dotenv 与 systemd 对 \" \\ 的处理**相反** → 这两种字符同时出现时
    // 两边读出的值会不一致，值又含单引号时只能双引号 —— 极少见的组合，
    // 写的时候给个警告。
    if (/["\\]/.test(value)) {
      console.warn(
        '[env-config] 值里同时含单引号与引号/反斜杠，只能用双引号包裹 —— '
        + 'dotenv 与 systemd 对 \\" \\ 的转义规则不同，两边读出的值会不一致。',
      );
    }
    const escaped = value
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r');
    return `"${escaped}"`;
  }
  // 单引号：三个解析器都按字面量读 ✓
  return `'${value}'`;
}

/**
 * 解析 .env：返回键值对（忽略注释、空行与 export 前缀）。
 *
 * 规则**严格对齐 dotenv 16.x**（Next.js 用的就是它）：
 *   · 双引号：去掉外层引号后，**只**把 `\n` 与 `\r` 换成真实字符；
 *   · 单引号：去掉外层引号，内容按字面量；
 *   · 无引号：去掉行尾注释（` #` 之后）。
 *
 * 为什么必须对齐：同一份文件被 Next.js 的加载器与应用自己各读一次，
 * 两边读出来的值必须一模一样 —— 否则会出现「页面上显示的是 A，
 * 实际连库用的是 B」这种极难查的问题。
 */
export function parseEnvFile(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const withoutExport = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eq = withoutExport.indexOf('=');
    if (eq <= 0) continue;
    const key = withoutExport.slice(0, eq).trim();
    // 键名规则与 dotenv 一致：`[\w.-]+`（ASCII 字母数字下划线、点、短横线）。
    // 不合法的行整行跳过 —— `BAD KEY=1`、`好=2`、`=novalue` 都不该进结果。
    //
    // 为什么必须一样：同一份文件被 dotenv（Next.js 的加载器）与本模块各读一次，
    // 键名规则不同的话，两边看到的键集合就不一样。
    if (!/^[\w.-]+$/.test(key)) continue;
    let value = withoutExport.slice(eq + 1).trim();
    // 去掉行尾注释（引号内不算）
    if (!/^["']/.test(value)) {
      const hash = value.indexOf(' #');
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      // 双引号：与 dotenv 一致 —— 只解 \n 与 \r
      value = value.slice(1, -1).replace(/\\n/g, '\n').replace(/\\r/g, '\r');
    } else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      // 单引号：字面量（不反转义）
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
 * 更新 .env 里的若干键，**保留文件里其它内容**（SESSION_SECRET 等）。
 *
 * 写法：先在内存里按行替换掉同名的键，再落盘（优先原子替换，父目录只读时
 * 退化为就地覆写），避免写到一半进程挂掉把 .env 弄坏。
 *
 * 返回实际用的落盘方式，便于调用方记录日志。
 */
export function updateEnvFile(values: Record<string, string>): EnvWriteStrategy {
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
        // 值一律加引号 + 转义（见 formatEnvValue 的注释）：
        // 密码里有空格 / # / 引号 / 换行时，裸写会被读坏。
        outLines.push(`${key}=${formatEnvValue(values[key] ?? '')}`);
        replaced.add(key);
      }
      continue; // 重复的同名键：后出现的丢掉，只留第一处
    }
    outLines.push(line);
  }

  // 追加还没写过的键
  for (const [key, value] of Object.entries(values)) {
    if (!replaced.has(key)) outLines.push(`${key}=${formatEnvValue(value)}`);
  }

  const next = `${outLines.join('\n').replace(/\n+$/, '')}\n`;
  return writeEnvContent(path, next);
}

/** 初始化完成标记在 .env 里的键名。 */
export const SETUP_COMPLETED_KEY = 'SETUP_COMPLETED';

/**
 * 初始化向导是否已经**完整走过**（第 ④ 页成功）。
 *
 * 判据是 .env 里的 `SETUP_COMPLETED=true`，**不是**「users 表里有没有人」。
 *
 * 为什么不能拿「有没有用户」当判据：向导第 ② 页自己就要创建管理员账号 ——
 * 用户一建出来，「有用户了」就成立，于是：
 *   · /setup 页面会判定「已完成初始化」→ redirect('/admin/login')，
 *     第 ③、④ 页永远走不到（实测：点完「创建管理员」就跳走）；
 *   · 第 ② 页再点一次会被判成 already_initialized → 提示「系统已完成初始化」。
 * 这两个症状实测都出现过。
 *
 * 为什么放 .env 而不是数据库的 settings 表：**不依赖数据库就能判定** ——
 * MySQL 正在重启、或者数据库连不上时，/setup 照样能打开并给出正确提示
 * （而不是一个看不懂的报错）。而且 .env 本来就是向导第 ① 页在写的文件。
 *
 * 代价：重做初始化（清库重来）时要手动删掉这一行。
 */
export function isSetupCompletedInEnvFile(): boolean {
  const value = readEnvFile()[SETUP_COMPLETED_KEY];
  if (value === undefined) return false;
  const normalized = value.trim().replace(/^["']|["']$/g, '').toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

/**
 * 标记初始化向导已完整走过（第 ④ 页成功后调用）。
 *
 * 写进 .env 而不是数据库：判定时不依赖数据库（见 isSetupCompletedInEnvFile 的注释）。
 * 写失败（目录只读等）不算致命 —— 顶多是下次打开 /setup 又能看到向导，
 * 不会把人锁在门外。
 */
export function markSetupCompletedInEnvFile(): void {
  try {
    updateEnvFile({ [SETUP_COMPLETED_KEY]: 'true' });
  } catch (error) {
    console.error('[env-config] 写入初始化完成标记失败（下次打开 /setup 仍会显示向导）：', error);
  }
}

/** 落盘方式：atomic = 临时文件 + rename（原子替换）；in-place = 就地覆写。 */
export type EnvWriteStrategy = 'atomic' | 'in-place';

/**
 * 把内容写进 .env。
 *
 * 首选「临时文件 + rename」的原子替换：写到一半进程挂掉也不会把 .env 弄坏。
 *
 * 但生产环境有个例外：systemd 的 `ProtectSystem=strict` 只放开 `.env`
 * **文件本身**（`ReadWritePaths=/opt/lottery/.env`），父目录 `/opt/lottery`
 * 仍然是只读的 → 建不了临时文件。这种情况下退化为「就地覆写」：
 * 文件本身可写就能写成功（只是失去了原子性）。
 *
 * 两种方式都失败 → 抛错，向上层报告（绝不静默吞掉）。
 */
function writeEnvContent(path: string, content: string): EnvWriteStrategy {
  const tmpPath = `${path}.tmp`;
  try {
    writeFileSync(tmpPath, content, 'utf8');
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
    return 'atomic';
  } catch (error) {
    // 原子写失败：清掉半截临时文件，退化为就地覆写。
    try {
      if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });
    } catch {
      // 清理失败不阻断（下一步会报真正的错误）。
    }
    console.warn(
      '[env-config] 原子写入 .env 失败，退化为就地覆写（父目录只读时属正常情况）：',
      error,
    );
    writeFileSync(path, content, 'utf8');
    try {
      chmodSync(path, 0o600);
    } catch {
      // 同上。
    }
    return 'in-place';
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
