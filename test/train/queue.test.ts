// 顺序训练队列（后台「按顺序训练全部模型」按钮 → 调度器逐个推进）。
import '../_lib/mock-client.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import * as runner from '../../src/lib/train/runner.js';
import { finishTrainJob, getTrainJob, insertTrainJob } from '../../src/lib/train/db.js';
import {
  cancelTrainQueue,
  enqueueSequentialTraining,
  getTrainQueueItem,
  listActiveTrainQueue,
  listLatestTrainQueue,
  pumpTrainQueue,
  sequentialTrainingTargets,
  TrainQueueActiveError,
} from '../../src/lib/train/queue.js';
import { GAME_META } from '../../src/lib/predict/game-meta.js';

const EPOCHS = 30;
const BATCH = 32;

/** 模拟「spawnTrain 真的起了一个任务」：补一行 running 的训练任务。 */
async function fakeRunningJob(jobUuid: string, gameCode: string): Promise<void> {
  await insertTrainJob({
    jobUuid,
    gameCode,
    scope: 'single',
    status: 'running',
    // model_train_jobs.trigger_user_id 有外键指向 users —— 测试库里没有用户，用 null。
    triggerUserId: null,
    pid: null, // 没 pid 的新行有 60 秒宽限期 → 视为活着
    logPath: `data/raw/train/.log/${jobUuid}.log`,
    options: { epochs: EPOCHS, batchSize: BATCH, trigger: 'manual' },
  });
}

function mockSpawnOk() {
  let seq = 0;
  return vi.spyOn(runner, 'spawnTrain').mockImplementation(async (opts) => {
    seq += 1;
    const jobUuid = `job-${seq}`;
    await fakeRunningJob(jobUuid, opts.gameCode);
    return { jobUuid, pid: 4242, logPath: `/x/${jobUuid}.log` };
  });
}

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('sequentialTrainingTargets', () => {
  it('按目录顺序：每个彩种先主号区，有特别号的再特别号区', () => {
    const targets = sequentialTrainingTargets();
    const codes = Object.keys(GAME_META);
    const withSpecial = codes.filter((code) => GAME_META[code as keyof typeof GAME_META].specialPick !== null);

    expect(targets).toHaveLength(codes.length + withSpecial.length);
    expect(targets[0]).toEqual({ gameCode: codes[0], zone: 'main' });
    // 第一个彩种有特别号 → 紧跟着就是它的特别号区
    if (withSpecial.includes(codes[0]!)) {
      expect(targets[1]).toEqual({ gameCode: codes[0], zone: 'special' });
    }
    // 主号区保持目录顺序
    expect(targets.filter((t) => t.zone === 'main').map((t) => t.gameCode)).toEqual(codes);
    // 没有特别号的彩种不会出现 special 项
    for (const code of codes) {
      const hasSpecial = withSpecial.includes(code);
      expect(targets.some((t) => t.gameCode === code && t.zone === 'special')).toBe(hasSpecial);
    }
  });
});

describe('enqueueSequentialTraining', () => {
  it('一次性入队全部任务，参数原样落库', async () => {
    const { runId, items } = await enqueueSequentialTraining({
      epochs: EPOCHS,
      batchSize: BATCH,
      planCode: 'daily',
      triggerUserId: 7,
    });

    expect(items).toHaveLength(sequentialTrainingTargets().length);
    expect(items.every((item) => item.status === 'queued')).toBe(true);
    expect(items.every((item) => item.runId === runId)).toBe(true);
    expect(items[0]).toMatchObject({
      gameCode: sequentialTrainingTargets()[0]!.gameCode,
      zone: 'main',
      epochs: EPOCHS,
      batchSize: BATCH,
      planCode: 'daily',
      triggerUserId: 7,
      jobUuid: null,
      error: null,
    });
    // 入队顺序 = 执行顺序（id 递增）
    expect(items.map((item) => item.id)).toEqual([...items.map((item) => item.id)].sort((a, b) => a - b));
    expect(await listLatestTrainQueue()).toHaveLength(items.length);
    expect(await listActiveTrainQueue()).toHaveLength(items.length);
  });

  it('已有未结束的队列时拒绝再入队', async () => {
    await enqueueSequentialTraining({ epochs: EPOCHS, batchSize: BATCH, planCode: null, triggerUserId: 1 });
    await expect(
      enqueueSequentialTraining({ epochs: EPOCHS, batchSize: BATCH, planCode: null, triggerUserId: 1 }),
    ).rejects.toBeInstanceOf(TrainQueueActiveError);
  });
});

