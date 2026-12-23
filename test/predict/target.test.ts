// 预测目标期号推算 —— 期号格式每个彩种不同，跨年还要重置，边界必须钉死。
import { describe, it, expect } from 'vitest';
import {
  parseIssue,
  formatIssue,
  nextDrawDate,
  computeTargetIssue,
  computeTargetIssueAfter,
  comparePrediction,
  formatDate,
} from '../../src/lib/predict/target';

describe('期号解析', () => {
  it('4 位年份前缀（双色球/七乐彩/3D/快乐8）', () => {
    expect(parseIssue('2026142')).toEqual({ prefix: '2026', seq: 142 });
    expect(parseIssue('2026001')).toEqual({ prefix: '2026', seq: 1 });
  });

  it('2 位年份前缀（大乐透/排列3/七星彩）', () => {
    expect(parseIssue('26141')).toEqual({ prefix: '26', seq: 141 });
    expect(parseIssue('25001')).toEqual({ prefix: '25', seq: 1 });
  });

  it('长度不是 5 位（2+3）或 7 位（4+3）→ null', () => {
    expect(parseIssue('')).toBeNull();
    expect(parseIssue('123')).toBeNull();
    expect(parseIssue('202680')).toBeNull();   // 6 位：年份与序号分不开
    expect(parseIssue('2026abc')).toBeNull();
    expect(parseIssue('20xx142')).toBeNull();
  });

  it('拼回期号时序号补零到 3 位', () => {
    expect(formatIssue('2026', 1)).toBe('2026001');
    expect(formatIssue('26', 141)).toBe('26141');
    expect(formatIssue('2026', 142)).toBe('2026142');
  });
});

describe('下一次开奖时刻', () => {
  // 2026-12-10 是周四。
  const thursday = new Date(2026, 11, 10, 10, 0, 0);

  it('今天开且还没到开奖时刻 → 就是今天', () => {
    // 双色球：周二(2)、周四(4)、周日(0)，21:15 开奖
    const at = nextDrawDate({ drawTime: '21:15', drawDays: [2, 4, 0] }, thursday);
    expect(at).not.toBeNull();
    expect(formatDate(at!)).toBe('2026-12-10');
    expect(at!.getHours()).toBe(21);
    expect(at!.getMinutes()).toBe(15);
  });

  it('今天开但已过开奖时刻 → 顺延到下一个开奖日', () => {
    const after = new Date(2026, 11, 10, 22, 0, 0);
    const at = nextDrawDate({ drawTime: '21:15', drawDays: [2, 4, 0] }, after);
    expect(formatDate(at!)).toBe('2026-12-13'); // 周日
  });

  it('今天不开奖 → 顺延到下一个开奖日', () => {
    const friday = new Date(2026, 11, 11, 10, 0, 0); // 周五
    const at = nextDrawDate({ drawTime: '21:15', drawDays: [2, 4, 0] }, friday);
    expect(formatDate(at!)).toBe('2026-12-13'); // 周日
  });

  it('每天开奖的彩种：过了今天的开奖时刻就是明天', () => {
    const after = new Date(2026, 11, 10, 22, 0, 0);
    const at = nextDrawDate({ drawTime: '21:15', drawDays: null }, after);
    expect(formatDate(at!)).toBe('2026-12-11');
  });

  it('跨月的开奖日也能算对', () => {
    // 2026-12-31 是周四（双色球开），过了开奖时刻 → 下一个是 2027-01-03（周日）
    const dec31Night = new Date(2026, 11, 31, 22, 0, 0);
    const at = nextDrawDate({ drawTime: '21:15', drawDays: [2, 4, 0] }, dec31Night);
    expect(formatDate(at!)).toBe('2027-01-03');
  });
});

describe('目标期号推算', () => {
  it('同一年 → 期号 +1', () => {
    const target = new Date(2026, 11, 13, 21, 15, 0);
    expect(computeTargetIssue('2026142', target)).toBe('2026143');
    expect(computeTargetIssue('26141', target)).toBe('26142');
  });

  it('跨年 → 年份进一位、序号回 001', () => {
    const target = new Date(2027, 0, 3, 21, 15, 0);
    expect(computeTargetIssue('2026142', target)).toBe('2027001');
    expect(computeTargetIssue('26141', target)).toBe('27001');
  });

  it('2 位年份前缀 → 取目标年份的后 2 位', () => {
    const target = new Date(2027, 0, 3, 21, 15, 0);
    // 目标在 2027 年 → 前缀是 "27"（不是旧前缀 25/26 加一）
    expect(computeTargetIssue('25141', target)).toBe('27001');
  });

  it('拿不到最新期号 → null（不瞎猜）', () => {
    const target = new Date(2026, 11, 13, 21, 15, 0);
    expect(computeTargetIssue(null, target)).toBeNull();
    expect(computeTargetIssue('乱码', target)).toBeNull();
  });

  it('序号是 999 → 进位成 1000（4 位）', () => {
    const target = new Date(2026, 11, 13, 21, 15, 0);
    expect(computeTargetIssue('2026999', target)).toBe('20261000');
  });
});

