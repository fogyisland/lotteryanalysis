// test/analysis.test.ts
import './_lib/mock-client.js';
// app/lib/analysis.ts imports 'server-only' to flag accidental client use;
// vitest has no Next module alias so it would fail to resolve otherwise.
vi.mock('server-only', () => ({}));
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getTestPool } from './setup.js';
import { truncateAllTables } from './_lib/truncate.js';
import { upsertGame, upsertDraws } from '../src/lib/db/upsert.js';
import { getAnalysisData, computeAll, type AnalysisDraw } from '../app/lib/analysis.js';
import type { NormalizedDraw } from '../src/lib/sources/types.js';

function draw(issue: string, date: string, mains: string[]): NormalizedDraw {
  return {
    gameCode: 'ssq',
    issue,
    drawDate: date,
    numbersMain: mains,
    numbersSpecial: ['05'],
    salesAmount: 0,
    poolAmount: 0,
    prizeTiers: [],
    winnerRegions: [],
    sourceRef: null,
  };
}

/** DESC order — most recent first — to match what the SQL loader produces. */
function snapshot(rows: Array<[string, string, number[]]>): AnalysisDraw[] {
  return rows.map(([issue, date, main]) => ({
    issue,
    draw_date: date,
    main,
    special: [],
  }));
}

describe('computeFrequency', () => {
  it('counts per number across all windows + identifies repeats', () => {
    // 5 draws, ssq 主号范围 1–10。Number 1 appears in draws 0,1,3,4 (1×4=4) and
    // also in draws[3] which is a degenerate draw of all 1s (passes the
    // mainMax filter) — 4 + 6 = 10, except: draws[3] is `[1,1,1,1,1,1]`.
    // Each `for (const m of d.main)` iteration hits `1`, increments total[1]
    // by 6 within that single draw → total[1] = 4 + 6 = 10.
    // Wait — actually we count occurrences not draws. So 1 appears 4× in
    // draws[0,1,4] (once each) + 6× in draws[3] = 10. Adjust expectation.
    const rows = snapshot([
      ['2024005', '2024-01-05', [1, 2, 3, 4, 5, 6]],
      ['2024004', '2024-01-04', [7, 8, 9, 10, 1, 2]],
      ['2024003', '2024-01-03', [3, 4, 5, 6, 7, 8]],
      ['2024002', '2024-01-02', [1, 1, 1, 1, 1, 1]], // degenerate, 1 appears 6×
      ['2024001', '2024-01-01', [1, 2, 3, 4, 5, 6]],
    ]);
    const r = computeAll('ssq', 1, 10, rows);
    // Number 1: 1 in draws[0] + 1 in draws[1] + 0 in draws[2] + 6 in draws[3] + 1 in draws[4] = 9.
    expect(r.frequency.numbers[0]).toMatchObject({
      number: 1,
      windows: { w10: 9, w30: 9, w50: 9, w100: 9, total: 9 },
    });
    // Number 4: appears in draws[0] (once), draws[2] (once), draws[4] (once) = 3.
    expect(r.frequency.numbers[3]).toMatchObject({
      number: 4,
      windows: { w10: 3, w30: 3, w50: 3, w100: 3, total: 3 },
    });
    // Last draw = [1,2,3,4,5,6], prev = [7,8,9,10,1,2]. Repeats = {1,2}.
    expect(r.frequency.lastDraw.issue).toBe('2024005');
    expect(r.frequency.prevDraw.issue).toBe('2024004');
    expect(r.frequency.repeats).toEqual([1, 2]);
  });

  it('returns empty repeats when fewer than 2 draws exist', () => {
    const rows = snapshot([
      ['2024001', '2024-01-01', [1, 2, 3, 4, 5, 6]],
    ]);
    const r = computeAll('ssq', 1, 33, rows);
    expect(r.frequency.repeats).toEqual([]);
    expect(r.frequency.prevDraw.issue).toBe('');
  });
});

