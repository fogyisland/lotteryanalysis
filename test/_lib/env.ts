// test/_lib/env.ts
//
// 共享的 .env.local 解析器。vitest 的 globalSetup 和 setupFiles 都跑在不同的 Node
// 进程里（前者是 vitest 启动前的一次性 hook，后者是每个 worker 的 setupFiles）。
// 两者都需要读取 `.env.local`，否则 MYSQL_HOST/MYSQL_USER/MYSQL_PASSWORD/
// MYSQL_DATABASE 会全是 undefined，createPool 直接 fail-fast 抛错。
//
// `@next/env.loadEnvConfig` 在这里不能用——它的 IIFE bundle 内部用 `require("fs")`，
// 而 Vite（vitest 的 loader）会 stub 掉 transformed module 的 CJS require 调用，
// 导致 loadEnvConfig 返回 `loadedEnvFiles: []`。一个 22 行的手写解析器是风险
// 最低的修复，本项目实际使用的 `.env.local` 格式（KEY=VALUE、# 注释、可选
// 单/双引号包裹的值）刚好对应这个最小实现。
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function loadEnvLocal(): void {
  const envPath = resolve(process.cwd(), '.env.local');
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, 'utf8');
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    // Don't override vars already set in the shell — same precedence rule
    // `@next/env` uses (process.env wins). Lets CI set MYSQL_HOST=db and
    // override .env.local without editing files.
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}