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
 * ## 几个解析器的转义规则**互不相同**（实测）
 *
 * | 写法 | systemd | dotenv（Next.js 用的） |
 * |---|---|---|
 * | `K='pa$ss'` 单引号 | `pa$ss` ✓ | **`pa`** ✗（dotenv-expand 会展开 $，引号不阻止） |
 * | `K="pa$ss"` 双引号 | `pa$ss` ✓ | **`pa`** ✗ |
 * | `K=pa\$ss` 裸值 + `\$` | `pa$ss` ✓ | `pa$ss` ✓ |
 * | `K="pa\$ss"` 双引号 + `\$` | `pa$ss` ✓ | `pa$ss` ✓ |
 *
 * → **含 `$` 必须用双引号 + `\$`**（dotenv-expand 的 `_resolveEscapeSequences`
 * 会把 `\$` 还原成 `$`；systemd 也认）。
 * → **含 `"` 或 `\` 必须用单引号**（两边都按字面量读；双引号形式里 dotenv
 *   不解 `\"` 与 `\\`，与 systemd 相反）。
 *
 * ## 无法无损表示的组合 → **拒绝并报错**
 *
 * 需要双引号形式的值（含 `$` / 换行 / 单引号）如果**同时**含 `"` 或 `\`，
 * 就无法无损表示：双引号形式里 dotenv 不解 `\"` 与 `\\`，而 systemd 解
 * → 两边读出的值必然不同。写一个注定读不回的密码比直接报错更糟，
 * 所以这里抛错，让第 ① 页把原因告诉操作员。
 *
 * 操作员可以改用进程环境变量（宝塔「环境变量」/ systemd EnvironmentFile）绕过。
 */
