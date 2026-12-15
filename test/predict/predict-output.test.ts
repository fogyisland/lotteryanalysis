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

describe('按位彩种的组合渲染（数字重复也要全渲染）', () => {
  it('同一位号重复出现时，所有号码球都要渲染出来', () => {
    // 数字型彩种（3D / 排列3 / 排列5 / 七星彩）是按位的，不同位可能选到同一个数字
    // （如 8 8 6）。这些号码的 key 必须带下标 —— 只用号码做 key 会撞车，
    // React 会报「two children with the same key」并可能丢渲染。
    const html = renderToString(createElement(PredictOutput, {
      result: baseResult({
        topCombinations: [
          { combo: [8, 8, 6], partialScore: -1, penalties: [], finalScore: -1, special: [5] },
        ],
      }),
      gameCode: '3d',
    }));
    const mainBalls = html.match(/class="ball"[^>]*>(\d+)</g) ?? [];
    expect(mainBalls.length).toBe(3);
    expect(html).toContain('>08<');
    expect(html).toContain('>06<');
  });
});
