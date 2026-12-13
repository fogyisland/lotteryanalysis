// test/train/spawn-args.test.ts
//
// 后台任务传给脚本的命令行参数 —— 拼错/多传都会让脚本**在装 tee 之前**退出，
// 结果是：日志 0 字节、错误被 stdio:'ignore' 丢掉、任务行最后只剩「pid dead」。
//
// 这个 bug 真的发生过：runner 传了 'tsx' + 脚本路径，而 spawnNodeScript
// 已经负责把它们放到正确位置 → 子进程收到多余的位置参数 →
// 训练脚本（参数解析严格）直接抛「多余的参数」退出 → 用户只看到「日志为空」。
//
// 采集脚本的参数解析不严格（多余的位置参数被忽略）→ 同样的写法在采集那边
// 一直没暴露 —— 所以这里**两个都要测**。
import { describe, it, expect } from 'vitest';
import { buildTrainArgs } from '../../src/lib/train/runner.js';
import { buildCollectArgs } from '../../src/lib/jobs/runner.js';
import { parseTrainArgs } from '../../src/lib/train/args.js';
import { parseCollectArgs } from '../../src/lib/collect/args.js';

describe('后台训练的命令行参数', () => {
  it('能被训练脚本的参数解析接受（没有多余的位置参数）', () => {
    const args = buildTrainArgs(
      { gameCode: 'ssq', epochs: 10, batchSize: 32 },
      'job-1',
      '/tmp/train/job-1.log',
    );
    const parsed = parseTrainArgs(args);
    expect(parsed.gameCode).toBe('ssq');
    expect(parsed.jobId).toBe('job-1');
    expect(parsed.logFile).toBe('/tmp/train/job-1.log');
    expect(parsed.epochs).toBe(10);
    expect(parsed.batchSize).toBe(32);
  });

  it('不含 tsx 与脚本路径（那两样由 spawnNodeScript 负责）', () => {
    const args = buildTrainArgs({ gameCode: 'ssq' }, 'job-1', '/tmp/train/job-1.log');
    expect(args).not.toContain('tsx');
    expect(args.some((a) => a.includes('train-lstm'))).toBe(false);
    // 每一个都得是 --xxx= 形式（位置参数会被当成彩种）
    for (const arg of args) {
      expect(arg.startsWith('--'), `不该有位置参数：${arg}`).toBe(true);
    }
  });

  it('不传轮数与批量时就没有那两个参数', () => {
    const args = buildTrainArgs({ gameCode: 'ssq' }, 'job-1', '/tmp/train/job-1.log');
    expect(args.some((a) => a.startsWith('--epochs='))).toBe(false);
    expect(args.some((a) => a.startsWith('--batch-size='))).toBe(false);
  });
});

describe('后台采集的命令行参数', () => {
  it('能被采集脚本的参数解析接受（没有多余的位置参数）', () => {
    const args = buildCollectArgs(
      { gameCode: 'ssq', planCode: 'daily', full: false, replay: false, recentDraws: 3 },
      'batch-1',
      '/tmp/ssq/.log/batch-1.log',
      'job-1',
    );
    const parsed = parseCollectArgs(args);
    expect(parsed.games).toEqual(['ssq']);
    expect(parsed.batchId).toBe('batch-1');
    expect(parsed.logFile).toBe('/tmp/ssq/.log/batch-1.log');
    expect(parsed.jobId).toBe('job-1');
    expect(parsed.planCode).toBe('daily');
    expect(parsed.maxDraws).toBe(3);
  });

  it('不含 tsx 与脚本路径', () => {
    const args = buildCollectArgs(
      { gameCode: 'ssq', recentDraws: 3 },
      'batch-1',
      '/tmp/ssq/.log/batch-1.log',
      'job-1',
    );
    expect(args).not.toContain('tsx');
    expect(args.some((a) => a.includes('collect.ts'))).toBe(false);
    for (const arg of args) {
      expect(arg.startsWith('--'), `不该有位置参数：${arg}`).toBe(true);
    }
  });

  it('--full 与 --recent 互斥（只传一个）', () => {
    const full = buildCollectArgs(
      { gameCode: 'ssq', full: true, recentDraws: 3 },
      'b', '/tmp/x.log', 'j',
    );
    expect(full).toContain('--full');
    expect(full.some((a) => a.startsWith('--recent='))).toBe(false);

    const recent = buildCollectArgs(
      { gameCode: 'ssq', full: false, recentDraws: 5 },
      'b', '/tmp/x.log', 'j',
    );
    expect(recent).toContain('--recent=5');
    expect(recent).not.toContain('--full');
  });
});
