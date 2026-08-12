import { runTickSafely } from './lib/scheduler/tick';

declare global {
  // eslint-disable-next-line no-var
  var __lotterySchedulerStarted: boolean | undefined;
}

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (globalThis.__lotterySchedulerStarted) return;
  globalThis.__lotterySchedulerStarted = true;

  const interval = setInterval(() => {
    void runTickSafely();
  }, 60_000);
  // 不让调度器阻止 Next.js 进程退出
  interval.unref?.();
}