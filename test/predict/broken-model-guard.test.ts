// 坏模型不许进线上 —— 守住「大乐透预测永远是 01 02 03 04 05」这个坑。
//
// 现场现象：某彩种页面的预测组合永远是「01 02 03 04 05 + 07 09」。
//
// 成因链：
//   1. 训练发散 → 模型权重里出现 NaN → predict() 不抛错，安静地吐出 NaN；
//   2. NaN 进融合 → 整个融合分数变成 NaN；
//   3. 组合生成器按分数排序，NaN 比较恒为 false → 排序保持原顺序；
//   4. 于是吐出索引最小的「01 02 03 04 05」—— 看起来像预测，其实是兜底。
//
// 两道防线：
//   · 推理端：DlProvider 校验模型输出（宽度 + 有限性），坏模型降级为「没有模型」；
//   · 训练端：留出集 Brier 非有限数的候选模型**不许晋升**成 current。
import { describe, it, expect } from 'vitest';
import { validateModelOutput } from '../../src/lib/predict/providers/DlProvider';
import { shouldPromote } from '../../scripts/train-lstm';

describe('模型输出校验（推理端第一道防线）', () => {
  it('正常输出 → 通过', () => {
    expect(validateModelOutput([0.1, 0.2, 0.3], 3)).toEqual({ ok: true, reason: null });
  });

  it('含 NaN → 判为不可用，并说明原因', () => {
    const result = validateModelOutput([0.1, Number.NaN, 0.3], 3);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('NaN');
  });

  it('含 Infinity → 判为不可用', () => {
    const result = validateModelOutput([0.1, Number.POSITIVE_INFINITY], 2);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('NaN/Inf');
  });

  it('宽度不对（拿了别的彩种的模型）→ 判为不可用', () => {
    const result = validateModelOutput([0.1, 0.2, 0.3], 35);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('宽度');
  });
});

describe('候选模型晋升门禁（训练端第二道防线）', () => {
  const base = {
    currentModelPath: '/不存在的路径/current-model.json',
    candidateArch: 'bag' as const,
    xValTensor: null as never,
    draws: [],
    firstValLabelIndex: 0,
    maxNum: 35,
    positions: 1,
  };

  it('留出集 Brier 是 NaN → 不晋升（哪怕当前根本没有模型）', async () => {
    // 这一条就是现场的坑：第一次训练（大乐透）没有当前模型 → 老逻辑无条件晋升，
    // 于是把发散的 NaN 模型挂成了 current。
    await expect(shouldPromote({ ...base, candidateBrier: Number.NaN })).resolves.toBe(false);
  });

  it('留出集 Brier 是 Infinity → 不晋升', async () => {
    await expect(
      shouldPromote({ ...base, candidateBrier: Number.POSITIVE_INFINITY }),
    ).resolves.toBe(false);
  });

  it('评估失败（null）→ 也不晋升（保留当前模型）', async () => {
    await expect(shouldPromote({ ...base, candidateBrier: null })).resolves.toBe(false);
  });
});
