// 训练参数默认值（settings.train）—— 后台「训练设置」页写的，训练页读它。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { DEFAULTS, getTrainConfig, writeSetting } from '../../src/lib/settings';

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

describe('训练参数默认值', () => {
  it('没配置过时用默认值（100 轮 / 批 32）', async () => {
    expect(await getTrainConfig(getTestPool())).toEqual(DEFAULTS.train);
    expect(DEFAULTS.train.defaultEpochs).toBe(100);
    expect(DEFAULTS.train.defaultBatchSize).toBe(32);
  });

  it('可读写', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'train', { defaultEpochs: 30, defaultBatchSize: 64 });
    expect(await getTrainConfig(pool)).toEqual({
      defaultEpochs: 30,
      defaultBatchSize: 64,
    });
  });

  it('非法值回退默认（轮数 1–500、批大小 1–512）', async () => {
    const pool = getTestPool();
    await writeSetting(pool, 'train', { defaultEpochs: 0, defaultBatchSize: 32 });
    expect(await getTrainConfig(pool)).toEqual(DEFAULTS.train);

    await writeSetting(pool, 'train', { defaultEpochs: 100, defaultBatchSize: 9999 });
    expect(await getTrainConfig(pool)).toEqual(DEFAULTS.train);

    await writeSetting(pool, 'train', { defaultEpochs: 100, defaultBatchSize: 12.5 });
    expect(await getTrainConfig(pool)).toEqual(DEFAULTS.train);
  });
});
