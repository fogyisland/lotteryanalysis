// test/scheduler/plans.test.ts
//
// 采集计划：播种、CRUD、到点判定。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { writeSetting } from '../../src/lib/settings';
import {
  seedCollectPlans,
  seedDatabase,
  DEFAULT_COLLECT_PLAN_CODE,
  VERIFY_COLLECT_PLAN_CODE,
} from '../../src/lib/db/seed';
import {
  listCollectPlans,
  getCollectPlan,
  upsertCollectPlan,
  setCollectPlanEnabled,
  isPlanDue,
  planGames,
  parseHhmm,
  ymd,
} from '../../src/lib/scheduler/plans';
import { runTrainPlan, type TrainPlan } from '../../src/lib/train/plans';
import * as runner from '../../src/lib/train/runner';

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

describe('采集计划播种', () => {
  it('空库 → 播种两条默认计划（daily 沿用 settings.schedule.fireAt + verify 复采）', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'schedule', { fireAt: '23:15' });
    const inserted = await seedCollectPlans(pool);
    expect(inserted).toBe(2);

    const plan = await getCollectPlan(pool, DEFAULT_COLLECT_PLAN_CODE);
    expect(plan).not.toBeNull();
    expect(plan!.fireAt).toBe('23:15');
    expect(plan!.enabled).toBe(true);
    expect(plan!.mode).toBe('recent');
    expect(plan!.games).toEqual([]);

    // 复采校验计划：固定 23:30（所有彩种都过了宽限期，缺数据才敢告警）
    const verify = await getCollectPlan(pool, VERIFY_COLLECT_PLAN_CODE);
    expect(verify).not.toBeNull();
    expect(verify!.fireAt).toBe('23:30');
    expect(verify!.enabled).toBe(true);
  });

  it('重复播种不覆盖用户改过的计划', async () => {
    const pool = getTestPool();
    await seedCollectPlans(pool);
    await upsertCollectPlan(pool, {
      code: DEFAULT_COLLECT_PLAN_CODE,
      name: '我自己改的',
      enabled: true,
      fireAt: '20:00',
      mode: 'full',
      recentDraws: 9,
      games: ['ssq'],
    });
    expect(await seedCollectPlans(pool)).toBe(0);

    const plan = await getCollectPlan(pool, DEFAULT_COLLECT_PLAN_CODE);
    expect(plan!.fireAt).toBe('20:00');
    expect(plan!.mode).toBe('full');
  });

  it('seedDatabase 会把计划一起播上（幂等）', async () => {
    const pool = getTestPool();
    const first = await seedDatabase(pool);
    expect(first.plansInserted).toBe(2);
    const second = await seedDatabase(pool);
    expect(second.plansInserted).toBe(0);
  });
});

describe('计划 CRUD', () => {
  it('写入后能按 code 读回', async () => {
    const pool = getTestPool();
    await upsertCollectPlan(pool, {
      code: 'evening',
      name: '晚间抓今天',
      enabled: true,
      fireAt: '22:00',
      mode: 'recent',
      recentDraws: 2,
      games: ['ssq', 'qxc'],
    });
    const plan = await getCollectPlan(pool, 'evening');
    expect(plan).toMatchObject({
      code: 'evening',
      name: '晚间抓今天',
      fireAt: '22:00',
      recentDraws: 2,
      games: ['ssq', 'qxc'],
    });
  });

  it('启用/停用', async () => {
    const pool = getTestPool();
    await upsertCollectPlan(pool, {
      code: 'p1', name: '计划一', enabled: true, fireAt: '22:00',
      mode: 'recent', recentDraws: 3, games: [],
    });
    expect(await setCollectPlanEnabled(pool, 'p1', false)).toBe(true);
    expect((await getCollectPlan(pool, 'p1'))!.enabled).toBe(false);
    expect(await setCollectPlanEnabled(pool, '不存在', true)).toBe(false);
  });

  it('列表按触发时刻排序', async () => {
    const pool = getTestPool();
    await upsertCollectPlan(pool, {
      code: 'late', name: '晚', enabled: true, fireAt: '23:00',
      mode: 'recent', recentDraws: 3, games: [],
    });
    await upsertCollectPlan(pool, {
      code: 'early', name: '早', enabled: true, fireAt: '06:00',
      mode: 'recent', recentDraws: 3, games: [],
    });
    const plans = await listCollectPlans(pool);
    expect(plans.map((p) => p.code)).toEqual(['early', 'late']);
  });
});