describe('computeOmission', () => {
  it('currentOmission = 0 when most recent draw contains the number', () => {
    const rows = snapshot([
      ['2024003', '2024-01-03', [1, 2, 3, 4, 5, 6]],
      ['2024002', '2024-01-02', [7, 8, 9, 10, 11, 12]],
      ['2024001', '2024-01-01', [13, 14, 15, 16, 17, 18]],
    ]);
    const r = computeAll('ssq', 1, 19, rows);
    // Number 1: most recent is at index 0 → currentOmission = 0.
    expect(r.omission.numbers[0]).toMatchObject({ number: 1, currentOmission: 0 });
    // Number 7: most recent at index 1 → currentOmission = 1.
    expect(r.omission.numbers[6]).toMatchObject({ number: 7, currentOmission: 1 });
    // Number 19: never appeared → currentOmission = totalDraws.
    expect(r.omission.numbers[18]).toMatchObject({ number: 19, currentOmission: 3 });
  });

  it('expectationIndex = currentOmission / avgOmission', () => {
    const rows = snapshot([
      ['2024010', '2024-01-10', [1, 2, 3, 4, 5, 6]],
      ['2024009', '2024-01-09', [7, 8, 9, 10, 11, 12]],
      ['2024008', '2024-01-08', [13, 14, 15, 16, 17, 18]],
      ['2024007', '2024-01-07', [7, 8, 9, 10, 11, 12]],
      ['2024006', '2024-01-06', [13, 14, 15, 16, 17, 18]],
      ['2024005', '2024-01-05', [7, 8, 9, 10, 11, 12]],
      ['2024004', '2024-01-04', [13, 14, 15, 16, 17, 18]],
      ['2024003', '2024-01-03', [7, 8, 9, 10, 11, 12]],
      ['2024002', '2024-01-02', [13, 14, 15, 16, 17, 18]],
      ['2024001', '2024-01-01', [7, 8, 9, 10, 11, 12]],
    ]);
    const r = computeAll('ssq', 1, 18, rows);
    // Number 1 appears only in draws[0] → currentOmission=0, count=1,
    // avgOmission=10/1=10, expectation=0/10=0.
    expect(r.omission.numbers[0]).toMatchObject({
      number: 1,
      currentOmission: 0,
      avgOmission: 10,
      expectationIndex: 0,
    });
  });
});

describe('computeStructure', () => {
  it('splits odd/even, big/small, prime/composite, mod 3 correctly', () => {
    const rows = snapshot([
      // [1,3,5,7,11,13] → 6 odd, 0 even; all ≤13, midpoint=17 → all small; 1 is composite,
      // 3/5/7/11/13 are prime; mod 3: 1%3=1, 3%3=0, 5%3=2, 7%3=1, 11%3=2, 13%3=1.
      ['2024001', '2024-01-01', [1, 3, 5, 7, 11, 13]],
    ]);
    const r = computeAll('ssq', 1, 33, rows);
    expect(r.structure.midpoint).toBe(17);
    const p = r.structure.points[0]!;
    expect(p.oddCount).toBe(6);
    expect(p.evenCount).toBe(0);
    expect(p.bigCount).toBe(0);
    expect(p.smallCount).toBe(6);
    expect(p.primeCount).toBe(5);
    expect(p.compositeCount).toBe(1);
    // mod 3: mod0=1 (3), mod1=3 (1,7,13), mod2=2 (5,11)
    expect(p.mod0).toBe(1);
    expect(p.mod1).toBe(3);
    expect(p.mod2).toBe(2);
  });

  it('treats 1 as composite (not prime, not 1)', () => {
    const rows = snapshot([
      ['2024001', '2024-01-01', [1, 4, 6, 8, 9, 10]],
    ]);
    const r = computeAll('ssq', 1, 33, rows);
    const p = r.structure.points[0]!;
    // 1, 9 are odd (2 odd). All others even.
    // All six numbers are non-prime (1 is unit, 4/6/8/9/10 composite).
    // mod 3: 1%3=1, 4%3=1, 6%3=0, 8%3=2, 9%3=0, 10%3=1 → mod0=2, mod1=3, mod2=1.
    expect(p.oddCount).toBe(2);
    expect(p.evenCount).toBe(4);
    expect(p.primeCount).toBe(0);
    expect(p.compositeCount).toBe(6);
    expect(p.mod1).toBe(3);
  });
});

