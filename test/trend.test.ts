import { describe, it, expect } from 'vitest';
import {
  MAX_DRAW_BUCKETS,
  baselineFrom,
  buildSummary,
  computeBuckets,
  describeBucket,
  formatMoney,
  formatPct,
  fromKeyFor,
  normalizeDate,
  parseTrendQuery,
  pctTone,
  presetRange,
  snapFrom,
  snapToExclusive,
  type RawTrendBucket,
} from '../app/lib/trend';

const TODAY = new Date(2026, 11, 9); // 2026-12-09

function bucket(overrides: Partial<RawTrendBucket> & { key: string }): RawTrendBucket {
  return {
    drawCount: 1,
    salesTotalCents: 0,
    salesCount: 1,
    avgPoolCents: 0,
    maxPoolCents: 0,
    poolCount: 1,
    ...overrides,
  };
}

describe('normalizeDate', () => {
  it('接受真实存在的日期', () => {
    expect(normalizeDate('2024-02-29')).toBe('2024-02-29');
    expect(normalizeDate('2024-12-31')).toBe('2024-12-31');
  });

  it('拒绝滚动溢出的日期与非法格式', () => {
    expect(normalizeDate('2023-02-29')).toBeNull();
    expect(normalizeDate('2024-02-31')).toBeNull();
    expect(normalizeDate('2024-13-01')).toBeNull();
    expect(normalizeDate('2024-1-1')).toBeNull();
    expect(normalizeDate('')).toBeNull();
    expect(normalizeDate(null)).toBeNull();
  });
});

describe('parseTrendQuery', () => {
  it('无参数 → 年度 / 全部', () => {
    expect(parseTrendQuery({}, TODAY)).toEqual({
      granularity: 'year', preset: 'all', from: null, to: null,
    });
  });

  it('粒度只接受 year / month / draw，其余回退年度', () => {
    expect(parseTrendQuery({ g: 'month' }, TODAY).granularity).toBe('month');
    expect(parseTrendQuery({ g: 'draw' }, TODAY).granularity).toBe('draw');
    expect(parseTrendQuery({ g: 'week' }, TODAY).granularity).toBe('year');
  });

  it('数组参数取第一个值', () => {
    expect(parseTrendQuery({ g: ['month', 'year'] }, TODAY).granularity).toBe('month');
  });

  it('自定义起止日期优先于预设，起止颠倒时自动交换', () => {
    const query = parseTrendQuery({
      g: 'month', from: '2024-03-01', to: '2023-01-31', range: '1y',
    }, TODAY);
    expect(query).toEqual({
      granularity: 'month', preset: 'all', from: '2023-01-31', to: '2024-03-01',
    });
  });

  it('非法日期被忽略，回落到预设区间', () => {
    const query = parseTrendQuery({ g: 'year', from: '2024-02-31', range: '3y' }, TODAY);
    expect(query.from).toBe('2024-01-01');
    expect(query.to).toBe('2026-12-09');
  });

  it('未知预设回退全部', () => {
    expect(parseTrendQuery({ range: '10y' }, TODAY).preset).toBe('all');
  });
});

describe('presetRange', () => {
  it('年度：近 1/3/5 年从对应年份 1 月 1 日起', () => {
    expect(presetRange('year', '1y', TODAY)).toEqual({ from: '2026-01-01', to: '2026-12-09' });
    expect(presetRange('year', '3y', TODAY)).toEqual({ from: '2024-01-01', to: '2026-12-09' });
    expect(presetRange('year', '5y', TODAY)).toEqual({ from: '2022-01-01', to: '2026-12-09' });
  });

  it('月度：近 1 年覆盖含本月在内的 12 个自然月', () => {
    expect(presetRange('month', '1y', TODAY)).toEqual({ from: '2026-01-01', to: '2026-12-09' });
  });

  it('按期：按天数回退', () => {
    expect(presetRange('draw', '1y', TODAY).from).toBe('2025-12-10');
  });
});

