// test/paths.test.ts
//
// 运行时目录解析：采集存档与任务日志的根目录必须**所有读写端一致**。
//
// 服务器上 LOTTERY_RAW_ROOT=/var/lib/lottery/raw（独立于应用目录，重新部署不丢）。
// 早先只有后台「采集存档」列表认这个变量，写入端和别的读取端都写死 'data/raw'，
// 结果写入和读取落到两个目录 —— 存档列表永远是空的，日志还会被写进应用目录。
import './setup.js';
import { describe, it, expect, afterEach } from 'vitest';
import { join, resolve } from 'node:path';
import {
  rawRootSpec,
  rawRoot,
  rawPath,
  allowedRawRoots,
} from '../src/lib/paths.js';

const ORIG_ENV = process.env.LOTTERY_RAW_ROOT;

// 用平台无关的绝对路径（Windows 上 '/var/...' 会被解析成当前盘根目录）。
const ABS_ROOT = resolve(process.cwd(), 'srv', 'lottery', 'raw');

afterEach(() => {
  if (ORIG_ENV === undefined) delete process.env.LOTTERY_RAW_ROOT;
  else process.env.LOTTERY_RAW_ROOT = ORIG_ENV;
});

describe('运行时目录解析', () => {
  it('没配环境变量时用相对 cwd 的 data/raw', () => {
    delete process.env.LOTTERY_RAW_ROOT;
    expect(rawRootSpec()).toBe('data/raw');
    expect(rawRoot()).toBe(resolve(process.cwd(), 'data', 'raw'));
    expect(rawPath('ssq', '1.json')).toBe(join('data', 'raw', 'ssq', '1.json'));
  });

  it('配了环境变量就用它（服务器上指向持久目录）', () => {
    process.env.LOTTERY_RAW_ROOT = ABS_ROOT;
    expect(rawRootSpec()).toBe(ABS_ROOT);
    expect(rawRoot()).toBe(ABS_ROOT);
    expect(rawPath('ssq', '1.json')).toBe(join(ABS_ROOT, 'ssq', '1.json'));
  });

  it('允许的根同时包含环境变量根与历史遗留的 <cwd>/data/raw', () => {
    process.env.LOTTERY_RAW_ROOT = ABS_ROOT;
    const roots = allowedRawRoots();
    expect(roots).toContain(ABS_ROOT);
    // 老库 jobs.log_path 存的是相对路径，换机器/改环境变量后仍要能读
    expect(roots).toContain(resolve(process.cwd(), 'data', 'raw'));
  });
});

describe('写入端跟着环境变量走', () => {
  it('采集任务默认日志落在采集根目录下', async () => {
    process.env.LOTTERY_RAW_ROOT = ABS_ROOT;
    const { parseCollectArgs } = await import('../src/lib/collect/args.js');
    const args = parseCollectArgs([]);
    expect(args.logFile.startsWith(ABS_ROOT)).toBe(true);
  });

  it('采集存档落在采集根目录下', async () => {
    process.env.LOTTERY_RAW_ROOT = ABS_ROOT;
    const { rawRef } = await import('../src/lib/archive.js');
    expect(rawRef('ssq', 1)).toBe(join(ABS_ROOT, 'ssq', '1.json'));
  });

  it('训练日志落在采集根目录下', async () => {
    process.env.LOTTERY_RAW_ROOT = ABS_ROOT;
    const { trainLogPath } = await import('../src/lib/train/runner.js');
    expect(trainLogPath('job-1')).toBe(join(ABS_ROOT, 'train', '.log', 'job-1.log'));
  });

  it('日志路径校验：环境变量根下的路径放行，根外路径拒绝', async () => {
    process.env.LOTTERY_RAW_ROOT = ABS_ROOT;
    const { assertLogPathSafe } = await import('../src/lib/jobs/log-stream.js');
    expect(() => assertLogPathSafe(join(ABS_ROOT, 'ssq', '.log', 'x.log'))).not.toThrow();
    expect(() => assertLogPathSafe(resolve(process.cwd(), 'etc', 'passwd'))).toThrow();
    // 老库的相对路径仍然放行
    expect(() => assertLogPathSafe('data/raw/ssq/.log/x.log')).not.toThrow();
  });
});
