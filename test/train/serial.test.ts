// test/train/serial.test.ts
//
// 串行训练：同一台服务器上同一时刻只允许一个训练任务在跑。
//
// 为什么这是硬要求：8 个 LSTM 同时 fit 会把 4 核 CPU 与内存打满
//（每个 LSTM 都要吃一份特征张量），训练页本来也不支持并发。
// 闸门放在 spawnTrain（唯一的启动入口）—— 后台按钮、调度器、命令行
// 三条路径都受同一把锁约束，不存在「从某个入口绕过去」的情况。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as cp from 'node:child_process';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { insertTrainJob, listRunningTrainJobs } from '../../src/lib/train/db';
import { spawnTrain, TrainRunningError } from '../../src/lib/train/runner';
import { isTrainJobAlive } from '../../src/lib/train/db';

// 掐掉真正的 spawn：串行闸门要测的是「放不放行」，不是训练进程本身。
vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof cp>('node:child_process');
  return {
    ...actual,
    spawn: vi.fn(() => ({ pid: 4242, unref: () => {} })),
  };
});

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('串行闸门', () => {
  it('已有训练在跑 → 拒绝启动新的（抛 TrainRunningError，指向正在跑的那个）', async () => {
    await insertTrainJob({
      jobUuid: 'running-1', gameCode: 'ssq', scope: 'single',
      status: 'running', triggerUserId: null, pid: process.pid,
      logPath: '/x', options: {},
    });

    await expect(spawnTrain({ gameCode: 'dlt', triggerUserId: null })).rejects.toBeInstanceOf(
      TrainRunningError,
    );
  });

  it('拒绝时给出的 uuid 指向「正在跑的那个」，而不是新要训的彩种', async () => {
    await insertTrainJob({
      jobUuid: 'running-1', gameCode: 'ssq', scope: 'single',
      status: 'running', triggerUserId: null, pid: process.pid,
      logPath: '/x', options: {},
    });

    await expect(spawnTrain({ gameCode: 'dlt', triggerUserId: null })).rejects.toMatchObject({
      existingJobUuid: 'running-1',
    });
  });

  it('上一个训练已结束 → 放行下一个', async () => {
    await insertTrainJob({
      jobUuid: 'finished-1', gameCode: 'ssq', scope: 'single',
      status: 'done', triggerUserId: null, pid: process.pid,
      logPath: '/x', options: {},
    });

    // spawn 已被 mock 掉，不会真的拉起训练进程。
    const result = await spawnTrain({ gameCode: 'dlt', triggerUserId: null });
    expect(result.jobUuid).toBeTruthy();
  });
});

describe('存活判定（看门狗与串行闸门共用同一口径）', () => {
  // started_at 用**当前时间**（不是固定的历史时间）：超过 6 小时的任务会被
  // 判成「卡死」（见 TRAIN_JOB_MAX_DURATION_MS），固定的历史时间戳会被误判。
  const startedAt = (): string => {
    const d = new Date();
    const pad = (n: number): string => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
      + ` ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };

  const base = {
    id: 1,
    jobUuid: 'j1',
    gameCode: 'ssq',
    scope: 'single' as const,
    status: 'running' as const,
    triggerUserId: null,
    startedAt: startedAt(),
    finishedAt: null,
    logPath: '/x',
    exitCode: null,
    error: null,
    options: {},
    finalLoss: null,
    artifactVersion: null,
    dataSnapshot: null,
    trainDraws: null,
    planCode: null,
  };

  it('pid 活着 → 活着', () => {
    const job = { ...base, pid: process.pid };
    expect(isTrainJobAlive(job)).toBe(true);
  });

  it('pid 为空但还在宽限期内 → 算活着（刚建行还没写 pid）', () => {
    const job = { ...base, pid: null };
    // 刚建行：现在 + 10 秒
    const now = Date.now() + 10_000;
    expect(isTrainJobAlive(job, now)).toBe(true);
  });

  it('pid 为空且超过宽限期 → 算死了（看门狗要回收它）', () => {
    const job = { ...base, pid: null };
    // 建行已经过去 5 分钟（> 60 秒宽限期）
    const now = Date.now() + 5 * 60_000;
    expect(isTrainJobAlive(job, now)).toBe(false);
  });

  it('已结束的任务 → 不算活着', () => {
    const job = { ...base, status: 'done' as const, pid: process.pid };
    expect(isTrainJobAlive(job)).toBe(false);
  });

  it('日志很久没更新 → 不算活着（卡死兜底）', () => {
    // pid 还活着，但日志半小时没动 → 判成卡死，闸门放开、看门狗回收。
    // 判据是「日志有没有在长」而不是「跑了多久」——
    // 一次合法的训练可以很长（500 轮 × 57 秒 ≈ 7.9 小时），
    // 用总时长去判会误杀正常训练。
    const logPath = join(mkdtempSync(join(tmpdir(), 'train-stall-')), 'stuck.log');
    writeFileSync(logPath, 'x');
    // 把日志的修改时间改成 3 小时前 —— 阈值是 120 分钟（见 TRAIN_JOB_STALL_MINUTES）
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
    utimesSync(logPath, old, old);

    const job = { ...base, pid: process.pid, logPath };
    expect(isTrainJobAlive(job)).toBe(false);
  });

  it('日志还在更新 → 活着（哪怕跑了很久）', () => {
    const logPath = join(mkdtempSync(join(tmpdir(), 'train-live-')), 'live.log');
    writeFileSync(logPath, 'x');
    const job = { ...base, pid: process.pid, logPath };
    expect(isTrainJobAlive(job)).toBe(true);
  });

  it('活动任务列表只含真的在跑的那些', async () => {
    await insertTrainJob({
      jobUuid: 'alive-1', gameCode: 'ssq', scope: 'single',
      status: 'running', triggerUserId: null, pid: process.pid,
      logPath: '/x', options: {},
    });
    await insertTrainJob({
      jobUuid: 'stale-1', gameCode: 'dlt', scope: 'single',
      status: 'running', triggerUserId: null, pid: null,
      logPath: '/x', options: {},
    });

    const rows = await listRunningTrainJobs();
    expect(rows).toHaveLength(2);
    // stale-1 的 started_at 是「现在」，在宽限期内 → 也算活着
    expect(rows.filter((job) => isTrainJobAlive(job))).toHaveLength(2);
  });
});