describe('computeZones', () => {
  it('partitions mainMax=33 into thirds of [1,11],[12,22],[23,33]', () => {
    const r = computeAll('ssq', 1, 33, []);
    expect(r.zones.zoneRanges).toEqual({
      z1: [1, 11],
      z2: [12, 22],
      z3: [23, 33],
    });
  });

  it('sums and spans per draw', () => {
    const rows = snapshot([
      ['2024001', '2024-01-01', [3, 7, 12, 18, 25, 30]],
    ]);
    const r = computeAll('ssq', 1, 33, rows);
    const p = r.zones.points[0]!;
    expect(p.zone1).toBe(2); // 3, 7
    expect(p.zone2).toBe(2); // 12, 18
    expect(p.zone3).toBe(2); // 25, 30
    expect(p.sum).toBe(95);
    expect(p.span).toBe(27); // 30-3
  });

  it('handles 3D 范围 0–9: thirds [0,3],[4,7],[8,9]', () => {
    // 3D 主区是 0–9（10 个号码）：ceil(10/3) = 4 → z1 到 3，z2 到 7，z3 覆盖 8–9。
    // 注意 0 是合法号码，不能从 1 起算。
    const r = computeAll('3d', 0, 9, []);
    expect(r.zones.zoneRanges).toEqual({
      z1: [0, 3],
      z2: [4, 7],
      z3: [8, 9],
    });
  });
});

describe('computeTrends', () => {
  it('emits cold→hot transitions for numbers that ended a long omission', () => {
    // Construct: number 1 absent for 5 draws then appears; should be in recentColds.
    const rows = snapshot([
      ['2024010', '2024-01-10', [2, 3, 4, 5, 6, 7]], // no 1 (most recent)
      ['2024009', '2024-01-09', [2, 3, 4, 5, 6, 7]],
      ['2024008', '2024-01-08', [2, 3, 4, 5, 6, 7]],
      ['2024007', '2024-01-07', [2, 3, 4, 5, 6, 7]],
      ['2024006', '2024-01-06', [2, 3, 4, 5, 6, 7]],
      ['2024005', '2024-01-05', [1, 8, 9, 10, 11, 12]], // 1 returns (comeback at j=5)
      ['2024004', '2024-01-04', [1, 2, 3, 4, 5, 6]],   // 1 again 1 draw later
      ['2024003', '2024-01-03', [2, 3, 4, 5, 6, 7]],
      ['2024002', '2024-01-02', [2, 3, 4, 5, 6, 7]],
      ['2024001', '2024-01-01', [2, 3, 4, 5, 6, 7]],
    ]);
    const r = computeAll('ssq', 1, 12, rows);
    const c1 = r.trends.recentColds.find((x) => x.number === 1);
    expect(c1).toBeDefined();
    expect(c1!.missedFor).toBe(5);
    // After the comeback at j=5, the walk looks at j=6..min(10,9)=6. draws[6] has 1.
    // appearedNext entry: totalDraws-1-j = 10-1-6 = 3.
    expect(c1!.appearedNext).toContain(3);
  });

  it('stdDevHistory returns one entry per draw', () => {
    const rows = snapshot([
      ['2024003', '2024-01-03', [1, 2, 3, 4, 5, 6]],
      ['2024002', '2024-01-02', [1, 2, 3, 4, 5, 6]],
      ['2024001', '2024-01-01', [1, 2, 3, 4, 5, 6]],
    ]);
    const r = computeAll('ssq', 1, 6, rows);
    expect(r.trends.stdDevHistory).toHaveLength(3);
    // Identical draws → frequency is uniform → stdDev = 0.
    expect(r.trends.stdDevHistory[0]!.stdDev).toBe(0);
  });
});

