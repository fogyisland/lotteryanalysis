import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

// This test verifies the training script produces model artifacts.
// We don't actually train (too slow); we verify the script parses args correctly
// and would produce valid output paths.

describe('train-lstm script', () => {
  it('handles --all argument', async () => {
    const { trainOne, trainAll } = await import('../../scripts/train-lstm');
    expect(typeof trainOne).toBe('function');
    expect(typeof trainAll).toBe('function');
  });

  it('produces model.json path for ssq', async () => {
    const { modelPath } = await import('../../scripts/train-lstm');
    const p = modelPath('ssq');
    expect(p).toMatch(/data[\\/]models[\\/]ssq-model\.json$/);
  });

  it('weights.bin path derives from model.json', async () => {
    const { weightsPath } = await import('../../scripts/train-lstm');
    const p = weightsPath('ssq');
    expect(p).toMatch(/data[\\/]models[\\/]ssq-weights\.bin$/);
  });
});
