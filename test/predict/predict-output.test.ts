// PredictOutput —— 目标期号横幅的渲染。
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import PredictOutput from '../../app/game/[code]/predict/PredictOutput';
import type { PredictResult } from '../../src/lib/predict/types';

function baseResult(overrides: Partial<PredictResult> = {}): PredictResult {
  return {
    ok: true,
    perNumberScores: [
      { num: 1, score: 0.5 },
      { num: 2, score: 0.4 },
    ],
    topCombinations: [
      { combo: [1, 2], partialScore: -1, penalties: [], finalScore: -1, special: [3] },
    ],
    special: null,
    compoundTickets: [],
    weightsUsed: { bayes: 0.33, markov: 0.33, dl: 0.34 },
    weightMode: 'adaptive',
    providerVersions: { bayes: 'v1', markov: 'v1', dl: 'v1' },
    computedAt: '2026-12-11T00:00:00.000Z',
    target: null,
    dlModel: null,
    ...overrides,
  };
}

describe('预测结果的目标期号', () => {
  it('有目标期号 → 显示期号、预计开奖日与推算基线', () => {
    const html = renderToString(createElement(PredictOutput, {
      result: baseResult({
        target: {
          issue: '2026143',
          drawDate: '2026-12-13',
          latestIssue: '2026142',
          latestDrawDate: '2026-12-10',
        },
      }),
      gameCode: 'ssq',
    }));
    expect(html).toContain('2026143');
    expect(html).toContain('2026-12-13');
    expect(html).toContain('2026142');
    expect(html).toContain('预测目标');
  });

  it('没有目标期号（早期记录）→ 不显示横幅，也不报错', () => {
    const html = renderToString(createElement(PredictOutput, {
      result: baseResult(),
      gameCode: 'ssq',
    }));
    expect(html).not.toContain('预测目标');
    // 主体照常渲染
    expect(html).toContain('排序靠前的组合');
  });
});
