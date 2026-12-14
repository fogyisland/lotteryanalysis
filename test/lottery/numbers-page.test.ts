// 号码分析页（个人空间 /app/games/[code]/numbers）的 SSR 渲染。
//
// 重点验证「随机性体检」卡片真的挂在页面上（而不是只写了 import），
// 以及可信历史区间的说明会出现在大乐透的页面上。
import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => '/app/games',
}));

// app/lib/db.ts 与 app/lib/analysis.ts 带 'import "server-only"' 标记（防止误用在客户端组件），
// 这个包在测试环境里解析不到 —— 空实现即可。
vi.mock('server-only', () => ({}));

/** 插入开奖：主号均匀轮转，特别号也在范围内轮转。 */
async function insertUniformDraws(
  gameCode: string,
  issuePrefix: string,
  count: number,
  mainCount: number,
  mainMax: number,
  dateOf: (index: number) => string,
): Promise<void> {
  const pool = getTestPool();
  const values: string[] = [];
  const params: unknown[] = [];
  for (let i = 0; i < count; i++) {
    const main: number[] = [];
    for (let k = 0; k < mainCount; k += 1) main.push(((i * mainCount + k) % mainMax) + 1);
    const special = [((i * 7) % 12) + 1];
    values.push('(?, ?, ?, ?, ?, NOW())');
    params.push(
      gameCode,
      `${issuePrefix}${String(i).padStart(3, '0')}`,
      dateOf(i),
      JSON.stringify([...new Set(main)].sort((a, b) => a - b)),
      JSON.stringify(special),
    );
  }
  await pool.query(
    `INSERT INTO draws (game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
     VALUES ${values.join(', ')}`,
    params,
  );
}

beforeEach(async () => {
  const pool = getTestPool();
  await truncateAllTables(pool);
  await pool.query(
    "INSERT IGNORE INTO games (code, name, source) VALUES ('ssq', '双色球', 'test'), ('dlt', '超级大乐透', 'test')",
  );
});

describe('号码分析页', () => {
  it('渲染出随机性体检卡片与分年明细', async () => {
    await insertUniformDraws('ssq', '202', 200, 6, 33, (i) => `2026-01-${String((i % 28) + 1).padStart(2, '0')}`);

    const { default: Page } = await import('../../app/app/games/[code]/numbers/page');
    const html = renderToString(await Page({ params: Promise.resolve({ code: 'ssq' }), searchParams: Promise.resolve({}) }));

    expect(html).toContain('随机性体检');
    expect(html).toContain('逐彩种独立检验');
    expect(html).toContain('分年检验');
  });

  it('大乐透页面明示频次统计的可信区间', async () => {
    await insertUniformDraws('dlt', '150', 200, 5, 35, (i) => `2015-06-${String((i % 28) + 1).padStart(2, '0')}`);

    const { default: Page } = await import('../../app/app/games/[code]/numbers/page');
    const html = renderToString(await Page({ params: Promise.resolve({ code: 'dlt' }), searchParams: Promise.resolve({}) }));

    expect(html).toContain('随机性体检');
    expect(html).toContain('2014-01-01');
  });

  it('旧数据分片：保留可查，但标明不参与统计', async () => {
    // 2013 年（遗留分片）20 期 + 2015 年（现行）20 期
    await insertUniformDraws('dlt', '130', 20, 5, 35, (i) => `2013-06-${String((i % 28) + 1).padStart(2, '0')}`);
    await insertUniformDraws('dlt', '150', 20, 5, 35, (i) => `2015-06-${String((i % 28) + 1).padStart(2, '0')}`);

    const { default: Page } = await import('../../app/app/games/[code]/numbers/page');
    const html = renderToString(await Page({ params: Promise.resolve({ code: 'dlt' }), searchParams: Promise.resolve({}) }));

    expect(html).toContain('历史遗留数据分片');
    expect(html).toContain('不参与统计');
    // 隔离原因要写在页面上
    expect(html).toContain('上游');
    // 旧数据本身要列出来（期号可见）
    expect(html).toContain('130000');
    expect(html).toContain('130019');
  });

  it('没有分片的彩种不显示旧数据区块', async () => {
    await insertUniformDraws('ssq', '202', 200, 6, 33, (i) => `2026-01-${String((i % 28) + 1).padStart(2, '0')}`);

    const { default: Page } = await import('../../app/app/games/[code]/numbers/page');
    const html = renderToString(await Page({ params: Promise.resolve({ code: 'ssq' }), searchParams: Promise.resolve({}) }));

    expect(html).toContain('随机性体检');
    expect(html).not.toContain('历史遗留数据分片');
  });

  it('?tab= 深链决定多维分析的首屏维度，非法值回落到基础频次', async () => {
    await insertUniformDraws('ssq', '202', 200, 6, 33, (i) => `2026-01-${String((i % 28) + 1).padStart(2, '0')}`);

    const { default: Page } = await import('../../app/app/games/[code]/numbers/page');
    // 首屏直接渲染对应面板，不会先渲染频次再跳过去
    const tails = renderToString(await Page({
      params: Promise.resolve({ code: 'ssq' }),
      searchParams: Promise.resolve({ tab: 'tails' }),
    }));
    expect(tails).toContain('data-tab="tails"');
    expect(tails).toContain('aria-labelledby="analysis-tab-tails"');

    const bogus = renderToString(await Page({
      params: Promise.resolve({ code: 'ssq' }),
      searchParams: Promise.resolve({ tab: 'nope' }),
    }));
    expect(bogus).toContain('data-tab="frequency"');
  });
});
