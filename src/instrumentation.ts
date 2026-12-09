import { ensureSchema } from './lib/db/client';
import { runTickSafely } from './lib/scheduler/tick';

declare global {
  // eslint-disable-next-line no-var
  var __lotterySchedulerStarted: boolean | undefined;
}

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (globalThis.__lotterySchedulerStarted) return;
  globalThis.__lotterySchedulerStarted = true;

  // 升级自检：建表、补列、补索引全部幂等。数据库暂时不可用时只记录日志，
  // 不阻止进程启动（页面会显示连不上数据库，而不是服务直接起不来）。
  try {
    await ensureSchema();
  } catch (error) {
    console.error('[boot] schema ensure failed:', error);
  }

  const interval = setInterval(() => {
    void runTickSafely();
  }, 60_000);
  // 不让调度器阻止 Next.js 进程退出
  interval.unref?.();
}