import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * instrumentation.ts 的两条硬约束。
 *
 * 1) Edge 运行时下 register() 必须立刻返回，什么都不做。
 *    Next.js 会把 instrumentation 同时编译成 Node 与 Edge 两份；Edge 那份在
 *    本项目里没有任何意义（Node-only 的调度器在 Edge 里跑不了）。
 *
 * 2) 源码里不允许出现**静态**的模块 import（只允许 import type）。
 *    静态 import 会把 Node-only 依赖树（node:child_process / node:fs /
 *    node:zlib / process.kill）拖进 Edge 分包，Turbopack 每次编译都会刷几十条
 *    “not supported in the Edge Runtime” 警告，把真正的错误日志淹掉。
 *    动态 import 配合 NEXT_RUNTIME 守卫则会被 Edge 编译整体摇掉。
 */
describe('启动钩子 instrumentation.ts', () => {
  it('Edge 运行时下 register() 立即返回，不碰数据库', async () => {
    const previous = process.env.NEXT_RUNTIME;
    process.env.NEXT_RUNTIME = 'edge';
    try {
      const { register } = await import('../src/instrumentation');
      await expect(register()).resolves.toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.NEXT_RUNTIME;
      else process.env.NEXT_RUNTIME = previous;
    }
  });

  it('源码没有静态模块 import（只有 import type）', () => {
    const source = readFileSync(
      join(process.cwd(), 'src', 'instrumentation.ts'),
      'utf8',
    );
    const staticValueImports = source
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /^import\s+(?!type\b)/.test(line));
    expect(staticValueImports).toEqual([]);
  });

  it('没配数据库时不去试连（不打出 Access denied 噪音）', async () => {
    const config = await import('../src/lib/db/config');
    vi.spyOn(config, 'describeDbConfig').mockReturnValue({ source: 'missing', config: null });

    const previousRuntime = process.env.NEXT_RUNTIME;
    process.env.NEXT_RUNTIME = 'nodejs';
    // 全局闸门：register() 只跑一次，这里强制清掉才能重入。
    const globals = globalThis as { __lotterySchedulerStarted?: boolean };
    const previousStarted = globals.__lotterySchedulerStarted;
    globals.__lotterySchedulerStarted = false;

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { register } = await import('../src/instrumentation');
      await register();

      const messages = warn.mock.calls.map((call) => String(call[0]));
      expect(messages.some((m) => m.includes('尚未配置数据库连接'))).toBe(true);
      // 关键：没有「schema ensure failed」/「seed failed」这类噪音。
      expect(error).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      error.mockRestore();
      globals.__lotterySchedulerStarted = previousStarted;
      if (previousRuntime === undefined) delete process.env.NEXT_RUNTIME;
      else process.env.NEXT_RUNTIME = previousRuntime;
    }
  });
});
