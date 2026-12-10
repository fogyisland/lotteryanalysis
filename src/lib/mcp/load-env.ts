// 环境变量文件加载：把 .env.local / .env 中的 KEY=VALUE 灌进 process.env。
// MCP stdio 脚本不经过 Next.js 的 env 自动加载，需要这个最小实现。
//
// 规则（与 test/_lib/env.ts 保持一致）：
// - 已存在的 process.env 变量不覆盖（shell/客户端 env 优先）
// - 支持 # 注释行、双/单引号包裹的值
// - 非引号值剥离行内注释（`KEY=value  # 说明` → `value`）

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

/** 加载项目根目录的 .env.local / .env（前者优先），不覆盖已存在的变量。 */
export function loadEnvFiles(cwd: string = process.cwd()): void {
  for (const f of ['.env.local', '.env']) {
    const p = join(cwd, f);
    if (!existsSync(p)) continue;
    // turbopackIgnore：cwd 是动态参数，Turbopack 无法静态判断它指向哪里，
    // 于是会把**整个项目**（含 data/raw 存档、测试夹具）trace 进构建产物。
    const parsed = parseEnvContent(readFileSync(/*turbopackIgnore: true*/ p, 'utf8'));
    for (const [key, val] of Object.entries(parsed)) {
      if (!(key in process.env)) process.env[key] = val;
    }
  }
}