describe('snapFrom / snapToExclusive', () => {
  it('年度对齐到整年', () => {
    expect(snapFrom('year', '2024-06-15')).toBe('2024-01-01');
    expect(snapToExclusive('year', '2024-06-15')).toBe('2025-01-01');
  });

  it('月度对齐到整月，年末跨到下一年', () => {
    expect(snapFrom('month', '2024-06-15')).toBe('2024-06-01');
    expect(snapToExclusive('month', '2024-02-15')).toBe('2024-03-01');
    expect(snapToExclusive('month', '2024-12-31')).toBe('2025-01-01');
  });

  it('按期只把结束日加一天（含闰日）', () => {
    expect(snapFrom('draw', '2024-02-15')).toBe('2024-02-15');
    expect(snapToExclusive('draw', '2024-02-28')).toBe('2024-02-29');
    expect(snapToExclusive('draw', '2024-02-29')).toBe('2024-03-01');
  });

  it('null 保持 null', () => {
    expect(snapFrom('year', null)).toBeNull();
    expect(snapToExclusive('month', null)).toBeNull();
  });
});

describe('baselineFrom / fromKeyFor', () => {
  it('年度基线取上一年，月度取去年同月', () => {
    expect(baselineFrom('year', '2024-01-01')).toBe('2023-01-01');
    expect(baselineFrom('month', '2024-03-01')).toBe('2023-03-01');
    expect(baselineFrom('draw', '2024-03-01')).toBe('2024-03-01');
    expect(baselineFrom('year', null)).toBeNull();
  });

  it('可见性过滤键：年度取年、月度取年月、按期不裁', () => {
    expect(fromKeyFor('year', '2024-01-01')).toBe('2024');
    expect(fromKeyFor('month', '2024-03-01')).toBe('2024-03');
    expect(fromKeyFor('draw', '2024-03-01')).toBeNull();
    expect(fromKeyFor('year', null)).toBeNull();
  });
});

describe('describeBucket', () => {
  it('年度', () => {
    expect(describeBucket('year', '2024')).toEqual({ label: '2024 年', shortLabel: '2024', issue: null });
  });

  it('月度去掉前导零，轴刻度用两位数年份', () => {
    expect(describeBucket('month', '2024-03')).toEqual({
      label: '2024 年 3 月', shortLabel: '24-03', issue: null,
    });
  });

  it('按期拆出开奖日与期号', () => {
    expect(describeBucket('draw', '2024-03-15#2024023')).toEqual({
      label: '2024-03-15 · 第 2024023 期', shortLabel: '03-15', issue: '2024023',
    });
  });

  it('异常 key 不抛错', () => {
    expect(describeBucket('month', '2024').label).toBe('2024');
    expect(describeBucket('draw', '2024-03-15').issue).toBeNull();
  });
});

