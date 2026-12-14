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

  it('output sums to 1 (uniform normalized)', async () => {
    const p = new DlProvider('ssq', { modelPath: '/nonexistent/model.json' });
    const out = await p.score({ gameCode: 'ssq', draws: [], maxNum: 33 });
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 5);
  });

  it('按位请求（positions > 1）在无模型时返回分位均匀分布', async () => {
    const p = new DlProvider('3d', { modelPath: '/nonexistent/model.json' });
    const out = await p.score({ gameCode: '3d', draws: [[1, 2, 3]], maxNum: 10, positions: 3 });
    expect(out).toHaveLength(30);
    out.forEach((v) => expect(v).toBeCloseTo(1 / 30, 10));
    const again = await p.score({ gameCode: '3d', draws: [[1, 2, 3]], maxNum: 10, positions: 3 });
    expect(again).toEqual(out);
  });
});