describe('目标期号按开奖日间隔推算（缺期不偏）', () => {
  // 双色球：周二(2)、周四(4)、周日(0)，21:15 开奖
  const ssq = { drawTime: '21:15', drawDays: [2, 4, 0] };

  it('最新一期入库后当天这期已开但未采到 → 按开奖日间隔补上', () => {
    // 最新入库 2026141（12-08 周二），目标 12-15 周二。
    // 中间 12-10（四）、12-13（日）、12-15（二）共 3 个开奖日 → 2026144
    const target = new Date(2026, 11, 15, 21, 15, 0);
    expect(computeTargetIssueAfter('2026141', '2026-12-08', target, ssq)).toBe('2026144');
  });

  it('中间缺了几期也能数对', () => {
    // 最新入库 2026143（12-13 周日），目标 12-15 周二 → +1
    const target = new Date(2026, 11, 15, 21, 15, 0);
    expect(computeTargetIssueAfter('2026143', '2026-12-13', target, ssq)).toBe('2026144');
    // 最新 2026142（12-10 周四），目标 12-15 周二 → 12-13、12-15 两期 → 2026144
    expect(computeTargetIssueAfter('2026142', '2026-12-10', target, ssq)).toBe('2026144');
  });

  it('2 位年份前缀同样按开奖日间隔推算', () => {
    const target = new Date(2026, 11, 15, 21, 15, 0);
    expect(computeTargetIssueAfter('26141', '2026-12-08', target, ssq)).toBe('26144');
  });

  it('跨年：从目标年 1 月 1 日数到目标日，序号从 001 起', () => {
    const target = new Date(2027, 0, 3, 21, 15, 0); // 2027-01-03 周日
    // 最新 2026-12-31（周四）→ 跨年只有 2027-01-03 一个开奖日 → 2027001
    expect(computeTargetIssueAfter('2026142', '2026-12-31', target, ssq)).toBe('2027001');
    // 最新 2026-12-27（周日）→ 跨年后的序号只数目标年内的开奖日：
    // 2026-12-29、12-31 属于 2026 年（旧年份期号），2027 年只有 01-03 → 2027001
    expect(computeTargetIssueAfter('2026141', '2026-12-27', target, ssq)).toBe('2027001');
    // 2 位年份前缀
    expect(computeTargetIssueAfter('26141', '2026-12-31', target, ssq)).toBe('27001');
  });

  it('最新期号 / 日期缺失或格式不对时不瞎猜', () => {
    const target = new Date(2026, 11, 15, 21, 15, 0);
    expect(computeTargetIssueAfter(null, '2026-12-08', target, ssq)).toBeNull();
    expect(computeTargetIssueAfter('乱码', '2026-12-08', target, ssq)).toBeNull();
    // draw_date 脏值退回旧算法（+1）
    expect(computeTargetIssueAfter('2026141', 'bad-date', target, ssq)).toBe('2026142');
  });
});

describe('预测与实际开奖对比', () => {
  const actual = {
    issue: '2026142',
    drawDate: '2026-12-10',
    numbersMain: [3, 7, 12, 19, 26, 31],
    numbersSpecial: [9],
  };

  it('主号命中数 + 特别号是否命中', () => {
    const r = comparePrediction([3, 7, 12, 20, 25, 31], [9], actual);
    expect(r.mainHits).toBe(4);
    expect(r.mainTotal).toBe(6);
    expect(r.specialHit).toBe(true);
    expect(r.missedMain).toEqual([19, 26]);
  });

  it('特别号没中', () => {
    const r = comparePrediction([3, 7, 12, 20, 25, 31], [5], actual);
    expect(r.specialHit).toBe(false);
  });

  it('没有特别号预测 → specialHit 为 null', () => {
    const r = comparePrediction([3, 7, 12, 20, 25, 31], [], actual);
    expect(r.specialHit).toBeNull();
  });

  it('全中时 missedMain 为空', () => {
    const r = comparePrediction([3, 7, 12, 19, 26, 31], [9], actual);
    expect(r.mainHits).toBe(6);
    expect(r.missedMain).toEqual([]);
  });
});
