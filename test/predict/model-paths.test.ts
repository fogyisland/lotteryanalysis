import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MODELS_DIR, MODELS_HISTORY_DIR, historyModelPath, historyWeightsPath,
  listModelVersions, modelPath, toFileUrl, weightsPath, weightsPathForModel,
  zoneModelPath, zoneWeightsPath,
} from '../../src/lib/predict/model-paths';

describe('model-paths', () => {
  it('模型与权重使用推理端约定的文件名', () => {
    expect(modelPath('ssq')).toBe(path.join(MODELS_DIR, 'ssq-model.json'));
    expect(weightsPath('ssq')).toBe(path.join(MODELS_DIR, 'ssq-weights.bin'));
  });

  it('特别号区使用独立的 -special 产物名', () => {
    expect(zoneModelPath('ssq', 'special')).toBe(path.join(MODELS_DIR, 'ssq-special-model.json'));
    expect(zoneWeightsPath('ssq', 'special')).toBe(path.join(MODELS_DIR, 'ssq-special-weights.bin'));
    // 缺省 zone 与旧接口等价，避免调用方到处传 'main'。
    expect(zoneModelPath('ssq')).toBe(modelPath('ssq'));
    expect(zoneWeightsPath('ssq')).toBe(weightsPath('ssq'));
    // 推理端按 model.json 推导权重，特别号区同样要能推出来。
    expect(weightsPathForModel(zoneModelPath('ssq', 'special'))).toBe(zoneWeightsPath('ssq', 'special'));
  });

  it('历史版本落在 history/<彩种>/ 下，权重与 model.json 同目录同名', () => {
    expect(historyModelPath('ssq', 'v1')).toBe(
      path.join(MODELS_HISTORY_DIR, 'ssq', 'v1-model.json'),
    );
    expect(historyWeightsPath('ssq', 'v1')).toBe(
      path.join(MODELS_HISTORY_DIR, 'ssq', 'v1-weights.bin'),
    );
    // 推理端按 model.json 推导权重路径，历史版本同样要能推出来。
    expect(weightsPathForModel(historyModelPath('ssq', 'v1'))).toBe(historyWeightsPath('ssq', 'v1'));
  });

  it('没有历史版本时返回空列表', () => {
    expect(listModelVersions('不存在的彩种-xyz')).toEqual([]);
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