describe('computeTails', () => {
  it('aggregates by last digit with current omission', () => {
    const rows = snapshot([
      ['2024003', '2024-01-03', [1, 2, 3, 11, 21, 31]], // tails: 1,2,3,1,1,1
      ['2024002', '2024-01-02', [4, 5, 6, 14, 24, 34]], // tails: 4,5,6,4,4,4
      ['2024001', '2024-01-01', [7, 8, 9, 17, 27, 37]], // tails: 7,8,9,7,7,7
    ]);
    const r = computeAll('ssq', 1, 33, rows);
    // Each draw has each tail appearing at least once, so currentOmission for
    // every tail 0-9 should be 0 for the first 9 tails we can see.
    // Tail 0: never appears in any draw → currentOmission = 3.
    expect(r.tails.tails[0]).toMatchObject({ tail: 0, currentOmission: 3 });
    // Tail 1: appeared in draws[0] only → currentOmission = 0.
    expect(r.tails.tails[1]).toMatchObject({ tail: 1, currentOmission: 0 });
  });

  it('count30 and count100 track window slices', () => {
    const rows = snapshot([
      ['2024002', '2024-01-02', [1, 2, 3]],
      ['2024001', '2024-01-01', [1, 2, 3]],
    ]);
    const r = computeAll('3d', 0, 9, rows);
    // Tail 1 appears in both draws → count30=2, totalCount=2.
    expect(r.tails.tails[1]).toMatchObject({
      tail: 1,
      count30: 2,
      count100: 2,
      totalCount: 2,
    });
  });
});

describe('computeAll（数字型彩种的 0 号）', () => {
  it('主区 0–9 的彩种把 0 计入频次与遗漏，不产生不存在的 10 号', () => {
    const rows = snapshot([
      ['2024002', '2024-01-02', [0, 1, 2]],
      ['2024001', '2024-01-01', [9, 8, 0]],
    ]);
    const r = computeAll('3d', 0, 9, rows);
    expect(r.frequency.numbers).toHaveLength(10);
    expect(r.frequency.numbers[0]).toMatchObject({ number: 0, windows: { total: 2 } });
    expect(r.omission.numbers).toHaveLength(10);
    expect(r.omission.numbers[0]).toMatchObject({ number: 0, currentOmission: 0 });
    expect(r.frequency.numbers.some((row) => row.number === 10)).toBe(false);
    expect(r.omission.numbers.some((row) => row.number === 10)).toBe(false);
  });

  it('大小分界点落在区间正中（3D 0–9 → 4）', () => {
    const r = computeAll('3d', 0, 9, []);
    expect(r.structure.midpoint).toBe(4);
  });
});

