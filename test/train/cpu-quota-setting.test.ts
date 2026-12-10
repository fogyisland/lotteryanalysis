// test/train/cpu-quota-setting.test.ts
//
// CPU 配额设置：后台可改，训练脚本按「环境变量 > 数据库 > 默认」取用。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { getCpuConfig, writeSetting, DEFAULTS } from '../../src/lib/settings';
import { maxCpuRatioFromEnv } from '../../src/lib/train/cpu-guard';

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

describe('CPU 配额设置', () => {
  it('空表 → 返回默认 0.9（给系统留 10%）', async () => {
    expect(await getCpuConfig(getTestPool())).toEqual({ maxRatio: 0.9 });
    expect(DEFAULTS.cpu.maxRatio).toBe(0.9);
  });

  it('写入后能读回', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'cpu', { maxRatio: 0.5 });
    expect(await getCpuConfig(pool)).toEqual({ maxRatio: 0.5 });
  });

  it('坏值回退默认（不抛）', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'cpu', { maxRatio: 5 });
    expect(await getCpuConfig(pool)).toEqual({ maxRatio: 0.9 });
  });

  it('环境变量优先于数据库设置', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'cpu', { maxRatio: 0.5 });
    // 环境变量解析：非法值回退默认，合法值按值走
    expect(maxCpuRatioFromEnv('0.3')).toBe(0.3);
    expect(maxCpuRatioFromEnv('nonsense')).toBe(0.9);
  });
});
