// src/lib/spawn-tool.ts
//
// 用 node 直接跑仓库里的 tsx CLI，而不是走 npx。
//
// 为什么不用 npx（实测）：Windows 上 npx 是 .cmd 包装脚本，不能直接 spawn，
// 必须经 shell 启动；而 `detached + shell` 会开出一个**控制台窗口** ——
// `windowsHide` 只作用于直接 spawn 的进程，管不住 shell 派生出来的窗口。
// 结果就是：开发机上跑调度任务时，屏幕上会一个接一个弹出训练/采集的黑窗口。
//
// 直接 spawn `node node_modules/tsx/dist/cli.mjs <脚本>` 不需要 shell，
// 窗口不会出现（windowsHide 生效），Linux 上的行为也不变。

import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** 仓库里 tsx 的 CLI 入口（tsx 是 devDependency，npm ci 后一定在）。 */
export function tsxCliPath(): string {
  return join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
}

/**
 * spawn 一个 TypeScript 脚本（经 tsx 跑）。
 *
 * tsx 不在时退回 npx —— 那时大概率是依赖没装全，报错让调用方看到更直接。
 */
export function spawnNodeScript(
  scriptPath: string,
  args: readonly string[],
  options: SpawnOptions = {},
): ChildProcess {
  const cli = tsxCliPath();
  if (existsSync(cli)) {
    return spawn(process.execPath, [cli, scriptPath, ...args], {
      detached: true,
      stdio: 'ignore',
      cwd: process.cwd(),
      env: process.env,
      windowsHide: true,
      ...options,
    });
  }
  // 兜底：tsx 没装（依赖装漏了）。Windows 上 npx 是 .cmd 包装脚本，
  // 直接 spawn 会 ENOENT/EINVAL，只能经 shell —— 这时接受弹窗的风险，
  // 至少错误信息是清楚的。
  const isWindows = process.platform === 'win32';
  return spawn(isWindows ? 'npx.cmd' : 'npx', ['tsx', scriptPath, ...args], {
    detached: true,
    stdio: 'ignore',
    cwd: process.cwd(),
    env: process.env,
    windowsHide: true,
    shell: isWindows,
    ...options,
  });
}
