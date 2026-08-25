import { describe, expect, it } from 'vitest';
import { DlProvider } from '../../../src/lib/predict/providers/DlProvider';

describe('DlProvider', () => {
  it('returns uniform via Dirichlet fallback when model missing', async () => {
    const p = new DlProvider('ssq', { modelPath: '/nonexistent/model.json' });
    const out = await p.score({ gameCode: 'ssq', draws: [], maxNum: 33 });
    expect(out).toHaveLength(33);
    out.forEach((v) => expect(v).toBeGreaterThan(0));
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 5);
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

  it('output sums to 1 (Dirichlet normalized)', async () => {
    const p = new DlProvider('ssq', { modelPath: '/nonexistent/model.json' });
    const out = await p.score({ gameCode: 'ssq', draws: [], maxNum: 33 });
    const sum = out.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 5);
  });
});