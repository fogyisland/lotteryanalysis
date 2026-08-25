import { describe, expect, it } from 'vitest';
import { manualWeights } from '../../src/lib/predict/weight';

describe('manualWeights', () => {
  it('passes through when sum=1', () => {
    const out = manualWeights({ bayes: 0.4, markov: 0.3, dl: 0.3 });
    expect(out).toEqual({ bayes: 0.4, markov: 0.3, dl: 0.3 });
  });

  it('throws on sum ≠ 1', () => {
    expect(() => manualWeights({ bayes: 0.5, markov: 0.5, dl: 0.5 })).toThrow(/sum/i);
  });

  it('throws on negative weight', () => {
    expect(() => manualWeights({ bayes: -0.1, markov: 0.5, dl: 0.6 })).toThrow(/negative/i);
  });

  it('normalizes floats with tiny floating-point error', () => {
    const out = manualWeights({ bayes: 0.1 + 0.2, markov: 0.3, dl: 0.4 }); // 0.30000000000000004
    expect(out.bayes).toBeCloseTo(0.3, 10);
  });
});
