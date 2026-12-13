// test/setup/progress.test.ts
//
// 初始化向导的进度通道：服务端写 → 客户端轮询。
//
// 为什么需要：第 ① 页建 15 张表（约 17 秒）、第 ④ 页导入 3.8 万期历史数据
// （约 16 秒），都是同步的 server action —— 浏览器拿不到中间状态，
// 用户只看到一个转圈的按钮，很容易以为卡住了而重复点击。
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createProgressReporter,
  readProgress,
  isValidProgressId,
  clearProgress,
} from '../../src/lib/setup/progress';
import { seedDataDirs } from '../../src/lib/backup/seed-data';

let savedRawRoot: string | undefined;
let tmpRoot: string;

beforeEach(() => {
  savedRawRoot = process.env.LOTTERY_RAW_ROOT;
  tmpRoot = mkdtempSync(join(tmpdir(), 'setup-progress-'));
  process.env.LOTTERY_RAW_ROOT = tmpRoot;
});

afterEach(() => {
  if (savedRawRoot === undefined) delete process.env.LOTTERY_RAW_ROOT;
  else process.env.LOTTERY_RAW_ROOT = savedRawRoot;
  rmSync(tmpRoot, { recursive: true, force: true });
});

describe('进度上报', () => {
  it('写进去能读回来', () => {
    const reporter = createProgressReporter('abc123', 4);
    expect(reporter).not.toBeNull();
    reporter!.update(42, '正在导入历史数据…', '已解析 38,543 期');

    const read = readProgress('abc123');
    expect(read).not.toBeNull();
    expect(read!.percent).toBe(42);
    expect(read!.stage).toBe('正在导入历史数据…');
    expect(read!.detail).toBe('已解析 38,543 期');
    expect(read!.state).toBe('running');
    expect(read!.step).toBe(4);
  });

  it('进度文件写在运行时数据目录里（跨进程也读得到）', () => {
    const reporter = createProgressReporter('files-1', 1);
    reporter!.update(10, 'x');
    expect(existsSync(join(tmpRoot, 'setup', 'progress', 'files-1.json'))).toBe(true);
  });

  it('结束时状态是 done / 失败时是 error', () => {
    const ok = createProgressReporter('done-1', 1);
    ok!.done('完成');
    expect(readProgress('done-1')!.state).toBe('done');
    expect(readProgress('done-1')!.percent).toBe(100);

    const bad = createProgressReporter('err-1', 1);
    bad!.fail('建表失败', 'Access denied');
    expect(readProgress('err-1')!.state).toBe('error');
    expect(readProgress('err-1')!.detail).toBe('Access denied');
  });

  it('百分比被夹在 0–100', () => {
    const reporter = createProgressReporter('clamp-1', 1);
    reporter!.update(-50, 'x');
    expect(readProgress('clamp-1')!.percent).toBe(0);
    reporter!.update(999, 'x');
    expect(readProgress('clamp-1')!.percent).toBe(100);
  });

  it('没有进度时读出来是 null（客户端会退化成只显示耗时）', () => {
    expect(readProgress('never-written')).toBeNull();
  });

  it('非法 id 一律拒绝（id 会拼进文件路径 —— 必须防路径穿越）', () => {
    for (const bad of ['../etc/passwd', 'a/b', '..', 'a\\b', '', 'x'.repeat(65), 'a b']) {
      expect(isValidProgressId(bad), `不该接受：${bad}`).toBe(false);
      expect(readProgress(bad)).toBeNull();
      expect(createProgressReporter(bad, 1)).toBeNull();
    }
    expect(isValidProgressId('abc-123_XYZ')).toBe(true);
  });

  it('删掉之后读不到了', () => {
    const reporter = createProgressReporter('del-1', 1);
    reporter!.update(10, 'x');
    expect(readProgress('del-1')).not.toBeNull();
    clearProgress('del-1');
    expect(readProgress('del-1')).toBeNull();
  });
});

describe('历史数据包的搜索目录', () => {
  it('包含 data/backups（应用自己写备份归档的地方）', () => {
    // 不包含它的话，向导第 ④ 页会一个数据包都找不到 ——
    // 初始化「成功」了却没导入任何历史数据（实测踩过）。
    const dirs = seedDataDirs();
    expect(dirs).toContain(join(process.cwd(), 'data', 'backups'));
  });

  it('包含 seed-data 与 data/seed（部署与开发机的约定位置）', () => {
    const dirs = seedDataDirs();
    expect(dirs).toContain(join(process.cwd(), 'seed-data'));
    expect(dirs).toContain(join(process.cwd(), 'data', 'seed'));
  });

  it('LOTTERY_SEED_DIR 排在最前面', () => {
    const saved = process.env.LOTTERY_SEED_DIR;
    process.env.LOTTERY_SEED_DIR = '/tmp/my-seed';
    try {
      expect(seedDataDirs()[0]).toBe('/tmp/my-seed');
    } finally {
      if (saved === undefined) delete process.env.LOTTERY_SEED_DIR;
      else process.env.LOTTERY_SEED_DIR = saved;
    }
  });
});
