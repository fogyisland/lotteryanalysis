import { describe, it, expect } from 'vitest';
import { SOURCES } from '../src/lib/sources/registry.js';

/**
 * SOURCES 顺序敏感：zhcw 必须在 cwl 之前出现。
 *
 * 中彩网补全 2003+ 早期历史，cwl 用 2013+ 的中奖地区覆盖重叠区间。
 * 若 cwl 排在 zhcw 之前，upsertDraws 的子表「先删后插」会把
 * zhcw 早期写回的 winner_regions / prize_tiers 全部清掉，
 * 并且 zhcw 早于 2013 的期数会被 cwl 的空覆盖。
 *
 * 本测试把这条隐式约定固化为回归保护。
 */
describe('SOURCES ordering', () => {
  it('zhcw-before-cwl for stacked codes (ssq/3d/qlc)', () => {
    const stackedCodes = ['ssq', '3d', 'qlc'] as const;
    for (const code of stackedCodes) {
      const zhcwIdx = SOURCES.findIndex((s) => s.code === code && s.source === 'zhcw');
      const cwlIdx = SOURCES.findIndex((s) => s.code === code && s.source === 'cwl');
      expect(zhcwIdx, `zhcw ${code} 必须存在于 SOURCES`).toBeGreaterThanOrEqual(0);
      expect(cwlIdx, `cwl ${code} 必须存在于 SOURCES`).toBeGreaterThanOrEqual(0);
      expect(zhcwIdx, `zhcw ${code} 必须在 cwl ${code} 之前`).toBeLessThan(cwlIdx);
    }
  });
});