describe('pumpTrainQueue', () => {
  it('空闲时起队首任务；上一个没跑完时不启动下一个', async () => {
    const spawn = mockSpawnOk();
    const { items } = await enqueueSequentialTraining({
      epochs: EPOCHS, batchSize: BATCH, planCode: null, triggerUserId: 1,
    });

    const first = await pumpTrainQueue();
    expect(first.started?.id).toBe(items[0]!.id);
    expect(first.started?.status).toBe('running');
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
      gameCode: items[0]!.gameCode,
      zone: items[0]!.zone,
      epochs: EPOCHS,
      batchSize: BATCH,
      trigger: 'manual',
      triggerUserId: 1,
    }));
    const stored = await getTrainQueueItem(items[0]!.id);
    expect(stored).toMatchObject({ status: 'running', jobUuid: 'job-1' });

    // 任务还在跑 → 什么都不启动
    const second = await pumpTrainQueue();
    expect(second.started).toBeNull();
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('上一个任务结束后结算终态，并起下一个', async () => {
    const spawn = mockSpawnOk();
    const { items } = await enqueueSequentialTraining({
      epochs: EPOCHS, batchSize: BATCH, planCode: null, triggerUserId: 1,
    });
    await pumpTrainQueue();

    await finishTrainJob('job-1', 'done', null, 0);
    const next = await pumpTrainQueue();
    expect(next.settled.map((item) => item.status)).toEqual(['done']);
    expect((await getTrainQueueItem(items[0]!.id))?.status).toBe('done');
    expect(next.started?.id).toBe(items[1]!.id);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('失败的任务把错误带进队列项，并继续训后面的', async () => {
    const spawn = vi.spyOn(runner, 'spawnTrain').mockRejectedValueOnce(new Error('插行失败'));
    spawn.mockImplementation(async (opts) => {
      await fakeRunningJob('job-2', opts.gameCode);
      return { jobUuid: 'job-2', pid: 1, logPath: '/x' };
    });
    const { items } = await enqueueSequentialTraining({
      epochs: EPOCHS, batchSize: BATCH, planCode: null, triggerUserId: 1,
    });

    const first = await pumpTrainQueue();
    expect(first.started).toBeNull();
    expect(first.startError).toBe('插行失败');
    expect(await getTrainQueueItem(items[0]!.id)).toMatchObject({ status: 'failed', error: '插行失败' });

    const second = await pumpTrainQueue();
    expect(second.started?.id).toBe(items[1]!.id);
  });

  it('闸门被别的训练占着（TrainRunningError）时保持排队，不标失败', async () => {
    vi.spyOn(runner, 'spawnTrain').mockRejectedValue(new runner.TrainRunningError('other'));
    const { items } = await enqueueSequentialTraining({
      epochs: EPOCHS, batchSize: BATCH, planCode: null, triggerUserId: 1,
    });

    const result = await pumpTrainQueue();
    expect(result.started).toBeNull();
    expect(result.startError).toBeNull();
    expect((await getTrainQueueItem(items[0]!.id))?.status).toBe('queued');
    expect(await listActiveTrainQueue()).toHaveLength(items.length);
  });

  it('队列为空时什么都不做', async () => {
    const spawn = vi.spyOn(runner, 'spawnTrain');
    const result = await pumpTrainQueue();
    expect(result).toEqual({ started: null, settled: [], remaining: 0, startError: null });
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('cancelTrainQueue', () => {
  it('未开始的全部作废，并返回正在跑的任务供调用方取消', async () => {
    mockSpawnOk();
    const { items } = await enqueueSequentialTraining({
      epochs: EPOCHS, batchSize: BATCH, planCode: null, triggerUserId: 1,
    });
    await pumpTrainQueue();

    const { cancelled, runningJobUuids } = await cancelTrainQueue();
    expect(cancelled).toBe(items.length);
    expect(runningJobUuids).toEqual(['job-1']);
    expect(await listActiveTrainQueue()).toHaveLength(0);
    expect((await getTrainQueueItem(items[0]!.id))?.status).toBe('cancelled');
    expect((await getTrainQueueItem(items[1]!.id))?.status).toBe('cancelled');

    // 任务行本身还在（由调用方去杀进程 + 落终态），队列已经不再推进它
    expect((await getTrainJob('job-1'))?.status).toBe('running');
    const after = await pumpTrainQueue();
    expect(after.started).toBeNull();
  });
});