describe('到点判定', () => {
  const plan = {
    id: 1,
    code: 'p',
    name: 'p',
    enabled: true,
    fireAt: '22:00',
    mode: 'recent' as const,
    recentDraws: 3,
    games: [],
    lastRunDate: null,
  };

  it('没到点不算到期', () => {
    expect(isPlanDue(plan, new Date('2026-12-09T21:59:00'))).toBe(false);
  });

  it('到点且今天没跑过 → 到期', () => {
    expect(isPlanDue(plan, new Date('2026-12-09T22:00:00'))).toBe(true);
  });

  it('今天已经跑过 → 不再到期', () => {
    const ran = { ...plan, lastRunDate: '2026-12-09' };
    expect(isPlanDue(ran, new Date('2026-12-09T23:00:00'))).toBe(false);
  });

  it('昨天跑过 → 今天仍然到期', () => {
    const ran = { ...plan, lastRunDate: '2026-12-08' };
    expect(isPlanDue(ran, new Date('2026-12-09T22:30:00'))).toBe(true);
  });

  it('停用的计划永不到期', () => {
    const off = { ...plan, enabled: false };
    expect(isPlanDue(off, new Date('2026-12-09T23:00:00'))).toBe(false);
  });

  it('fireAt 非法 → 不到期', () => {
    const bad = { ...plan, fireAt: '99:99' };
    expect(isPlanDue(bad, new Date('2026-12-09T23:00:00'))).toBe(false);
  });
});

describe('计划覆盖的彩种', () => {
  it('空列表 = 全部彩种', () => {
    const plan = {
      id: 1, code: 'p', name: 'p', enabled: true, fireAt: '22:00',
      mode: 'recent' as const, recentDraws: 3, games: [], lastRunDate: null,
    };
    expect(planGames(plan).sort()).toEqual(
      ['3d', 'dlt', 'kl8', 'pl3', 'pl5', 'qlc', 'qxc', 'ssq'].sort(),
    );
  });

  it('指定列表 = 只抓这些', () => {
    const plan = {
      id: 1, code: 'p', name: 'p', enabled: true, fireAt: '22:00',
      mode: 'recent' as const, recentDraws: 3, games: ['ssq'], lastRunDate: null,
    };
    expect(planGames(plan)).toEqual(['ssq']);
  });
});

describe('按计划启动训练的目标彩种', () => {
  function plan(overrides: Partial<TrainPlan> = {}): TrainPlan {
    return {
      id: 1, code: 'daily', name: '日常训练', enabled: true, epochs: 30, batchSize: 32,
      scope: 'single', games: [], fireAt: '03:00', fireDays: [1], lastRunDate: null,
      ...overrides,
    };
  }

  it('没有限定彩种时训全部彩种（回归：早先算成空列表直接抛错，周计划从未跑起来）', async () => {
    const spawn = vi.spyOn(runner, 'spawnTrain').mockResolvedValue({
      jobUuid: 'job-1', pid: 1, logPath: '/x',
    });
    const result = await runTrainPlan(getTestPool(), plan());
    expect(result.jobUuids).toHaveLength(8);
    expect(spawn).toHaveBeenCalledTimes(8);
  });

  it('限定了彩种时只训这些（勾选多个 = 都训）', async () => {
    const spawn = vi.spyOn(runner, 'spawnTrain').mockResolvedValue({
      jobUuid: 'job-1', pid: 1, logPath: '/x',
    });
    const result = await runTrainPlan(getTestPool(), plan({ games: ['ssq', 'dlt'] }));
    expect(result.jobUuids).toHaveLength(2);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('手动指定彩种时只训它', async () => {
    const spawn = vi.spyOn(runner, 'spawnTrain').mockResolvedValue({
      jobUuid: 'job-1', pid: 1, logPath: '/x',
    });
    const result = await runTrainPlan(getTestPool(), plan(), { gameCode: 'kl8' });
    expect(result.jobUuids).toHaveLength(1);
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ gameCode: 'kl8' }));
  });
});

describe('小工具', () => {
  it('parseHhmm', () => {
    expect(parseHhmm('22:30')).toEqual({ hh: 22, mm: 30 });
    expect(parseHhmm('24:00')).toBeNull();
    expect(parseHhmm('abc')).toBeNull();
  });

  it('ymd', () => {
    expect(ymd(new Date('2026-12-09T10:00:00'))).toBe('2026-12-09');
  });
});