describe('computeBuckets', () => {
  it('年度：裁掉基线周期，环比与上一年比较', () => {
    const raw = [
      bucket({ key: '2022', salesTotalCents: 100 }),
      bucket({ key: '2023', salesTotalCents: 120 }),
      bucket({ key: '2024', salesTotalCents: 90 }),
    ];
    const result = computeBuckets(raw, 'year', '2023');
    expect(result.map((b) => b.key)).toEqual(['2023', '2024']);
    expect(result[0]!.momPct).toBeCloseTo(20, 5);
    expect(result[1]!.momPct).toBeCloseTo(-25, 5);
    expect(result[0]!.yoyPct).toBeNull();
  });

  it('月度：环比看上月，同比看去年同月', () => {
    const raw = [
      bucket({ key: '2023-03', salesTotalCents: 200 }),
      bucket({ key: '2024-02', salesTotalCents: 150 }),
      bucket({ key: '2024-03', salesTotalCents: 240 }),
    ];
    const result = computeBuckets(raw, 'month', '2024-02');
    expect(result.map((b) => b.key)).toEqual(['2024-02', '2024-03']);
    expect(result[0]!.momPct).toBeNull(); // 没有 2024-01 基线
    expect(result[0]!.yoyPct).toBeNull(); // 没有 2023-02 基线
    expect(result[1]!.momPct).toBeCloseTo(60, 5);
    expect(result[1]!.yoyPct).toBeCloseTo(20, 5);
  });

  it('按期：环比看可见列表的上一期，同比恒为 null', () => {
    const raw = [
      bucket({ key: '2024-03-01#1', salesTotalCents: 100 }),
      bucket({ key: '2024-03-05#2', salesTotalCents: 130 }),
      bucket({ key: '2024-03-08#3', salesTotalCents: 117 }),
    ];
    const result = computeBuckets(raw, 'draw', null);
    expect(result[0]!.momPct).toBeNull();
    expect(result[1]!.momPct).toBeCloseTo(30, 5);
    expect(result[2]!.momPct).toBeCloseTo(-10, 5);
    expect(result.every((b) => b.yoyPct === null)).toBe(true);
    expect(result[1]!.issue).toBe('2');
  });

  it('缺失销售额：不参与均值，环比基数为 0 时返回 null', () => {
    const raw = [
      bucket({ key: '2023', salesTotalCents: 0, salesCount: 1 }),
      bucket({ key: '2024', salesTotalCents: 900, salesCount: 3, drawCount: 4 }),
    ];
    const result = computeBuckets(raw, 'year', null);
    expect(result[1]!.momPct).toBeNull();
    expect(result[1]!.avgSalesCents).toBe(300);
    expect(result[1]!.salesCount).toBe(3);
    expect(result[1]!.drawCount).toBe(4);
  });
});

describe('buildSummary', () => {
  it('覆盖率、均值与聚合值', () => {
    const summary = buildSummary(
      { drawCount: 10, salesCount: 8, totalSalesCents: 80_000, avgPoolCents: 50_000, maxPoolCents: 900_000 },
      2,
    );
    expect(summary.bucketCount).toBe(2);
    expect(summary.salesCoveragePct).toBe(80);
    expect(summary.avgSalesCents).toBe(10_000);
    expect(summary.avgPoolCents).toBe(50_000);
    expect(summary.maxPoolCents).toBe(900_000);
  });

  it('无数据时覆盖率 0、均值为 null', () => {
    const summary = buildSummary(
      { drawCount: 0, salesCount: 0, totalSalesCents: null, avgPoolCents: null, maxPoolCents: null },
      0,
    );
    expect(summary.salesCoveragePct).toBe(0);
    expect(summary.avgSalesCents).toBeNull();
  });
});

describe('格式化', () => {
  it('金额自适应万亿/亿/万/元', () => {
    expect(formatMoney(0)).toBe('0 元');
    expect(formatMoney(50_000)).toBe('500 元');
    expect(formatMoney(1_000_000)).toBe('1.00 万元');
    expect(formatMoney(10_000_000_000)).toBe('1.00 亿元');
    // 全部彩种累计销售额在万亿量级：只到「亿」会写出 23938.01 亿元
    expect(formatMoney(239_380_072_524_600)).toBe('2.39 万亿元');
    expect(formatMoney(null)).toBe('—');
  });

  it('百分比带符号，涨跌配色只区分正负', () => {
    expect(formatPct(null)).toBe('—');
    expect(formatPct(12.34)).toBe('+12.3%');
    expect(formatPct(-3.21)).toBe('-3.2%');
    expect(pctTone(1)).toBe('is-up');
    expect(pctTone(-1)).toBe('is-down');
    expect(pctTone(0)).toBe('');
    expect(pctTone(null)).toBe('');
  });

  it('按期数据点上限是 400', () => {
    expect(MAX_DRAW_BUCKETS).toBe(400);
  });
});