describe('computeFrequency（特别号码）', () => {
  function specialSnapshot(rows: Array<[string, string, number[], number[]]>): AnalysisDraw[] {
    return rows.map(([issue, date, main, special]) => ({
      issue,
      draw_date: date,
      main,
      special,
    }));
  }

  it('单独统计蓝球，并记录最近两期的蓝球与重号', () => {
    const rows = specialSnapshot([
      ['2024003', '2024-01-05', [1, 2, 3, 4, 5, 6], [5]],
      ['2024002', '2024-01-03', [7, 8, 9, 10, 11, 12], [5]],
      ['2024001', '2024-01-01', [13, 14, 15, 16, 17, 18], [16]],
    ]);
    const r = computeAll('ssq', 1, 33, rows, { min: 1, max: 16 });

    expect(r.frequency.specialNumbers).toHaveLength(16);
    expect(r.frequency.specialLabel).toBe('蓝球');
    expect(r.frequency.specialRange).toEqual({ min: 1, max: 16 });
    // 蓝球 5 出现 2 次（近 10 期窗口同样 2 次），16 出现 1 次，其余 0。
    expect(r.frequency.specialNumbers![4]).toEqual({
      number: 5,
      windows: { w10: 2, w30: 2, w50: 2, w100: 2, total: 2 },
    });
    expect(r.frequency.specialNumbers![15]!.windows.total).toBe(1);
    expect(r.frequency.specialNumbers![0]!.windows.total).toBe(0);

    // 蓝球不进主号池：主号 5 只出现 1 次（draws[0] 的 5）
    expect(r.frequency.numbers[4]!.windows.total).toBe(1);

    const specialNumbers = r.frequency.specialNumbers!.map((row) => row.number);
    expect(specialNumbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);

    expect(r.frequency.lastDraw.special).toEqual([5]);
    expect(r.frequency.prevDraw.special).toEqual([5]);
    expect(r.frequency.specialRepeats).toEqual([5]);
  });

  it('没有特别号的彩种返回 null，不再渲染蓝球区块', () => {
    const rows = specialSnapshot([
      ['2024003', '2024-01-05', [1, 2, 3], []],
    ]);
    const r = computeAll('3d', 0, 9, rows);
    expect(r.frequency.specialNumbers).toBeNull();
    expect(r.frequency.specialRange).toBeNull();
    expect(r.frequency.specialLabel).toBeNull();
    expect(r.frequency.specialRepeats).toEqual([]);
  });

  it('超出特别号范围的号码被忽略，0 可以作为合法号码（七星彩）', () => {
    const rows = specialSnapshot([
      ['2024002', '2024-01-03', [1, 2, 3, 4, 5, 6], [0]],
      ['2024001', '2024-01-01', [1, 2, 3, 4, 5, 6], [15]],
    ]);
    const r = computeAll('qxc', 0, 9, rows, { min: 0, max: 14 });
    expect(r.frequency.specialNumbers).toHaveLength(15);
    expect(r.frequency.specialNumbers![0]!.number).toBe(0);
    expect(r.frequency.specialNumbers![0]!.windows.total).toBe(1);
    // 15 超出 0-14 范围
    const total = r.frequency.specialNumbers!.reduce((s, row) => s + row.windows.total, 0);
    expect(total).toBe(1);
    expect(r.frequency.specialLabel).toBe('特别号');
  });
});

describe('getAnalysisData (DB round trip)', () => {
  beforeEach(async () => {
    await truncateAllTables(getTestPool());
  });

  it('returns 6 dimensions with all fields populated', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    await upsertDraws([
      draw('2024003', '2024-01-03', ['01', '02', '03', '04', '05', '06']),
      draw('2024002', '2024-01-02', ['07', '08', '09', '10', '11', '12']),
      draw('2024001', '2024-01-01', ['13', '14', '15', '16', '17', '18']),
    ]);
    const r = await getAnalysisData('ssq', 1, 33, 1, 16);
    expect(r.gameCode).toBe('ssq');
    expect(r.mainMax).toBe(33);
    expect(r.totalDraws).toBe(3);
    expect(r.frequency.numbers).toHaveLength(33);
    expect(r.frequency.specialNumbers).toHaveLength(16);
    expect(r.frequency.specialNumbers![4]).toMatchObject({ number: 5, windows: { total: 3 } });
    expect(r.frequency.specialLabel).toBe('蓝球');
    expect(r.omission.numbers).toHaveLength(33);
    expect(r.structure.points).toHaveLength(3);
    expect(r.zones.points).toHaveLength(3);
    expect(r.tails.tails).toHaveLength(10);
    // No games for trends so we just check it returns the right shape.
    expect(Array.isArray(r.trends.recentColds)).toBe(true);
    expect(Array.isArray(r.trends.stdDevHistory)).toBe(true);
  });
});