export function formatEnvValue(value: string): string {
  const hasDollar = value.includes('$');
  const hasQuoteOrSlash = /["\\]/.test(value);
  const hasNewline = /[\n\r]/.test(value);
  const hasSingleQuote = value.includes("'");

  // 需要双引号形式的条件：含 $（要 \$ 转义）、含换行（要 \n \r）、含单引号。
  const needsDoubleQuotes = hasDollar || hasNewline || hasSingleQuote;

  if (needsDoubleQuotes && hasQuoteOrSlash) {
    // 双引号形式里 dotenv 不解 \" 与 \\（systemd 解）→ 必然读不一致。
    const reasons: string[] = [];
    if (hasDollar) reasons.push('$');
    if (hasNewline) reasons.push('换行');
    if (hasSingleQuote) reasons.push("'");
    throw new Error(
      `这个值同时包含「${reasons.join('、')}」与引号/反斜杠，`
      + '无法在配置文件的多种解析规则下无损表示'
      + '（dotenv 会展开 $，而 dotenv 与 systemd 对引号的转义规则相反）。'
      + '请换一个值，或把它放到进程环境变量里（宝塔「环境变量」/ systemd EnvironmentFile）。',
    );
  }

  if (needsDoubleQuotes) {
    // 双引号形式：只转义三方都认的 \$ \n \r（\" 与 \\ 只有 systemd 认）。
    const escaped = value
      .replace(/\$/g, '\\$')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r');
    return `"${escaped}"`;
  }
  // 单引号：三方都按字面量读 ✓
  return `'${value}'`;
}

/**
 * 解析 .env：返回键值对（忽略注释、空行与 export 前缀）。
 *
 * 规则**严格对齐 dotenv 16.x**（Next.js 用的就是它）：
 *   · 双引号：去掉外层引号后，**只**把 `\n` 与 `\r` 换成真实字符；
 *   · 单引号：去掉外层引号，内容按字面量；
 *   · 反引号：按字面量；
 *   · 无引号：去掉行尾注释（`#` 之后，# 无需前面有空格）；
 *   · 引号可以**跨行**（dotenv 的 `[^"]*` 能匹配换行）；
 *   · `\$` 还原成 `$`（dotenv-expand 的 _resolveEscapeSequences）。
 *
 * 为什么必须对齐：同一份文件被 Next.js 的加载器与应用自己各读一次，
 * 两边读出来的值必须一模一样 —— 否则会出现「页面上显示的是 A，
 * 实际连库用的是 B」这种极难查的问题。
 *
 * 对齐不是靠「照着文档写」，而是靠 test/setup/env-dotenv-parity.test.ts
 * 逐条与**真正的** dotenv（@next/env 内置的那份）对照跑。
 */
export function parseEnvFile(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').trim();
    if (!line || line.startsWith('#')) continue;
    const withoutExport = line.startsWith('export ') ? line.slice(7).trim() : line;

    // 分隔符：dotenv 接受 `=` 或 `:`（冒号形式要求冒号后有空白）。
    //
    // ⚠ `=` 优先于 `:`：值里带冒号很常见（URL、端口、时区），
    //   `MYSQL_URL=mysql://u:p@h` 必须按 `=` 切，不能按 `:` 切。
    const eq = withoutExport.indexOf('=');
    const colon = withoutExport.indexOf(':');
    let key: string;
    let rawValue: string;
    if (eq >= 0 && (colon < 0 || eq < colon)) {
      key = withoutExport.slice(0, eq).trim();
      rawValue = withoutExport.slice(eq + 1);
    } else if (colon >= 0 && /^\s/.test(withoutExport.slice(colon + 1))) {
      // 冒号形式：dotenv 要求冒号后至少一个空白（`A:value` 它不认，整行跳过）
      key = withoutExport.slice(0, colon).trim();
      rawValue = withoutExport.slice(colon + 1);
    } else {
      continue;
    }
    if (!key) continue;
    // 键名规则与 dotenv 一致：`[\w.-]+`（ASCII 字母数字下划线、点、短横线）。
    // 不合法的行整行跳过 —— `BAD KEY=1`、`好=2`、`=novalue` 都不该进结果。
    //
    // 为什么必须一样：同一份文件被 dotenv（Next.js 的加载器）与本模块各读一次，
    // 键名规则不同的话，两边看到的键集合就不一样。
    if (!/^[\w.-]+$/.test(key)) continue;
    let value = rawValue.trim();

    const quote = value[0];
    if (quote === '"' || quote === "'" || quote === '`') {
      // 引号值**可以跨行**（dotenv 的 `[^"]*` 能匹配换行）：
      // 没找到收尾引号就把后面的行接上，直到找到为止。
      //
      // 为什么重要：手写的 .env 里一个跨行的值（比如证书），
      // dotenv 读出完整的多行值，本模块若只读第一行 → 两边不一致 →
      // 「显示 A、用 B」。
      let end = findClosingQuote(value, quote);
      let spansLines = false;
      const startIndex = index;
      const firstLineValue = value;
      // dotenv 的**裸值回退**：把这一行当未加引号的值处理（保留开头的引号，
      // 去掉行尾注释）。注意用的是**第一行**的值 —— 跨行的情况下 dotenv 只取
      // 第一行（`A="l1\nl2"xyz` → A='"l1'）。
      const bareFallback = (): string => {
        const hash = firstLineValue.indexOf('#');
        return (hash >= 0 ? firstLineValue.slice(0, hash) : firstLineValue).trim();
      };
      if (end === -1) {
        // 当前行没有收尾引号 → 试试后面的行（dotenv 的 `[^"]*` 能匹配换行）。
        let combined = value;
        let cursor = index;
        while (cursor + 1 < lines.length) {
          cursor += 1;
          combined += `\n${lines[cursor] ?? ''}`;
          end = findClosingQuote(combined, quote);
          if (end !== -1) break;
        }
        if (end === -1) {
          // ⚠ **整份文件里都没有收尾引号** → 这一行不是合法的引号值。
          //
          // dotenv 的回退：把这一行当**未加引号的裸值**处理（保留开头的引号，
          // 去掉行尾注释）—— 它**不会**吞掉后面的行。
          //
          // 早先这里 `continue`（跳过本行 + 已推进的 index ✗）→ 从这一行到
          // 文件末尾的**所有键都丢了**。后果很严重：SETUP_COMPLETED 标记被吞掉
          // → 站点永远停在 /setup（而向导第 ④ 页却显示「初始化完成」）。
          value = bareFallback();
        } else {
          index = cursor; // 消费掉接上的那些行
          value = combined;
          spansLines = true;
        }
      }
      if (end !== -1) {
        const inner = value.slice(1, end);
        const after = value.slice(end + 1);
        if (/^\s*(?:#.*)?$/.test(after)) {
          // 双引号：与 dotenv 一致 —— 只解 \n 与 \r；
          // 单引号 / 反引号：字面量（不反转义）。
          value = quote === '"' ? inner.replace(/\\n/g, '\n').replace(/\\r/g, '\r') : inner;
        } else {
          // ⚠ 收尾引号后面跟了别的字符（`A="abc"xyz`）→ dotenv 放弃引号形式，
          // 把整行当**未加引号的裸值**（去掉行尾注释），于是值是 `"abc"xyz`（带引号）。
          // 跨行的情况也一样：dotenv 只取**第一行**，不消费后面的行
          // （实测：`A="l1\nl2"xyz` → dotenv 读成 A='"l1'，后面那行当普通行处理）。
          value = bareFallback();
          if (spansLines) index = startIndex; // 撤销 index 的推进（dotenv 不跨行）
        }
      }
    } else {
      // 无引号：# 之后是行尾注释（dotenv 里 # 无需前面有空格就开始注释）
      const hash = value.indexOf('#');
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    // dotenv 的 _resolveEscapeSequences：对**所有**值把 \$ 还原成 $
    // （它会在 expand 阶段统一做，与引号形式无关）。
    value = value.replace(/\\\$/g, '$');
    if (key) out[key] = value;
  }
  return out;
}

/**
 * 找出引号值的收尾引号位置（-1 = 没找到）。
 *
 * 反斜杠转义的字符（\" \\ \' \`）不算收尾 —— 与 dotenv 的
 * `(?:\\"|[^"])*` 一致。
 */
function findClosingQuote(text: string, quote: string): number {
  for (let i = 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1; // 跳过被转义的那个字符
      continue;
    }
    if (ch === quote) return i;
  }
  return -1;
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

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      outLines.push(line);
      continue;
    }
    const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    // 键名识别：`=` 与 `:` 两种分隔符都认（dotenv 都支持）。
    // 早先只认 `=` → `MYSQL_HOST: db.local` 这种写法不会被替换，
    // 结果文件里出现**两个同名键**（老的留着、新的追加在后面）→ 文件脏了，
    // 运维手工删错行就会删错。
    const eq = withoutExport.indexOf('=');
    const colon = withoutExport.indexOf(':');
    const useColon = eq < 0 && colon > 0;
    const sepIndex = useColon ? colon : eq;
    const key = sepIndex > 0 ? withoutExport.slice(0, sepIndex).trim() : '';

    // ⚠ **跨行值**（引号没在同一行闭合）：不能按行重建 ——
    // 重建会把值截断成第一行，后面几行变成孤儿行 → 配置被写坏。
    // 遇到这种值：**整体跳过**（原样保留）并记一条警告。
    // 宁可不改，也不要写坏 —— 改值可以让用户手工改这一处。
    if (sepIndex > 0) {
      const rawValue = withoutExport.slice(sepIndex + 1).trim();
      const quote = rawValue[0];
      if ((quote === '"' || quote === "'" || quote === '`') && findClosingQuote(rawValue, quote) === -1) {
        // 找到这个跨行值的结束行（收尾引号所在行）
        let end = index;
        let combined = rawValue;
        while (end + 1 < lines.length) {
          end += 1;
          combined += `\n${lines[end] ?? ''}`;
          if (findClosingQuote(combined, quote) !== -1) break;
        }
        const isTarget = key && Object.prototype.hasOwnProperty.call(values, key);
        if (isTarget) {
          console.warn(
            `[env-config] ${key} 的值跨多行，无法安全改写 —— 已原样保留，请手工修改这一处。`,
          );
        }
        // 原样保留这一整段（值 + 它的续行）
        for (let i = index; i <= end; i += 1) outLines.push(lines[i] ?? '');
        index = end;
        continue;
      }
    }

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
    // ⚠ `?? ''` 必须两处一致：上面替换已有键时用的是 `values[key] ?? ''`，
    // 这里如果直接用 value，传进来 undefined 就会写出 `'undefined'` 这个
    // 字面字符串 —— 一个看起来正常、实际连不上库的配置。
    if (!replaced.has(key)) outLines.push(`${key}=${formatEnvValue(value ?? '')}`);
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
  // ⚠ 这个函数在 **proxy（每个请求都会跑）** 里被调用 → 不能每次都读盘。
  // 缓存 1 秒：既能扛住高并发，又不会让「刚写完标记还判成没完成」持续太久。
  //
  // ⚠ 缓存必须**带上文件路径**：LOTTERY_ENV_FILE 可能在运行期被换掉
  // （测试里每个用例都换一个临时文件）—— 只按时间缓存的话，
  // 上一个文件里的「已完成」会被算到下一个文件头上。
  const now = Date.now();
  const path = envFilePath();
  const cached = setupCompletedCache;
  if (cached && cached.path === path && now - cached.at < SETUP_COMPLETED_CACHE_MS) {
    return cached.value;
  }
  const value = computeIsSetupCompletedInEnvFile();
  setupCompletedCache = { path, value, at: now };
  return value;
}

