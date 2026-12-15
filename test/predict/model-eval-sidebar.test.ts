// ModelEvalSidebar —— 预测页右侧「模型实测」栏的号码渲染。
//
// 为什么要有这个测试：这一栏曾经把号码渲染成**纯文本**，而且**只渲染主号**
// —— 特别号（蓝球 / 后区 / 七星彩末位）被整段丢掉。
// 于是七星彩的预测在实测栏里只显示 6 位（少一位），双色球只显示 6 个红球
// （看不到蓝球），而且一眼看不出哪个是命中。
//
// 现在统一用号码球：主号红球、特别号小球、命中的加描边。
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import ModelEvalSidebar from '../../app/game/[code]/predict/ModelEvalSidebar';
import type { ModelIssueRow, PredictModelOption } from '../../app/game/[code]/predict/model-eval-types';

const MODEL: PredictModelOption = {
  version: '20261213-185343',
  label: '版本 20261213-185343',
  isCurrent: false,
  available: true,
  trainedAt: '2026-12-13T10:53:43.000Z',
  epochs: 100,
  trainDraws: 3539,
  samples: 1,
  avgBrier: 0.1717,
  avgHits: 1,
  specialHits: 0,
};

function sidebar(issues: ModelIssueRow[]): string {
  return renderToString(createElement(ModelEvalSidebar, {
    models: [MODEL],
    issues,
    selected: MODEL.version,
    onSelect: () => undefined,
  }));
}

/** 七星彩：6 位主号 + 1 位特别号（第 7 位）。 */
const QXC_ROW: ModelIssueRow = {
  issue: '2026144',
  drawDate: '2026-12-13',
  actualMain: [0, 4, 2, 2, 5, 0],
  actualSpecial: [5],
  cells: [{
    version: MODEL.version,
    label: '当前模型',
    numbers: [0, 4, 2, 2, 5, 0],
    special: [5],
    hits: 5,
    specialHit: true,
    brier: 0.1717,
  }],
};

describe('预测页右侧实测栏的号码', () => {
  it('七星彩：6 个主号 + 1 个特别号全部渲染（修好前只显示 6 位纯文本）', () => {
    const html = sidebar([QXC_ROW]);
    // 主号红球
    expect(html).toContain('model-eval-balls');
    // 特别号也必须在（class 里带 special）
    expect(html).toMatch(/ball ball-sm special/);
    // 旧的纯文本写法不能再出现
    expect(html).not.toContain('model-eval-numbers');
  });

  it('命中的号码加 ball-hit 描边', () => {
    const html = sidebar([QXC_ROW]);
    expect(html).toContain('ball-hit');
  });

  it('实际开奖号码也用球渲染', () => {
    const html = sidebar([QXC_ROW]);
    // 「实际开奖」后面紧跟号码球
    expect(html).toMatch(/实际开奖[\s\S]{0,200}model-eval-balls/);
  });

  it('没有评测记录时不报错', () => {
    const html = sidebar([]);
    expect(html).toContain('还没有评测记录');
  });
});
