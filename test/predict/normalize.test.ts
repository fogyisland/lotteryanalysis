import { describe, expect, it } from 'vitest';
import { l1Normalize, softmaxWithTemperature } from '../../src/lib/predict/normalize';

describe('l1Normalize', () => {
  it('returns a vector that sums to 1', () => {
    const out = l1Normalize([0.1, 0.2, 0.3, 0.4]);
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });

  it('handles all-zero input by returning uniform', () => {
    const out = l1Normalize([0, 0, 0, 0]);
    expect(out).toEqual([0.25, 0.25, 0.25, 0.25]);
  });

  it('preserves relative ratios', () => {
    const out = l1Normalize([1, 2, 3, 4]);
    expect(out[0]).toBeCloseTo(0.1, 10);
    expect(out[3]).toBeCloseTo(0.4, 10);
  });

  it('throws on empty input', () => {
    expect(() => l1Normalize([])).toThrow();
  });
});

describe('softmaxWithTemperature', () => {
  it('T=1 returns standard softmax', () => {
    const out = softmaxWithTemperature([1, 2, 3], 1);
    expect(out.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(out[2]!).toBeGreaterThan(out[1]!);
    expect(out[1]!).toBeGreaterThan(out[0]!);
  });

  it('T>1 makes distribution flatter', () => {
    const cold = softmaxWithTemperature([1, 2, 10], 1);
    const warm = softmaxWithTemperature([1, 2, 10], 5);
    expect(warm[2]!).toBeLessThan(cold[2]!);
  });

  it('T<1 sharpens distribution', () => {
    const cold = softmaxWithTemperature([1, 2, 10], 1);
    const hot = softmaxWithTemperature([1, 2, 10], 0.5);
    expect(hot[2]!).toBeGreaterThan(cold[2]!);
  });

  it('T=0 is clamped to 1e-5 (numerical safety)', () => {
    const out = softmaxWithTemperature([0, 0, 0], 0);
    expect(out).toEqual([1 / 3, 1 / 3, 1 / 3]);
  });

  it('preserves argmax on large symmetric input', () => {
    const out = softmaxWithTemperature([1000, 1000, 1000], 1);
    expect(out).toEqual([1 / 3, 1 / 3, 1 / 3]);
  });
});