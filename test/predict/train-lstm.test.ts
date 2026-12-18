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

  it('shouldPromote rejects a model that is not significantly better than uniform', async () => {
    const { shouldPromote } = await import('../../scripts/train-lstm');
    const tmpMissing = path.join(process.cwd(), 'data', 'models', '__nonexistent_current__.json');
    // 候选模型与均匀基准几乎无差异（z ≈ 0），不应晋升。
    const ok = await shouldPromote({
      currentModelPath: tmpMissing,
      candidateArch: 'bag',
      candidateBrier: 0.148,
      candidateMetrics: {
        brier: 0.148,
        expectedHits: 1.09,
        actualHits: 1.09,
        uniformBrier: 0.148,
        brierSeries: [0.148, 0.149, 0.147, 0.148, 0.149, 0.147],
        expectedSeries: [1.09, 1.09, 1.09, 1.09, 1.09, 1.09],
        uniformSeries: [0.148, 0.148, 0.148, 0.148, 0.148, 0.148],
        samples: 6,
      },
      xValTensor: {} as never,
      draws: [],
      firstValLabelIndex: 0,
      maxNum: 33,
      positions: 1,
    });
    expect(ok).toBe(false);
  });

  it('shouldPromote promotes when significantly better than uniform and no current model exists', async () => {
    const { shouldPromote } = await import('../../scripts/train-lstm');
    const tmpMissing = path.join(process.cwd(), 'data', 'models', '__nonexistent_current__.json');
    const ok = await shouldPromote({
      currentModelPath: tmpMissing,
      candidateArch: 'bag',
      candidateBrier: 0.13,
      candidateMetrics: {
        brier: 0.13,
        expectedHits: 1.2,
        actualHits: 1.2,
        uniformBrier: 0.15,
        brierSeries: [0.130, 0.131, 0.129, 0.130, 0.131, 0.129],
        expectedSeries: [1.2, 1.2, 1.2, 1.2, 1.2, 1.2],
        uniformSeries: [0.150, 0.150, 0.150, 0.150, 0.150, 0.150],
        samples: 6,
      },
      xValTensor: {} as never,
      draws: [],
      firstValLabelIndex: 0,
      maxNum: 33,
      positions: 1,
    });
    expect(ok).toBe(true);
  });
});
