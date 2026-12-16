import { describe, it, expect } from 'vitest';
import { pairedDiff, rollingBacktest } from '../../src/lib/predict/backtest';

function syntheticDraws(
  periods: number,
  perDraw: number,
  poolSize: number,
  positional: boolean,
): number[][] {
  const draws: number[][] = [];
  for (let t = 0; t < periods; t++) {
    const draw: number[] = [];
    for (let k = 0; k < perDraw; k++) {
      draw.push(((t * perDraw + k * 7) % poolSize) + 1);
    }
    draws.push(draw);
  }
  return draws;
}

describe('pairedDiff', () => {
  it('完全相同的两组 → 均值差 0，z = 0', () => {
    const stats = pairedDiff([1, 2, 3], [1, 2, 3]);
    expect(stats).not.toBeNull();
    expect(stats!.mean).toBe(0);
    expect(stats!.z).toBe(0);
    expect(stats!.n).toBe(3);
  });

  it('恒定正差 → z 为正无穷；样本不足返回 null', () => {
    const stats = pairedDiff([2, 2, 2], [1, 1, 1]);
    expect(stats!.mean).toBeCloseTo(1, 10);
    expect(stats!.z).toBe(Number.POSITIVE_INFINITY);
    expect(pairedDiff([1], [0])).toBeNull();
  });

  it('含非有限值时返回 null', () => {
    expect(pairedDiff([1, Number.NaN], [0, 1])).toBeNull();
  });
});

describe('rollingBacktest', () => {
  it('袋模型（双色球）：严格 walk-forward，输出有限且关闭奖惩时两者一致', async () => {
    const draws = syntheticDraws(80, 6, 33, false);
    const baseOptions = {
      gameCode: 'ssq' as const,
      draws,
      maxNum: 33,
      positions: 1,
      drawPickCount: 6,
      betPick: 6,
      lookback: 30,
      historyLimit: 200,
    };
    const summary = await rollingBacktest({
      ...baseOptions,
      rewardPenalty: {
        enabled: true, lookback: 20, decay: 20, reward: 0.5, penalty: 0.5,
      },
    });
    expect(summary.periods).toBe(30);
    expect(Number.isFinite(summary.base.brier)).toBe(true);
    expect(Number.isFinite(summary.adjusted.brier)).toBe(true);
    expect(summary.diff.brier).not.toBeNull();
    expect(summary.diff.brier!.n).toBe(30);

    const disabled = await rollingBacktest({
      ...baseOptions,
      rewardPenalty: {
        enabled: false, lookback: 20, decay: 20, reward: 0.5, penalty: 0.5,
      },
    });
    expect(disabled.adjusted.brier).toBeCloseTo(disabled.base.brier, 12);
    expect(disabled.adjusted.expectedHits).toBeCloseTo(disabled.base.expectedHits, 12);
    expect(disabled.adjusted.actualHits).toBeCloseTo(disabled.base.actualHits, 12);
    expect(disabled.diff.brier!.mean).toBeCloseTo(0, 12);
  });

  it('按位模型（3D）：可回测并给出有限指标', async () => {
    const draws = syntheticDraws(60, 3, 10, true);
    const summary = await rollingBacktest({
      gameCode: '3d',
      draws,
      maxNum: 10,
      positions: 3,
      drawPickCount: 3,
      betPick: 1,
      lookback: 20,
      historyLimit: 200,
      rewardPenalty: {
        enabled: true, lookback: 10, decay: 10, reward: 0.5, penalty: 0.5,
      },
    });
    expect(summary.periods).toBe(20);
    expect(Number.isFinite(summary.base.brier)).toBe(true);
    expect(Number.isFinite(summary.adjusted.expectedHits)).toBe(true);
    expect(summary.adjusted.expectedHits).toBeGreaterThan(0);
  });

  it('同一份数据两次回测结果完全一致（无随机性）', async () => {
    const draws = syntheticDraws(50, 6, 33, false);
    const options = {
      gameCode: 'ssq' as const,
      draws,
      maxNum: 33,
      drawPickCount: 6,
      betPick: 6,
      lookback: 15,
      historyLimit: 100,
      rewardPenalty: {
        enabled: true, lookback: 10, decay: 10, reward: 0.5, penalty: 0.5,
      },
    };
    const first = await rollingBacktest(options);
    const second = await rollingBacktest(options);
    expect(second).toEqual(first);
  });

  it('历史不足 2 期时报错', async () => {
    await expect(rollingBacktest({
      gameCode: 'ssq',
      draws: [[1, 2, 3, 4, 5, 6]],
      maxNum: 33,
      drawPickCount: 6,
    })).rejects.toThrow(/历史期数不足/);
  });
});
