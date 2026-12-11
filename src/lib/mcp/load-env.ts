// 环境变量文件加载：把 .env.local / .env 中的 KEY=VALUE 灌进 process.env。
// MCP stdio 脚本不经过 Next.js 的 env 自动加载，需要这个最小实现。
//
// 规则（与 test/_lib/env.ts 保持一致）：
// - 已存在的 process.env 变量不覆盖（shell/客户端 env 优先）
// - 支持 # 注释行、双/单引号包裹的值
// - 非引号值剥离行内注释（`KEY=value  # 说明` → `value`）
//
// 加载顺序：`.env.local` → `LOTTERY_ENV_FILE` → `.env`。
// 中间那个是生产环境的配置文件（systemd 的 EnvironmentFile 指向它，
// 与 setup-config.ts 写配置的位置一致）—— 服务器上应用目录里没有 .env，
// 配置只在 /var/lib/lottery/lottery.env（root 可读、lottery 组可写）。
// 不读它的话，SSH 手工跑的 `npm run train:lstm` 会连不上库
// （systemd 起的 Web 进程不受影响：它由 systemd 注入环境变量）。

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export function parseEnvContent(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"') && val.length >= 2)
      || (val.startsWith("'") && val.endsWith("'") && val.length >= 2)) {
      val = val.slice(1, -1);
    } else {
      const hash = val.indexOf(' #');
      if (hash >= 0) val = val.slice(0, hash).trim();
    }
    out[key] = val;
  }
  return out;
}

/**
 * 平台部署约定的生产配置文件位置。
 *
 * systemd 单元用它（`EnvironmentFile` + `Environment=LOTTERY_ENV_FILE`），
 * 手工跑命令行脚本时环境里通常没有 `LOTTERY_ENV_FILE` —— 所以把它作为
 * 最后的兜底候选，服务器上不用额外设环境变量也能读到同一份配置。
 * 开发机上这个路径不存在，直接跳过。
 */
export const PLATFORM_ENV_FILE = '/var/lib/lottery/lottery.env';

/**
 * 加载环境变量文件，不覆盖已存在的变量。
 *
 * 依次尝试：`<cwd>/.env.local` → `LOTTERY_ENV_FILE` 指向的文件 → `<cwd>/.env`
 * → 平台部署约定位置（`/var/lib/lottery/lottery.env`）。
 * 变量已存在于 process.env 的一律不覆盖（shell / systemd 注入的优先）。
 */
export function loadEnvFiles(cwd: string = process.cwd()): void {
  const candidates: string[] = [join(cwd, '.env.local')];
  const override = process.env.LOTTERY_ENV_FILE;
  if (override && override.trim() !== '') candidates.push(override);
  candidates.push(join(cwd, '.env'));
  candidates.push(PLATFORM_ENV_FILE);

  const loaded: string[] = [];
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    // turbopackIgnore：路径是动态参数，Turbopack 无法静态判断它指向哪里，
    // 于是会把**整个项目**（含 data/raw 存档、测试夹具）trace 进构建产物。
    const parsed = parseEnvContent(readFileSync(/*turbopackIgnore: true*/ p, 'utf8'));
    for (const [key, val] of Object.entries(parsed)) {
      if (!(key in process.env)) process.env[key] = val;
    }
    loaded.push(p);
  }
  // 打印读了哪些文件 —— 运维一眼能看出「配置到底从哪来的」。
  // 走 stderr：MCP stdio 的 JSON-RPC 走 stdout，不能污染。
  if (loaded.length > 0) {
    console.error(`[env] 配置文件：${loaded.join('、')}`);
  }
}
