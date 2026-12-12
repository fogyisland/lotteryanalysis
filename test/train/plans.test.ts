// test/train/plans.test.ts
//
// 训练计划（预设）：播种、CRUD、参数校验、按计划启动训练。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { seedDatabase, seedTrainPlans } from '../../src/lib/db/seed';
import {
  listTrainPlans,
  getTrainPlan,
  upsertTrainPlan,
  setTrainPlanEnabled,
  isValidTrainParams,
  runTrainPlan,
} from '../../src/lib/train/plans';

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

describe('训练计划播种', () => {
  it('播种三档预设：快速验证 / 日常训练 / 完整重训', async () => {
    const pool = getTestPool();
    expect(await seedTrainPlans(pool)).toBe(3);

    const plans = await listTrainPlans(pool);
    expect(plans.map((p) => p.code)).toEqual(['quick', 'daily', 'full']);
    expect(plans.find((p) => p.code === 'quick')).toMatchObject({
      name: '快速验证', epochs: 10, batchSize: 64,
    });
    expect(plans.find((p) => p.code === 'full')).toMatchObject({
      name: '完整重训', epochs: 100, batchSize: 32,
    });
  });

  it('重复播种不覆盖用户改过的计划', async () => {
    const pool = getTestPool();
    await seedTrainPlans(pool);
    await upsertTrainPlan(pool, {
      code: 'quick', name: '我自己改的', enabled: true,
      epochs: 5, batchSize: 128, scope: 'single', games: ['ssq'],
    });
    expect(await seedTrainPlans(pool)).toBe(0);
    expect(await getTrainPlan(pool, 'quick')).toMatchObject({ name: '我自己改的', epochs: 5 });
  });

  it('seedDatabase 一起播种（幂等）', async () => {
    const pool = getTestPool();
    const first = await seedDatabase(pool);
    expect(first.trainPlansInserted).toBe(3);
    const second = await seedDatabase(pool);
    expect(second.trainPlansInserted).toBe(0);
  });
});

describe('训练计划 CRUD', () => {
  it('写入后能按 code 读回', async () => {
    const pool = getTestPool();
    await upsertTrainPlan(pool, {
      code: 'nightly', name: '夜间全量', enabled: true,
      epochs: 50, batchSize: 16, scope: 'all', games: ['ssq', 'qxc'],
    });
    expect(await getTrainPlan(pool, 'nightly')).toMatchObject({
      name: '夜间全量', epochs: 50, batchSize: 16, scope: 'all', games: ['ssq', 'qxc'],
    });
  });

  it('启用/停用', async () => {
    const pool = getTestPool();
    await upsertTrainPlan(pool, {
      code: 'p', name: 'p', enabled: true, epochs: 10, batchSize: 32,
      scope: 'single', games: [],
    });
    expect(await setTrainPlanEnabled(pool, 'p', false)).toBe(true);
    expect((await getTrainPlan(pool, 'p'))!.enabled).toBe(false);
  });
});

describe('参数校验', () => {
  it('轮数与批大小要在合法区间内', () => {
    expect(isValidTrainParams(30, 32)).toBe(true);
    expect(isValidTrainParams(0, 32)).toBe(false);
    expect(isValidTrainParams(30, 0)).toBe(false);
    expect(isValidTrainParams(10000, 32)).toBe(false);
    expect(isValidTrainParams(10.5, 32)).toBe(false);
  });
});

describe('按计划启动训练', () => {
  it('用计划里的轮数与批大小启动，并把计划代码写进 jobs.options', async () => {
    const pool = getTestPool();
    await upsertTrainPlan(pool, {
      code: 'quick', name: '快速验证', enabled: true,
      epochs: 10, batchSize: 64, scope: 'single', games: [],
    });
    const plan = await getTrainPlan(pool, 'quick');

    const { listRecentTrainJobs } = await import('../../src/lib/train/db');
    const outcome = await runTrainPlan(pool, plan!, { gameCode: 'ssq', triggerUserId: null });
    expect(outcome.jobUuids).toHaveLength(1);

    const jobs = await listRecentTrainJobs(5);
    const job = jobs.find((j) => j.jobUuid === outcome.jobUuids[0]);
    expect(job).toBeDefined();
    expect(job!.options.epochs).toBe(10);
    expect(job!.options.batchSize).toBe(64);
    expect((job!.options as { planCode?: string }).planCode).toBe('quick');
  });

  it('计划没指定彩种时按顺序训全部彩种（串行：每次只训一个）', async () => {
    const pool = getTestPool();
    await upsertTrainPlan(pool, {
      code: 'empty', name: '空', enabled: true, epochs: 10, batchSize: 32,
      scope: 'single', games: [],
    });
    const plan = await getTrainPlan(pool, 'empty');
    const outcome = await runTrainPlan(pool, plan!);
    // 服务器上不能并发训练：8 个 LSTM 同时 fit 会把 4 核 CPU 与内存打满。
    // 一次只启动一个，剩下的由后续的调度 tick 逐个推进。
    expect(outcome.jobUuids).toHaveLength(1);
    expect(outcome.completed).toBe(false);
  });

  it('计划限定了彩种时逐个训（勾选多个 = 一次一个）', async () => {
    const pool = getTestPool();
    await upsertTrainPlan(pool, {
      code: 'some', name: '部分', enabled: true, epochs: 10, batchSize: 32,
      scope: 'all', games: ['ssq', 'dlt'],
    });
    const plan = await getTrainPlan(pool, 'some');
    const outcome = await runTrainPlan(pool, plan!);
    expect(outcome.jobUuids).toHaveLength(1);

    const { listRecentTrainJobs } = await import('../../src/lib/train/db');
    const jobs = await listRecentTrainJobs(5);
    expect(jobs[0]!.gameCode).toBe('ssq');
  });

  it('已有训练在跑 → 这次不启动（串行闸门）', async () => {
    const pool = getTestPool();
    await upsertTrainPlan(pool, {
      code: 'busy', name: '忙', enabled: true, epochs: 10, batchSize: 32,
      scope: 'all', games: ['ssq', 'dlt'],
    });
    const plan = await getTrainPlan(pool, 'busy');

    // 造一个「正在跑」的训练：pid 指向当前进程（一定活着）
    const { insertTrainJob } = await import('../../src/lib/train/db');
    await insertTrainJob({
      jobUuid: 'busy-1', gameCode: 'qxc', scope: 'single',
      status: 'running', triggerUserId: null, pid: process.pid,
      logPath: '/x', options: {},
    });

    const outcome = await runTrainPlan(pool, plan!);
    expect(outcome.busy).toBe(true);
    expect(outcome.jobUuids).toHaveLength(0);
  });
});
