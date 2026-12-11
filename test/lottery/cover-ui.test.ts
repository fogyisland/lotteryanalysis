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
}));

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

describe('随机性体检卡片', () => {
  const report: RandomnessReport = {
    gameCode: 'ssq',
    cells: 33,
    pickPerDraw: 6,
    totalDraws: 3539,
    mainMin: 1,
    mainMax: 33,
    specialMin: 1,
    specialMax: 16,
    main: {
      chiSquare: 30.2,
      dof: 32,
      pValue: 0.58,
      normalized: 0.944,
      maxSigma: 1.8,
      verdict: 'consistent',
      note: 'χ²/df = 0.944，最大偏离 1.8 个标准差，与均匀分布无显著差异',
    },
    special: {
      chiSquare: 12.1,
      dof: 15,
      pValue: 0.72,
      normalized: 0.807,
      maxSigma: 1.2,
      verdict: 'consistent',
      note: 'χ²/df = 0.807，与均匀分布无显著差异',
    },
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
