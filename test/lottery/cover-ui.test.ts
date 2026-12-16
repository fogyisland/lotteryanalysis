// 选号工具页 + 随机性体检卡片的渲染。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import RandomnessCard from '../../app/components/RandomnessCard';
import type { RandomnessReport } from '../../src/lib/lottery/randomness';

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  // 选号工具页顶部挂了 GameSubNav（吸顶同级导航），它用 usePathname 高亮当前模块
  usePathname: () => '/app/games/ssq/cover',
  // GameSubNav 的彩种切换器用 useRouter 跳到另一个彩种的同一模块
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

describe('随机性体检卡片', () => {
  const baseResult = {
    chiSquare: 30.2,
    dof: 32,
    pValue: 0.58,
    normalized: 0.944,
    maxSigma: 1.8,
    verdict: 'consistent' as const,
    severity: 'none' as const,
    note: 'χ²/df = 0.944，最大偏离 1.8 个标准差，与均匀分布无显著差异',
  };

  const report: RandomnessReport = {
    gameCode: 'ssq',
    cells: 33,
    pickPerDraw: 6,
    totalDraws: 3539,
    mainMin: 1,
    mainMax: 33,
    specialMin: 1,
    specialMax: 16,
    main: baseResult,
    special: {
      chiSquare: 12.1,
      dof: 15,
      pValue: 0.72,
      normalized: 0.807,
      maxSigma: 1.2,
      verdict: 'consistent',
      severity: 'none',
      note: 'χ²/df = 0.807，与均匀分布无显著差异',
    },
    years: [
      {
        label: '2024',
        from: '2024-01-01',
        to: '2024-12-31',
        draws: 152,
        main: baseResult,
        special: null,
      },
    ],
    trustedFrom: null,
    trusted: null,
    legacyOnly: false,
  };

  it('渲染主号与特别号两行检验结果', () => {
    const html = renderToString(createElement(RandomnessCard, { report }));
    expect(html).toContain('随机性体检');
    expect(html).toContain('主号码');
    expect(html).toContain('特别号码');
    expect(html).toContain('3,539');
    expect(html).toContain('与均匀分布一致');
  });

  it('明确写出「逐彩种独立检验」', () => {
    const html = renderToString(createElement(RandomnessCard, { report }));
    expect(html).toContain('逐彩种独立检验');
  });

  it('给出分年明细，用来定位偏离出现在哪一段时间', () => {
    const html = renderToString(createElement(RandomnessCard, { report }));
    expect(html).toContain('分年检验');
    expect(html).toContain('2024');
    expect(html).toContain('各年份均未触发显著偏离');
  });

  it('偏离只出现在旧历史时，说明这是数据口径问题而不是开奖机制问题', () => {
    const legacyReport: RandomnessReport = {
      ...report,
      gameCode: 'dlt',
      trustedFrom: '2014-01-01',
      legacyOnly: true,
      trusted: {
        label: '2014-01-01 起',
        from: '2014-01-01',
        to: null,
        draws: 1945,
        main: baseResult,
        special: null,
      },
    };
    const html = renderToString(createElement(RandomnessCard, { report: legacyReport }));
    // 注意：React SSR 会在文本与表达式之间插 `<!-- -->`，断言不要跨越表达式边界
    expect(html).toContain('之前的旧历史');
    expect(html).toContain('上游把旧');
    expect(html).toContain('而不是近年的开奖机制');
  });

  it('没有报告时不渲染（不显示空壳）', () => {
    expect(renderToString(createElement(RandomnessCard, { report: null }))).toBe('');
  });
});

describe('选号工具页', () => {
  it('渲染出覆盖矩阵工具与说明', async () => {
    const { default: Page } = await import('../../app/app/games/[code]/cover/page');
    const html = renderToString(await Page({ params: Promise.resolve({ code: 'ssq' }) }));
    expect(html).toContain('覆盖矩阵');
    expect(html).toContain('选号工具');
    expect(html).toContain('不提高中奖率');
  });
});
