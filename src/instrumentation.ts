import { ensureSchema, pool } from './lib/db/client';
import { seedDatabase } from './lib/db/seed';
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

  // 种子补齐：彩种玩法元数据 + 默认设置。
  //
  // 为什么每次启动都跑：设置键和彩种列是「代码 → 数据库」的投影，代码新增了
  // 配置项或彩种字段后，老库里就缺对应的行。只在初始化向导里播种一次是不够的
  // ——向导早就跑过的库永远补不上新键（例如 collect / retention / backup）。
  // seedDatabase 幂等且不覆盖用户改过的值，可以放心每次启动执行。
  try {
    const result = await seedDatabase(pool);
    if (result.gamesInserted > 0 || result.settingsInserted > 0 || result.sourcesNormalized > 0) {
      console.log(
        `[boot] 种子补齐：新增彩种 ${result.gamesInserted}，新增设置 ${result.settingsInserted}，`
        + `数据源去重 ${result.sourcesNormalized}`,
      );
    }
  } catch (error) {
    console.error('[boot] seed failed:', error);
  }

  const interval = setInterval(() => {
    void runTickSafely();
  }, 60_000);
  // 不让调度器阻止 Next.js 进程退出
  interval.unref?.();
}
