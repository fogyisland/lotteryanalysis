import { describe, it, expect } from 'vitest';
import {
  applyRewardPenalty,
  computeRewardPenaltyResiduals,
  DEFAULT_REWARD_PENALTY,
  validateRewardPenalty,
} from '../../src/lib/predict/reward-penalty';
import { scoreShape } from '../../src/lib/predict/shape';
import { validateWeightConfig } from '../../src/lib/predict/run-predict';
import type { RewardPenaltyConfig, WeightConfig } from '../../src/lib/predict/types';

const BASE_CONFIG: WeightConfig = {
  mode: 'adaptive',
  adaptive: { gamma: 2, K: 100 },
  temperature: 1,
  lambdaSmooth: 0.05,
  ruleWeights: { hotColdRatio: 0, oddEven: 0, sumRange: 0, span: 0 },
  topN: 10,
};

describe('回测奖惩残差', () => {
  it('历史中实际开出多于模型预测的号码残差为正，未被开出的号码为负', async () => {
    const draws: number[][] = [];
    for (let i = 0; i < 20; i++) draws.push([1, 2, 3, 4, 5, 6]);
    const residuals = await computeRewardPenaltyResiduals(draws, {
      gameCode: 'ssq',
      maxNum: 33,
      positions: 1,
      drawPickCount: 6,
      lookback: 20,
      decay: 10,
    });
    expect(residuals).toHaveLength(33);
    expect(residuals[0]).toBeGreaterThan(0); // 1 常开，模型概率 0.8 左右，y=1 → 正残差
    expect(residuals[10]).toBeLessThan(0); // 11 从未开出，y=0 → 负残差
    // 袋模型每期 Σ(y − p) ≈ 0，残差总和也应接近 0。
    const sum = residuals.reduce((a, b) => a + b, 0);
    expect(Math.abs(sum)).toBeLessThan(1e-6);
  });

  it('回看期数不足 2 期时返回全 0（不做无依据的调整）', async () => {
    const residuals = await computeRewardPenaltyResiduals([[1, 2, 3, 4, 5, 6]], {
      gameCode: 'ssq',
      maxNum: 33,
      positions: 1,
      drawPickCount: 6,
      lookback: 20,
    });
    expect(residuals.every((value) => value === 0)).toBe(true);
  });

  it('按位模型逐位算残差，每位之和为 0', async () => {
    const draws: number[][] = [];
    for (let i = 0; i < 10; i++) draws.push([1, 2, 3]);
    const residuals = await computeRewardPenaltyResiduals(draws, {
      gameCode: '3d',
      maxNum: 10,
      positions: 3,
      drawPickCount: 3,
      lookback: 10,
    });
    expect(residuals).toHaveLength(30);
    for (let position = 0; position < 3; position++) {
      const slice = residuals.slice(position * 10, position * 10 + 10);
      const sum = slice.reduce((a, b) => a + b, 0);
      expect(Math.abs(sum)).toBeLessThan(1e-4);
    }
    expect(residuals[0]).toBeGreaterThan(0);
    expect(residuals[5]).toBeLessThan(0);
  });
});

describe('applyRewardPenalty', () => {
  const shape = scoreShape(10, 1);

  it('奖励正残差、惩罚负残差，并保持袋模型概率总和不变', () => {
    const base = new Array<number>(10).fill(0.5);
    const residuals = new Array<number>(10).fill(0);
    residuals[0] = 0.2;
    residuals[1] = -0.2;
    const out = applyRewardPenalty(base, residuals, { ...DEFAULT_REWARD_PENALTY, enabled: true }, shape);
    expect(out[0]).toBeGreaterThan(base[0]!);
    expect(out[1]).toBeLessThan(base[1]!);
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(5, 8); // 原总和 10 × 0.5 = 5
  });

  it('关闭时原样返回', () => {
    const base = [0.1, 0.2, 0.3];
    const residuals = [1, -1, 0.5];
    const out = applyRewardPenalty(
      base,
      residuals,
      { enabled: false, lookback: 50, decay: 50, reward: 1, penalty: 1 },
      scoreShape(3, 1),
    );
    expect(out).toEqual(base);
  });

  it('按位模型逐位归一，奖励位概率升高', () => {
    const posShape = scoreShape(10, 3);
    const base = new Array<number>(30).fill(0.1);
    const residuals = new Array<number>(30).fill(0);
    residuals[0] = 0.2; // 第 1 位数字 1
    residuals[1] = -0.2; // 第 1 位数字 2
    const config: RewardPenaltyConfig = {
      enabled: true, lookback: 50, decay: 50, reward: 0.5, penalty: 0.5,
    };
    const out = applyRewardPenalty(base, residuals, config, posShape);
    expect(out[0]).toBeGreaterThan(base[0]!);
    expect(out[1]).toBeLessThan(base[1]!);
    for (let position = 0; position < 3; position++) {
      const slice = out.slice(position * 10, position * 10 + 10);
      expect(slice.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 8);
    }
  });
});

describe('validateRewardPenalty / validateWeightConfig', () => {
  it('合法配置通过', () => {
    expect(validateRewardPenalty(undefined)).toBeNull();
    expect(validateRewardPenalty(DEFAULT_REWARD_PENALTY)).toBeNull();
    expect(validateWeightConfig(BASE_CONFIG)).toBeNull();
    expect(validateWeightConfig({
      ...BASE_CONFIG,
      rewardPenalty: { enabled: true, lookback: 100, decay: 20, reward: 1, penalty: 0 },
    })).toBeNull();
  });

  it('非法回看期数 / 衰减 / 强度被拒绝', () => {
    expect(validateRewardPenalty({
      enabled: true, lookback: 1, decay: 50, reward: 0.5, penalty: 0.5,
    })).toBe('invalid_params');
    expect(validateRewardPenalty({
      enabled: true, lookback: 50, decay: 0, reward: 0.5, penalty: 0.5,
    })).toBe('invalid_params');
    expect(validateRewardPenalty({
      enabled: true, lookback: 50, decay: 50, reward: 1.5, penalty: 0.5,
    })).toBe('invalid_params');
    expect(validateRewardPenalty({
      enabled: true, lookback: 50, decay: 50, reward: 0.5, penalty: Number.NaN,
    })).toBe('invalid_params');
    expect(validateWeightConfig({
      ...BASE_CONFIG,
      rewardPenalty: { enabled: true, lookback: 1, decay: 50, reward: 0.5, penalty: 0.5 },
    })).toBe('invalid_params');
  });
});
