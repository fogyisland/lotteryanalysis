import '../_lib/mock-client.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { pidAlive } from '../../src/lib/scheduler/pid-alive.js';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import {
  cancelTrainJobRow,
  countTrainJobsByStatus,
  findRunningTrainJobForGame,
  finishTrainJob,
  getTrainJob,
  insertTrainJob,
  listRecentTrainJobs,
  listRunningTrainJobs,
  reapDeadTrainJobs,
  stderrLogPath,
  summarizeTrainLog,
} from '../../src/lib/train/db.js';

const pool = getTestPool;

describe('model_train_jobs CRUD', () => {
  function expectDate(value: Date | string | null): void {
    if (value === null) {
      expect(value).toBeNull();
      return;
    }
    if (value instanceof Date) {
      expect(value.toISOString()).toMatch(/^\d{4}-\d{2}-\d{2}/);
      return;
    }
    expect(value).toMatch(/^\d{4}-\d{2}-\d{2}/);
  }

  beforeEach(async () => {
    await truncateAllTables(getTestPool());
  });

  function baseJob(overrides: Partial<Parameters<typeof insertTrainJob>[0]> = {}) {
    return {
      jobUuid: 'train-1',
      gameCode: 'ssq',
      scope: 'single' as const,
      status: 'pending' as const,
      triggerUserId: null,
      pid: null,
      logPath: 'data/raw/train/.log/train-1.log',
      options: { epochs: 50, batchSize: 32, trigger: 'manual' },
      ...overrides,
    };
  }

  it('insertTrainJob + getTrainJob 往返字段一致', async () => {
    const inserted = await insertTrainJob(baseJob());
    expect(inserted.id).toBeGreaterThan(0);
    expectDate(inserted.startedAt);
    expect(inserted.options).toEqual({ epochs: 50, batchSize: 32, trigger: 'manual' });

    const fetched = (await getTrainJob('train-1'))!;
    expect(fetched).not.toBeNull();
    expect(fetched.gameCode).toBe('ssq');
    expect(fetched.scope).toBe('single');
    expect(fetched.status).toBe('pending');
    expect(fetched.exitCode).toBeNull();
    expect(fetched.error).toBeNull();
  });

  it('重复 job_uuid 抛错', async () => {
    await insertTrainJob(baseJob());
    await expect(insertTrainJob(baseJob())).rejects.toThrow();
  });

  it('findRunningTrainJobForGame 只返回 pending/running 中最早的一条', async () => {
    await insertTrainJob(baseJob({ jobUuid: 'done-1', status: 'done' }));
    expect(await findRunningTrainJobForGame('ssq')).toBeNull();

    await insertTrainJob(baseJob({ jobUuid: 'running-1', status: 'running', pid: 1 }));
    await insertTrainJob(baseJob({ jobUuid: 'pending-1', status: 'pending' }));
    const owner = await findRunningTrainJobForGame('ssq');
    expect(owner?.jobUuid).toBe('running-1');

    // 其他彩种互不干扰。
    expect(await findRunningTrainJobForGame('dlt')).toBeNull();
  });

  it('finishTrainJob 只允许活动任务进入终态', async () => {
    await insertTrainJob(baseJob());
    expect(await finishTrainJob('train-1', 'failed', 'boom', 1)).toBe(true);

    const fetched = (await getTrainJob('train-1'))!;
    expect(fetched.status).toBe('failed');
    expect(fetched.error).toBe('boom');
    expect(fetched.exitCode).toBe(1);
    expectDate(fetched.finishedAt);

    // 已经是终态，后到的写入必须影响 0 行（避免覆盖取消状态）。
    expect(await finishTrainJob('train-1', 'done', null, 0)).toBe(false);
  });

  it('取消后训练进程回写 done 不会覆盖 cancelled', async () => {
    await insertTrainJob(baseJob({ status: 'running', pid: 123 }));
    expect(await cancelTrainJobRow('train-1', 'cancelled by admin')).toBe(true);
    expect(await finishTrainJob('train-1', 'done', null, 0)).toBe(false);

    const fetched = (await getTrainJob('train-1'))!;
    expect(fetched.status).toBe('cancelled');
    expect(fetched.error).toBe('cancelled by admin');
    // 已取消的任务再次取消应返回 false（调用方按 not_running 处理）。
    expect(await cancelTrainJobRow('train-1')).toBe(false);
  });

  it('listRunningTrainJobs / listRecentTrainJobs / countTrainJobsByStatus', async () => {
    await insertTrainJob(baseJob({ jobUuid: 'a', status: 'done' }));
    await insertTrainJob(baseJob({ jobUuid: 'b', status: 'running', pid: 1 }));
    await insertTrainJob(baseJob({ jobUuid: 'c', status: 'pending' }));

    expect((await listRunningTrainJobs()).map((job) => job.jobUuid)).toEqual(['b', 'c']);
    expect((await listRecentTrainJobs(2)).map((job) => job.jobUuid)).toHaveLength(2);

    const stats = await countTrainJobsByStatus();
    expect(stats.total).toBe(3);
    expect(stats.running).toBe(2);
    expect(stats.done).toBe(1);
    expect(stats.failed).toBe(0);
  });

  it('reapDeadTrainJobs 只清理真的死掉的 running 任务', async () => {
    // pid 为空、且是**刚建行**的 → 在 60 秒宽限期内，**不算死**。
    // 早先这里会被立刻判成僵尸：spawnTrain 是「插行(pending) → spawn →
    // 回写 pid」三步，中间有个几百毫秒的窗口，管理员在训练刚起的几秒内
    // 打开训练页就会把它标成 failed —— 而训练进程其实已经在跑，
    // 闸门以为空闲 → 允许第二个训练并发启动。
    await insertTrainJob(baseJob({ jobUuid: 'dead', status: 'running', pid: null }));
    await insertTrainJob(baseJob({ jobUuid: 'alive', status: 'running', pid: process.pid }));
    await insertTrainJob(baseJob({ jobUuid: 'pending', status: 'pending' }));

    expect(await reapDeadTrainJobs()).toBe(0);
    expect((await getTrainJob('dead'))!.status).toBe('running');
    expect((await getTrainJob('alive'))!.status).toBe('running');
    expect((await getTrainJob('pending'))!.status).toBe('pending');
  });

  it('日志不更新的任务会被回收**并杀掉进程**（卡死兜底）', async () => {
    // 训练进程「活着但卡死」时 pid 一直有效 → 串行闸门永远认为有人在训，
    // 不训练也不报错。判据是**日志有没有在长**（每轮写一次），
    // 不是「跑了多久」—— 合法训练可以很长（500 轮 ≈ 7.9 小时）。
    //
    // ⚠ 必须用**真的子进程**当 pid，不能用 process.pid：
    // 回收逻辑现在会真的把卡死的进程杀掉（否则它继续吃 CPU，
    // 而串行闸门已经放行第二个训练 → 两个 LSTM 抢 CPU/内存），
    // 用 process.pid 会把 vitest 自己杀掉。
    //
    // ⚠ 子进程的命令行里必须带着任务号（`--job-id=<uuid>`）——
    // 杀之前要确认这个 pid 确实是「我们那个」训练进程（pid 可能被系统回收复用，
    // 误杀无辜进程在生产上是不能接受的事）。
    const jobUuid = 'stuck-job-0000-0000-0000-000000000000';
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', jobUuid], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const logPath = join(mkdtempSync(join(tmpdir(), 'train-stall-')), 'stuck.log');
    writeFileSync(logPath, 'x');
    // 把日志的修改时间改成 3 小时前 —— 阈值是 120 分钟（见 TRAIN_JOB_STALL_MINUTES）
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
    utimesSync(logPath, old, old);

    try {
      await insertTrainJob(baseJob({
        jobUuid, status: 'running', pid: child.pid!, logPath,
      }));

      expect(await reapDeadTrainJobs()).toBe(1);
      expect((await getTrainJob(jobUuid))!.status).toBe('failed');

      // 进程必须**真的被杀掉**（这是修复的核心：不杀的话卡死进程继续吃 CPU，
      // 而串行闸门已经放行了第二个训练 → 并发）。
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(pidAlive(child.pid!), '卡死的训练进程应该被杀掉').toBe(false);
    } finally {
      if (child.pid && pidAlive(child.pid)) child.kill('SIGKILL');
    }
  });

  it('pid 已被系统复用（不是我们的训练进程）→ 只标状态，不杀进程', async () => {
    // 训练早就退了，pid 被别的进程占用 → 绝不能把那个无辜进程杀掉。
    const jobUuid = 'reused-job-0000-0000-0000-000000000000';
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const logPath = join(mkdtempSync(join(tmpdir(), 'train-reuse-')), 'stuck.log');
    writeFileSync(logPath, 'x');
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
    utimesSync(logPath, old, old);

    try {
      await insertTrainJob(baseJob({
        jobUuid, status: 'running', pid: child.pid!, logPath,
      }));

      expect(await reapDeadTrainJobs()).toBe(1);
      expect((await getTrainJob(jobUuid))!.status).toBe('failed');
      await new Promise((resolve) => setTimeout(resolve, 300));
      // 非 Linux 平台没有 /proc 可查，只能相信 pid —— 断言只在能校验时成立
      if (process.platform === 'linux') {
        expect(pidAlive(child.pid!), '无关进程不该被杀掉').toBe(true);
      }
    } finally {
      if (child.pid && pidAlive(child.pid)) child.kill('SIGKILL');
    }
  });

  it('回收时把日志里的真实原因写进 error（不再只有「pid dead」）', async () => {
    // 训练脚本自己退出时（拒绝训练 / 参数错 / 数据没了…），看门狗原来只写
    // 「watchdog: pid dead」—— 真实原因被吃掉，管理员只能自己去翻日志。
    const jobUuid = 'reason-job-0000-0000-0000-000000000000';
    const logPath = join(mkdtempSync(join(tmpdir(), 'train-reason-')), 'out.log');
    writeFileSync(logPath, [
      '[train-lstm] TensorFlow 后端：tfjs（纯 JS，明显较慢）',
      '[train-lstm] 拒绝训练：当前环境没有 tfjs-node 原生后端。',
      '[!] 训练失败',
    ].join('\n'), 'utf8');

    await insertTrainJob(baseJob({
      // 一个已经不存在的 pid（进程早就退了）→ 判定为「进程已退出」
      jobUuid, status: 'running', pid: 999_999, logPath,
    }));

    expect(await reapDeadTrainJobs()).toBe(1);
    const job = await getTrainJob(jobUuid);
    expect(job!.status).toBe('failed');
    expect(job!.error).toContain('拒绝训练');
  });

  it('summarizeTrainLog：日志没有 / 是空 → 不编造原因', () => {
    expect(summarizeTrainLog(null)).toBeNull();
    expect(summarizeTrainLog('/不存在的/日志.log')).toBeNull();
    const empty = join(mkdtempSync(join(tmpdir(), 'train-empty-')), 'empty.log');
    writeFileSync(empty, '   \n\n', 'utf8');
    expect(summarizeTrainLog(empty)).toBeNull();
  });

  it('stderrLogPath：xxx.log → xxx.stderr.log（runner 与摘要都按这条规则找副本）', () => {
    expect(stderrLogPath('/tmp/train/job-1.log')).toBe('/tmp/train/job-1.stderr.log');
    expect(stderrLogPath('/tmp/train/没有后缀')).toBe('/tmp/train/没有后缀.stderr.log');
  });

  it('summarizeTrainLog：主日志为空 → 退回 stderr 副本', () => {
    const dir = mkdtempSync(join(tmpdir(), 'train-stderr-'));
    const logPath = join(dir, 'job-1.log');
    writeFileSync(logPath, '', 'utf8');
    // 脚本还没装 tee 就崩掉（模块解析失败）时，报错只在这份副本里
    writeFileSync(
      stderrLogPath(logPath),
      "Error: Cannot find module 'tsx'\n    at Module._resolveFilename\n",
      'utf8',
    );
    expect(summarizeTrainLog(logPath)).toContain('Cannot find module');
  });
});
