import { describe, expect, it } from 'vitest';
import { fuse } from '../../src/lib/predict/fuse';

describe('fuse', () => {
  it('output sums to 1', () => {
    const out = fuse(
      { bayes: [0.1, 0.2, 0.3, 0.4], markov: [0.4, 0.3, 0.2, 0.1], dl: [0.25, 0.25, 0.25, 0.25] },
      { bayes: 0.4, markov: 0.3, dl: 0.3 },
      0.05
    );
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('λ smoothing reduces entropy', () => {
    const noSmooth = fuse(
      { bayes: [0.1, 0.9], markov: [0.1, 0.9], dl: [0.1, 0.9] },
      { bayes: 0.4, markov: 0.3, dl: 0.3 },
      0
    );
    const smoothed = fuse(
      { bayes: [0.1, 0.9], markov: [0.1, 0.9], dl: [0.1, 0.9] },
      { bayes: 0.4, markov: 0.3, dl: 0.3 },
      0.5
    );
    const entropy = (p: number[]) => -p.reduce((h, x) => h + (x > 0 ? x * Math.log(x) : 0), 0);
    // Smoothing toward uniform from a peaky distribution [0.1, 0.9] raises entropy.
    expect(entropy(smoothed)).toBeGreaterThan(entropy(noSmooth));
  });

  it('uniform weights + uniform probs → uniform output', () => {
    const N = 5;
    const out = fuse(
      { bayes: new Array(N).fill(1 / N), markov: new Array(N).fill(1 / N), dl: new Array(N).fill(1 / N) },
      { bayes: 1 / 3, markov: 1 / 3, dl: 1 / 3 },
      0
    );
    out.forEach((v) => expect(v).toBeCloseTo(1 / N, 10));
  });

  it('λ=1 returns uniform regardless of inputs', () => {
    const out = fuse(
      { bayes: [0.99, 0.01], markov: [0.01, 0.99], dl: [0.5, 0.5] },
      { bayes: 0.5, markov: 0.5, dl: 0 },
      1
    );
    expect(out[0]!).toBeCloseTo(0.5, 10);
    expect(out[1]!).toBeCloseTo(0.5, 10);
  });

  it('output length matches probs length', () => {
    const out = fuse(
      { bayes: [0.1, 0.2, 0.3, 0.4, 0, 0, 0], markov: [0, 0, 0.5, 0.5, 0, 0, 0], dl: [0, 0, 0, 0, 0.5, 0.5, 0] },
      { bayes: 0.5, markov: 0.5, dl: 0 },
      0.1
    );
    expect(out).toHaveLength(7);
  });
});