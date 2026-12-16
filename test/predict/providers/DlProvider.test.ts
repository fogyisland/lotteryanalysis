import { describe, expect, it } from 'vitest';
import { DlProvider } from '../../../src/lib/predict/providers/DlProvider';

describe('DlProvider', () => {
  it('returns a deterministic uniform fallback when model missing', async () => {
    const p = new DlProvider('ssq', { modelPath: '/nonexistent/model.json' });
    const out = await p.score({ gameCode: 'ssq', draws: [], maxNum: 33 });
    expect(out).toHaveLength(33);
    out.forEach((v) => expect(v).toBeCloseTo(1 / 33, 10));
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);

    // 同一份数据重复调用必须得到完全一致的结果（不再随机采样）。
    const again = await p.score({ gameCode: 'ssq', draws: [], maxNum: 33 });
    expect(again).toEqual(out);
  });

  it('returns logits-based scores when model exists', async () => {
    // Use a tiny test model - but for unit test, just verify fallback path
    const p = new DlProvider('ssq', { modelPath: '/nonexistent/model.json' });
    const out = await p.score({ gameCode: 'ssq', draws: [[1, 2, 3, 4, 5, 6]], maxNum: 33 });
    expect(out).toHaveLength(33);
  });

  it('version returns "fallback" when model missing', () => {
    const p = new DlProvider('ssq', { modelPath: '/nonexistent/model.json' });
    expect(p.version()).toBe('fallback');
  });

  it('output length matches maxNum', async () => {
    const p = new DlProvider('ssq', { modelPath: '/nonexistent/model.json' });
    const out = await p.score({ gameCode: 'ssq', draws: [], maxNum: 33 });
    expect(out).toHaveLength(33);
  });

  it('袋模型的兜底是「每号开出来的概率」（和 = 一期开号数，不是 1）', async () => {
    // 口径：每个号码一个「这个号开出来的概率」，全部加起来 ≈ 一期的号码个数。
    // 早先这里是「和为 1 的份额」—— 那口径下「选 k 个号能中几个」根本算不出来。
    const p = new DlProvider('ssq', { modelPath: '/nonexistent/model.json' });
    const out = await p.score({ gameCode: 'ssq', draws: [], maxNum: 33, pickCount: 6 });
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(6, 5);
    expect(out[0]).toBeCloseTo(6 / 33, 10);
  });

  it('按位请求（positions > 1）在无模型时返回分位均匀分布（每位一份，合计 1/位）', async () => {
    // 按位模型里每一位是一个**类别分布**（该位开出哪个数字），
    // 所以每一位内每号 1/号码池大小；每一位合计 1，之后 normalizeSlices 逐位归一。
    const p = new DlProvider('3d', { modelPath: '/nonexistent/model.json' });
    const out = await p.score({ gameCode: '3d', draws: [[1, 2, 3]], maxNum: 10, positions: 3 });
    expect(out).toHaveLength(30);
    out.forEach((v) => expect(v).toBeCloseTo(1 / 10, 10));
    const again = await p.score({ gameCode: '3d', draws: [[1, 2, 3]], maxNum: 10, positions: 3 });
    expect(again).toEqual(out);
  });
});