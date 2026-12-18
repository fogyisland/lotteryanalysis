// src/lib/lottery/shards.ts —— 数据分片模型（纯函数）。
import { describe, it, expect } from 'vitest';
import {
  getDataShards,
  getShardOfDraw,
  hasLegacyShard,
  listLegacyBoundaries,
} from '../../src/lib/lottery/shards';

describe('数据分片', () => {
  it('大乐透切成两片：现行（2014 起）与历史遗留', () => {
    const shards = getDataShards('dlt');
    expect(shards).toHaveLength(2);

    const current = shards.find((s) => s.id === 'current');
    expect(current).toMatchObject({ from: '2014-01-01', to: null, participates: true });

    const legacy = shards.find((s) => s.id === 'legacy');
    expect(legacy).toMatchObject({ from: null, to: '2014-01-01', participates: false });
    // 隔离原因必须写清楚 —— 否则读者会以为平台在藏数据
    expect(legacy!.note).toContain('上游');
    expect(legacy!.note).toContain('不参与');
  });

  it('七星彩切成两片：现行（2020-10-11 改版起）与改版前遗留', () => {
    const shards = getDataShards('qxc');
    expect(shards).toHaveLength(2);

    const current = shards.find((s) => s.id === 'current');
    expect(current).toMatchObject({ from: '2020-10-11', to: null, participates: true });

    const legacy = shards.find((s) => s.id === 'legacy');
    expect(legacy).toMatchObject({ from: null, to: '2020-10-11', participates: false });
    // 没有单独写成因说明时也要有兜底理由，不能是空
    expect(legacy!.note).toBeTruthy();
    expect(hasLegacyShard('qxc')).toBe(true);
  });

  it('没有可信起点的彩种只有一片，且全部参与运算', () => {
    for (const code of ['ssq', '3d', 'qlc', 'kl8', 'pl3', 'pl5']) {
      const shards = getDataShards(code);
      expect(shards).toHaveLength(1);
      expect(shards[0]).toMatchObject({ id: 'current', participates: true, from: null, to: null });
      expect(hasLegacyShard(code)).toBe(false);
    }
  });

  it('按开奖日期判断落在哪一片（边界含在现行片）', () => {
    expect(getShardOfDraw('dlt', '2013-12-31')).toBe('legacy');
    expect(getShardOfDraw('dlt', '2014-01-01')).toBe('current');
    expect(getShardOfDraw('dlt', '2026-12-09')).toBe('current');
    // 七星彩：改版当日算现行，改版前算遗留
    expect(getShardOfDraw('qxc', '2020-10-10')).toBe('legacy');
    expect(getShardOfDraw('qxc', '2020-10-11')).toBe('current');
    // 没有分片的彩种永远算现行
    expect(getShardOfDraw('ssq', '2003-02-23')).toBe('current');
  });

  it('全平台遗留分片清单包含所有有边界声明的彩种', () => {
    const boundaries = listLegacyBoundaries();
    expect(boundaries).toEqual([
      { code: 'dlt', legacyBefore: '2014-01-01' },
      { code: 'qxc', legacyBefore: '2020-10-11' },
    ]);
  });

  it('未知彩种不会抛错（返回单片）', () => {
    expect(getDataShards('nope')).toHaveLength(1);
    expect(getShardOfDraw('nope', '2020-01-01')).toBe('current');
  });
});
