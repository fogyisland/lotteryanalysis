import { describe, expect, it } from 'vitest';
import { BayesProvider } from '../../src/lib/predict/providers/BayesProvider';
import { MarkovProvider } from '../../src/lib/predict/providers/MarkovProvider';
import { IncrementalBayes, IncrementalMarkov } from '../../src/lib/predict/incremental';
import { softmaxWithTemperature } from '../../src/lib/predict/normalize';
import { normalizeLogits, scoreShape } from '../../src/lib/predict/shape';

describe('IncrementalBayes / IncrementalMarkov 与全量 Provider 等价性', () => {
  it('袋模型（ssq）及滑动窗口淘汰与 BayesProvider 一致', async () => {
    const draws = Array.from({ length: 30 }, (_, t) => [
      ((t * 3) % 33) + 1,
      ((t * 5 + 1) % 33) + 1,
      ((t * 7 + 2) % 33) + 1,
      ((t * 11 + 3) % 33) + 1,
      ((t * 13 + 4) % 33) + 1,
      ((t * 17 + 5) % 33) + 1,
    ]);
    const bayes = new BayesProvider();
    const inc = new IncrementalBayes(33, 1, 6);
    const window = 10;

    for (let i = 0; i < draws.length; i++) {
      if (i >= 5) {
        const from = Math.max(0, i - window);
        const expected = await bayes.score({
          gameCode: 'ssq',
          draws: draws.slice(from, i),
          maxNum: 33,
          pickCount: 6,
          positions: 1,
        });
        const actual = inc.score();
        for (let k = 0; k < 33; k++) {
          expect(actual[k]).toBeCloseTo(expected[k]!, 10);
        }
      }
      inc.update(draws[i]!, 1);
      if (i >= window) inc.update(draws[i - window]!, -1);
    }
  });

  it('按位模型（3d）与 BayesProvider / MarkovProvider 一致', async () => {
    const draws = [
      [1, 5, 9],
      [2, 5, 8],
      [1, 6, 9],
      [3, 5, 7],
      [2, 6, 8],
      [1, 5, 9],
    ];
    const bayes = new BayesProvider();
    const markov = new MarkovProvider();
    const incBayes = new IncrementalBayes(10, 3, 3);
    const incMarkov = new IncrementalMarkov('3d', 10, 3);

    for (let i = 0; i < draws.length; i++) {
      const prefix = draws.slice(0, i);
      const expB = await bayes.score({ gameCode: '3d', draws: prefix, maxNum: 10, positions: 3 });
      const expM = await markov.score({ gameCode: '3d', draws: prefix, maxNum: 10, positions: 3 });
      const actB = incBayes.score();
      const actM = incMarkov.score();
      expect(actB).toHaveLength(30);
      expect(actM).toHaveLength(30);
      for (let k = 0; k < 30; k++) {
        expect(actB[k]).toBeCloseTo(expB[k]!, 10);
        expect(actM[k]).toBeCloseTo(expM[k]!, 10);
      }
      incBayes.update(draws[i]!, 1);
      incMarkov.pushDraw(draws[i]!);
    }
  });

  it('快乐8（kl8）共现转移与 MarkovProvider 一致', async () => {
    const draws = Array.from({ length: 12 }, (_, t) =>
      Array.from({ length: 20 }, (__, k) => ((t * 7 + k * 3) % 80) + 1),
    );
    const markov = new MarkovProvider();
    const incMarkov = new IncrementalMarkov('kl8', 80, 1, 20);

    for (let i = 0; i < draws.length; i++) {
      const exp = await markov.score({
        gameCode: 'kl8',
        draws: draws.slice(0, i),
        maxNum: 80,
        pickCount: 20,
      });
      const act = incMarkov.score();
      for (let k = 0; k < 80; k++) {
        expect(act[k]).toBeCloseTo(exp[k]!, 10);
      }
      incMarkov.pushDraw(draws[i]!);
    }
  });
});

describe('数值稳定性与边界修复', () => {
  it('softmaxWithTemperature 在低温大 logit 下不会溢出成 NaN', () => {
    const out = softmaxWithTemperature([100, 102, 105], 0.01);
    expect(out.every((v) => Number.isFinite(v))).toBe(true);
    expect(out.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(out[2]).toBeGreaterThan(0.99);
  });

  it('normalizeLogits 按位模型保持 sigmoid 概率比例且低温不溢出', () => {
    const shape = scoreShape(4, 2);
    // 两位的 sigmoid 输出：第 1 位 [0.5, 0.05, 0.05, 0.05]（10:1）
    const probs = [0.5, 0.05, 0.05, 0.05, 0.2, 0.2, 0.2, 0.2];
    const out = normalizeLogits(probs, shape, 1.0);
    expect(out[0]! / out[1]!).toBeCloseTo(10, 6);
    expect(out.slice(4, 8).every((v) => Math.abs(v - 0.25) < 1e-10)).toBe(true);

    const sharp = normalizeLogits(probs, shape, 0.01);
    expect(sharp.every((v) => Number.isFinite(v))).toBe(true);
    expect(sharp[0]).toBeGreaterThan(0.99);
  });

  it('MarkovProvider 空历史按位模式返回 positions * N 长度的均匀分布', async () => {
    const out = await new MarkovProvider().score({
      gameCode: '3d',
      draws: [],
      maxNum: 10,
      positions: 3,
    });
    expect(out).toHaveLength(30);
    out.forEach((v) => expect(v).toBeCloseTo(0.1, 10));
  });
});
