// 模型自带训练元数据：写入 / 读取的往返行为。
import { describe, expect, it } from 'vitest';
import {
  parseTrainingMeta,
  withTrainingMeta,
} from '../../src/lib/predict/tf';
import type { ModelTrainingMeta } from '../../src/lib/predict/types';

const meta: ModelTrainingMeta = {
  gameCode: 'ssq',
  version: '20261211-113414-manual',
  trainedAt: '2026-12-11T11:34:14.000Z',
  epochs: 100,
  batchSize: 32,
  finalLoss: 0.4611,
  dataSnapshot: '2026142@2026-12-10',
  trainDraws: 3519,
};

describe('模型训练元数据', () => {
  it('写入后再读出，内容一致', () => {
    const raw = JSON.stringify({
      modelTopology: { class_name: 'Sequential' },
      format: 'layers-model',
      weightsManifest: [{ paths: ['ssq-weights.bin'], weights: [] }],
    });
    const withMeta = withTrainingMeta(raw, meta);
    expect(parseTrainingMeta(withMeta)).toEqual(meta);
    // 原来的拓扑与 manifest 不能被写坏
    const parsed = JSON.parse(withMeta) as Record<string, unknown>;
    expect(parsed.modelTopology).toEqual({ class_name: 'Sequential' });
    expect((parsed.weightsManifest as Array<{ paths: string[] }>)[0]!.paths).toEqual(['ssq-weights.bin']);
  });

  it('老模型没有这个字段 → 读出 null（不是报错）', () => {
    expect(parseTrainingMeta(JSON.stringify({ modelTopology: {} }))).toBeNull();
  });

  it('字段不全 → 读出 null（不拼半残的出处）', () => {
    expect(parseTrainingMeta(JSON.stringify({ trainingMeta: { gameCode: 'ssq' } }))).toBeNull();
    expect(parseTrainingMeta(JSON.stringify({
      trainingMeta: { ...meta, epochs: null },
    }))).toBeNull();
  });

  it('模型文件不是合法 JSON → 读出 null，写入时原样返回', () => {
    expect(parseTrainingMeta('not json')).toBeNull();
    expect(withTrainingMeta('not json', meta)).toBe('not json');
  });

  it('finalLoss / dataSnapshot 可以缺省（老模型或训练未记录）', () => {
    const partial = { ...meta, finalLoss: null, dataSnapshot: null, trainDraws: null };
    const parsed = parseTrainingMeta(withTrainingMeta(JSON.stringify({}), partial));
    expect(parsed).toEqual(partial);
  });

  it('trainDraws 记录「载入训练的期数」', () => {
    const raw = withTrainingMeta(JSON.stringify({}), meta);
    expect(parseTrainingMeta(raw)?.trainDraws).toBe(3519);
  });
});