let setupCompletedCache: { path: string; value: boolean; at: number } | null = null;

function computeIsSetupCompletedInEnvFile(): boolean {
  const value = readEnvFile()[SETUP_COMPLETED_KEY];
  if (value === undefined) return false;
  const normalized = value.trim().replace(/^["']|["']$/g, '').toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

/** 标记状态的缓存时长（毫秒）。 */
const SETUP_COMPLETED_CACHE_MS = 1000;

/**
 * 标记初始化向导已完整走过（第 ④ 页成功后调用）。
 *
 * 写进 .env 而不是数据库：判定时不依赖数据库（见 isSetupCompletedInEnvFile 的注释）。
 * 写失败（目录只读等）不算致命 —— 顶多是下次打开 /setup 又能看到向导，
 * 不会把人锁在门外。
 *
 * ⚠ 但**必须告诉调用方写没写成**：代理的「未初始化 → /setup」守卫读的就是
 * 这个标记，写不进去 = 站点永远停在向导上（进不去后台）。所以返回布尔值，
 * 让第 ④ 页把这句话明确告诉操作员（「请把 .env 设为可写」）。
 *
 * @returns true = 标记已写进文件；false = 写失败。
 */
export function markSetupCompletedInEnvFile(): boolean {
  try {
    updateEnvFile({ [SETUP_COMPLETED_KEY]: 'true' });
    // 立刻更新缓存：写完之后 proxy 下一毫秒就该放行，不能再等 1 秒。
    setupCompletedCache = { path: envFilePath(), value: true, at: Date.now() };
    return true;
  } catch (error) {
    console.error('[env-config] 写入初始化完成标记失败（下次打开 /setup 仍会显示向导）：', error);
    setupCompletedCache = { path: envFilePath(), value: false, at: Date.now() };
    return false;
  }
}

/**
 * **清掉**「初始化完成」标记。
 *
 * 什么时候用：「标记还在，但数据库连接配置没了」的死局 ——
 *   · 第 ① 页允许重新配置数据库（见 setup/actions.ts 的 already_initialized 判断）；
 *   · 但第 ②、③ 页都被标记挡着 → 管理员账号建不出来 → 依然是死局。
 * 重新配置数据库 = 「从头再来」的明确动作，所以顺手把标记清掉，
 * 让整个向导能重走一遍（第 ④ 页跑完会重新写上标记）。
 *
 * 写失败不算致命：最坏情况是第 ② 页继续被挡着（提示去 .env 手工删一行）。
 */
export function clearSetupCompletedInEnvFile(): void {
  try {
    updateEnvFile({ [SETUP_COMPLETED_KEY]: 'false' });
    setupCompletedCache = { path: envFilePath(), value: false, at: Date.now() };
  } catch (error) {
    console.error('[env-config] 清除初始化完成标记失败（请手工删除 .env 里的 SETUP_COMPLETED 行）：', error);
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
