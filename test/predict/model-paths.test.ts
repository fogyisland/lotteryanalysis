import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MODELS_DIR, modelPath, toFileUrl, weightsPath, weightsPathForModel,
} from '../../src/lib/predict/model-paths';

describe('model-paths', () => {
  it('模型与权重使用推理端约定的文件名', () => {
    expect(modelPath('ssq')).toBe(path.join(MODELS_DIR, 'ssq-model.json'));
    expect(weightsPath('ssq')).toBe(path.join(MODELS_DIR, 'ssq-weights.bin'));
  });

  it('由 model.json 推导权重路径', () => {
    expect(weightsPathForModel(modelPath('ssq'))).toBe(weightsPath('ssq'));
    expect(weightsPathForModel('file:///tmp/ssq-model.json')).toBe('/tmp/ssq-weights.bin');
    expect(weightsPathForModel('/tmp/legacy.json')).toBe('/tmp/legacy.json');
  });

  it('file:// URL 不包含反斜杠', () => {
    const url = toFileUrl(modelPath('ssq'));
    expect(url.startsWith('file://')).toBe(true);
    expect(url.includes('\\')).toBe(false);
  });
});
