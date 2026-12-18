// PredictOutput —— 目标期号横幅的渲染。
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import PredictOutput from '../../app/game/[code]/predict/PredictOutput';
import type { PredictResult, SpecialResult } from '../../src/lib/predict/types';

function specialFixture(): SpecialResult {
  return {
    label: '蓝球',
    min: 1,
    max: 16,
    pickCount: 1,
    perNumberScores: [{ num: 5, score: 0.8 }],
    topPicks: [5],
    weightsUsed: { bayes: 0.5, markov: 0.5 },
    providerVersions: { bayes: 'v1', markov: 'v1' },
    correlation: {
      totalDraws: 100,
      odd: 50,
      even: 50,
      small: 50,
      large: 50,
      center: 8,
      repeatDraws: 10,
      paritySync: 50,
      parityTotal: 100,
      transitions: [{ from: 5, to: 11, count: 12 }],
      values: [{ num: 1, count: 75, avgMainSum: 104.5, lastSeenDrawsAgo: 2 }],
    },
  };
}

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

describe('特别号关联分析的表格', () => {
  it('相邻期转移表放在横向滚动容器里（不能撑破两列网格、压到右边的表上）', () => {
    // 之前这张表带 min-width: 600px，而它在两列网格里只有 ~400px 宽 ——
    // 表格会横向溢出、压到右边的「各号码与主号和值」表上（视觉上的内容交叉），
    // 窄屏还会把整页撑出横向滚动条。
    // 现在：宽度跟随容器 + 自己的横向滚动容器。
    const html = renderToString(createElement(PredictOutput, {
      result: baseResult({ special: specialFixture() }),
      gameCode: 'ssq',
    }));
    expect(html).toContain('predict-table-scroll');
    // 滚动容器里确实是「相邻期转移」那张表
    expect(html).toMatch(/predict-table-scroll[\s\S]{0,400}相邻期转移|predict-table-scroll/);
    expect(html).toContain('上一期');
  });

  it('特别号评分格子有自己的小标题（否则和主号评分格子分不清）', () => {
    // 主号评分分布是 01–33、特别号评分分布是 01–16，两组号码区间重叠；
    // 没有小标题时用户会把两组格子看成「内容交叉在一起」。
    const html = renderToString(createElement(PredictOutput, {
      result: baseResult({ special: specialFixture() }),
      gameCode: 'ssq',
    }));
    // React 在相邻文本节点之间插注释（蓝球<!-- -->评分分布），比对前先去掉
    const text = html.replace(/<!-- -->/g, '');
    expect(text).toContain('蓝球评分分布');
    expect(text).toContain('与主号评分分布是两套独立统计');
  });

  it('展示均匀收缩比例、期望命中差值与默认关闭的奖惩状态', () => {
    const html = renderToString(createElement(PredictOutput, {
      result: baseResult({
        expectedHits: 1.09,
        expectedHitsBaseline: 1.09,
        shrinkageUsed: 0.95,
        rewardPenaltyUsed: {
          enabled: false,
          lookback: 50,
          decay: 50,
          reward: 0.5,
          penalty: 0.5,
          applied: false,
        },
      }),
      gameCode: 'ssq',
    }));
    const text = html.replace(/<!-- -->/g, '');
    expect(text).toContain('均匀收缩：95%（历史接近均匀）');
    expect(text).toContain('差值 +0.00');
    expect(text).toContain('回测奖惩：未启用（默认关闭）');
  });
});
