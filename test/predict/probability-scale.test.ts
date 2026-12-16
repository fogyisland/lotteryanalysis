// 概率口径与「期望命中」。
//
// 之前袋模型（双色球 / 大乐透 / 七乐彩 / 快乐8）的分数被归一成了「和为 1 的份额」，
// 于是：
//   · 「选 10 个号命中 20 个里的几个」= Σp 算出来只有 0.14（真实期望 2.5）；
//   · Brier 比的是「和为 1 的分布」与「20 个 1 的 multi-hot」，完全失真；
//   · 深度学习分支的量级被压到 1/20，融合时它的有效权重被严重低估。
//
// 现在袋模型统一用「每号开出来的概率」口径（和 ≈ 一期开号数）。
import { describe, it, expect } from 'vitest';
import { BayesProvider } from '../../src/lib/predict/providers/BayesProvider';
import { MarkovProvider } from '../../src/lib/predict/providers/MarkovProvider';
import {
  normalizeLogits,
  randomExpectedHitsBaseline,
  scoreShape,
  expectedHitsForCombo,
} from '../../src/lib/predict/shape';
import { fuse } from '../../src/lib/predict/fuse';

function fakeDraws(periods: number, perDraw: number, poolSize: number): number[][] {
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

describe('袋模型的概率口径', () => {
  it('贝叶斯 / 马尔可夫的输出和 = 一期开号数（不是 1）', async () => {
    const draws = fakeDraws(200, 6, 33);
    const bayes = await new BayesProvider().score({
      gameCode: 'ssq', draws, maxNum: 33, pickCount: 6, positions: 1,
    } as never);
    const markov = await new MarkovProvider().score({
      gameCode: 'ssq', draws, maxNum: 33, pickCount: 6, positions: 1,
    } as never);
    const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
    expect(sum(bayes)).toBeCloseTo(6, 3);
    expect(sum(markov)).toBeCloseTo(6, 3);
  });

  it('深度学习那一路的均匀兜底也是同一口径（快乐8 每号 20/80）', async () => {
    const { DlProvider } = await import('../../src/lib/predict/providers/DlProvider');
    const draws = fakeDraws(50, 20, 80);
    const dl = await new DlProvider('kl8', { modelPath: 'data/models/不存在的模型.json' }).score({
      gameCode: 'kl8', draws, maxNum: 80, pickCount: 20, positions: 1,
    } as never);
    expect(dl.reduce((x, y) => x + y, 0)).toBeCloseTo(20, 3);
    expect(dl[0]).toBeCloseTo(20 / 80, 6);
  });

  it('normalizeLogits（袋模型）保持概率量级，温度 1 时是恒等', () => {
    const shape = scoreShape(80, 1);
    const probs = new Array(80).fill(20 / 80);
    const out = normalizeLogits(probs, shape, 1.0);
    expect(out.reduce((x, y) => x + y, 0)).toBeCloseTo(20, 3);
    expect(out[0]).toBeCloseTo(20 / 80, 6);
  });

  it('fuse：保留量级时和不变，归一时和为 1', () => {
    const probs = {
      bayes: new Array(80).fill(0.25),
      markov: new Array(80).fill(0.25),
      dl: new Array(80).fill(0.25),
    };
    const weights = { bayes: 1 / 3, markov: 1 / 3, dl: 1 / 3 };
    const kept = fuse(probs, weights, 0.05, { preserveScale: true, baseRate: 20 / 80 });
    expect(kept.reduce((x, y) => x + y, 0)).toBeCloseTo(20, 3);
    const normalized = fuse(probs, weights, 0.05);
    expect(normalized.reduce((x, y) => x + y, 0)).toBeCloseTo(1, 6);
  });
});

describe('期望命中（选 k 个号平均能中几个）', () => {
  it('袋模型：Σ 这一注号码的开出概率', () => {
    const shape = scoreShape(80, 1);
    const scores = new Array(80).fill(0);
    scores[0] = 0.4; // 号 1
    scores[9] = 0.3; // 号 10
    const hits = expectedHitsForCombo([1, 10], scores, shape, 1);
    expect(hits).toBeCloseTo(0.7, 6);
  });

  it('按位模型：Σ 各位该位数字的概率', () => {
    // 3 位 × 10 个数字（数字型彩种下界 0，所以「取 0」在第 0 位）
    const shape = scoreShape(10, 3);
    const scores = new Array(30).fill(0);
    scores[0] = 0.5;  // 第 1 位取 0
    scores[10] = 0.3; // 第 2 位取 0
    scores[20] = 0.2; // 第 3 位取 0
    const hits = expectedHitsForCombo([0, 0, 0], scores, shape, 0);
    expect(hits).toBeCloseTo(1.0, 6);
  });

  it('随机基准：快乐8 选十 = 10 × 20/80 = 2.5', () => {
    const baseline = 10 * (20 / 80);
    expect(baseline).toBeCloseTo(2.5, 6);
  });

  it('随机基准：按位模型 = 位数 / 号码池大小（3D = 0.3，不再是 0.001）', () => {
    expect(randomExpectedHitsBaseline(scoreShape(10, 3), 1, 3)).toBeCloseTo(0.3, 10);
    expect(randomExpectedHitsBaseline(scoreShape(80, 1), 10, 20)).toBeCloseTo(2.5, 10);
    expect(randomExpectedHitsBaseline(scoreShape(33, 1), 6, 6)).toBeCloseTo(6 * 6 / 33, 10);
  });
});
