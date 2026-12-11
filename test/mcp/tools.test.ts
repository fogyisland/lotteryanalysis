import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import { upsertGame, upsertDraws } from '../../src/lib/db/upsert';
import { seedGames } from '../../src/lib/db/seed';
import { insertJob } from '../../src/lib/jobs/db';
import { writeSetting } from '../../src/lib/settings';
import type { NormalizedDraw } from '../../src/lib/sources/types';
import {
  listGames, getLatestDraws, getDraw, analyzeFrequency,
  triggerCollection, getJobs, sendWecomNotification,
} from '../../src/lib/mcp/tools';

// triggerCollection 走 spawnCollect（真实 spawn npx tsx 子进程），测试里必须挡掉。
vi.mock('../../src/lib/jobs/runner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/jobs/runner')>();
  return {
    ...actual,
    spawnCollect: vi.fn(async (opts: { gameCode: string }) => ({
      jobUuid: `job-${opts.gameCode}`,
      batchId: `batch-${opts.gameCode}`,
      pid: 12345,
      logPath: `data/raw/${opts.gameCode}/.log/x.log`,
    })),
  };
});

function draw(gameCode: string, issue: string, drawDate: string, main: number[], special: number[] = []): NormalizedDraw {
  return {
    gameCode, issue, drawDate,
    numbersMain: main.map(String), numbersSpecial: special.map(String),
    salesAmount: 100, poolAmount: 50,
    sourceRef: `https://x/${issue}`,
    prizeTiers: [
      { tierKey: 'first', tierLabel: '一等奖', tierOrder: 1, winnerCount: 1, prizePerBet: 5000000, totalPrize: 5000000 },
    ],
    winnerRegions: [{ region: '北京', betCount: 1 }],
  };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  await truncateAllTables(getTestPool());
  fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' })));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('lottery_list_games', () => {
  it('空库 → 空列表', async () => {
    expect(await listGames(getTestPool())).toEqual([]);
  });

  it('返回彩种统计（期数与最新开奖日）', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'zhcw' });
    await upsertDraws([
      draw('ssq', '2026079', '2026-08-17', [1, 2, 3, 4, 5, 6], [9]),
      draw('ssq', '2026080', '2026-08-20', [2, 3, 4, 5, 6, 7], [10]),
    ]);
    const games = await listGames(pool);
    expect(games).toHaveLength(1);
    expect(games[0]).toMatchObject({ code: 'ssq', name: '双色球', drawCount: 2, latestDrawDate: '2026-08-20' });
  });

  it('返回彩种玩法元数据（来自彩票目录的种子）', async () => {
    const pool = getTestPool();
    await seedGames(pool);
    const games = await listGames(pool);
    const qxc = games.find((g) => g.code === 'qxc');
    expect(qxc).toMatchObject({
      code: 'qxc',
      name: '七星彩',
      category: '体彩',
      mainCount: 6,
      mainMin: 0,
      mainMax: 9,
      hasSpecial: true,
      specialRange: { min: 0, max: 14, count: 1 },
      specialLabel: '特别号',
    });
    const ssq = games.find((g) => g.code === 'ssq');
    expect(ssq).toMatchObject({
      mainCount: 6, mainMin: 1, mainMax: 33, specialLabel: '蓝球',
      specialRange: { min: 1, max: 16, count: 1 },
    });
  });
});

describe('lottery_get_latest_draws / lottery_get_draw', () => {
  beforeEach(async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'zhcw' });
    await upsertDraws([
      draw('ssq', '2026079', '2026-08-17', [1, 2, 3, 4, 5, 6], [9]),
      draw('ssq', '2026080', '2026-08-20', [2, 3, 4, 5, 6, 7], [10]),
    ]);
  });

  it('按 draw_date 倒序返回最近 N 期', async () => {
    const rows = await getLatestDraws('ssq', 1, getTestPool());
    expect(rows).toHaveLength(1);
    expect(rows[0]!.issue).toBe('2026080');
    expect(rows[0]!.numbersMain).toEqual([2, 3, 4, 5, 6, 7]);
    expect(rows[0]!.numbersSpecial).toEqual([10]);
  });

  it('未知彩种 → 报错并列出可选值', async () => {
    await expect(getLatestDraws('nope', 1, getTestPool())).rejects.toThrow(/未知彩种/);
  });

  it('默认只返回现行分片；显式要 legacy 才给旧数据', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'dlt', name: '超级大乐透', source: 'sporttery' });
    await upsertDraws([
      draw('dlt', '13001', '2013-06-01', [1, 2, 3, 4, 5], [6, 7]),
      draw('dlt', '15001', '2015-06-01', [2, 3, 4, 5, 6], [7, 8]),
    ]);

    const current = await getLatestDraws('dlt', 10, pool);
    expect(current).toHaveLength(1);
    expect(current[0]!.issue).toBe('15001');
    expect(current[0]!.shard).toBe('current');

    const legacy = await getLatestDraws('dlt', 10, pool, 'legacy');
    expect(legacy).toHaveLength(1);
    expect(legacy[0]!.issue).toBe('13001');
    expect(legacy[0]!.shard).toBe('legacy');

    const all = await getLatestDraws('dlt', 10, pool, 'all');
    expect(all).toHaveLength(2);
  });

  it('频次统计只看现行分片（旧数据不进统计）', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'dlt', name: '超级大乐透', source: 'sporttery' });
    await upsertDraws([
      // 旧数据：主号全是 1（若被计入，1 号会变成热号）
      draw('dlt', '13001', '2013-06-01', [1, 1, 1, 1, 1], [6, 7]),
      draw('dlt', '15001', '2015-06-01', [2, 3, 4, 5, 6], [7, 8]),
    ]);

    const r = await analyzeFrequency('dlt', 100, pool);
    expect(r.window).toBe(1);
    expect(r.frequency.find((f) => f.num === 1)!.count).toBe(0);
  });

  it('getDraw 返回奖级与中奖地区', async () => {
    const d = await getDraw('ssq', '2026080', getTestPool());
    expect(d.issue).toBe('2026080');
    expect(d.prizeTiers).toHaveLength(1);
    expect(d.prizeTiers[0]).toMatchObject({ tierKey: 'first', winnerCount: 1 });
    expect(d.winnerRegions).toEqual([{ region: '北京', betCount: 1 }]);
  });

  it('期号不存在 → 报错并提示查询方式', async () => {
    await expect(getDraw('ssq', '1999001', getTestPool())).rejects.toThrow(/未找到/);
  });
});

describe('lottery_analyze_frequency', () => {
  it('统计频次并给出热号冷号', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: '3d', name: '福彩3D', source: 'cwl' });
    await upsertDraws([
      draw('3d', '2026078', '2026-08-16', [1, 1, 1]),
      draw('3d', '2026079', '2026-08-17', [1, 1, 2]),
      draw('3d', '2026080', '2026-08-18', [1, 2, 3]),
    ]);
    const r = await analyzeFrequency('3d', 100, pool);
    expect(r.window).toBe(3);
    expect(r.hot[0]).toMatchObject({ num: 1, count: 6 });
    expect(r.cold.some((c) => c.num === 3)).toBe(true);
    expect(r.frequency).toHaveLength(10);
  });
});

describe('lottery_trigger_collection', () => {
  it('指定彩种 → 返回任务句柄（带 manual 触发标记）', async () => {
    const r = await triggerCollection(['ssq']);
    expect(r.started).toEqual([
      { gameCode: 'ssq', jobUuid: 'job-ssq', logPath: 'data/raw/ssq/.log/x.log' },
    ]);
    expect(r.skipped).toEqual([]);
    const runner = await import('../../src/lib/jobs/runner');
    const calls = (runner.spawnCollect as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0]![0]).toMatchObject({ gameCode: 'ssq', trigger: 'manual', triggerUserId: null });
  });

  it('缺省 → 全部彩种各起一个任务', async () => {
    const r = await triggerCollection();
    expect(r.started.length).toBe(8);
    expect(r.started.map((s) => s.gameCode)).toContain('ssq');
    expect(r.started.map((s) => s.gameCode)).toContain('kl8');
  });

  it('未知彩种 → 报错', async () => {
    await expect(triggerCollection(['nope'])).rejects.toThrow(/未知彩种/);
  });
});

describe('lottery_get_jobs', () => {
  it('返回最近任务状态', async () => {
    await insertJob({
      jobUuid: 'j1', gameCode: 'ssq', scope: 'all', batchId: 'b1',
      status: 'done', triggerUserId: null, finishedAt: null,
      pid: 1, logPath: 'x.log', exitCode: null, error: null, options: {},
    });
    const jobs = await getJobs(10);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ jobUuid: 'j1', gameCode: 'ssq', status: 'done' });
  });
});

describe('lottery_send_wecom_notification', () => {
  it('推给订阅 manual 的频道', async () => {
    await writeSetting(getTestPool(), 'notify', {
      channels: [{
        id: 'ch1', name: '群1', webhookUrl: 'https://qyapi.weixin.qq.com/send?key=1',
        enabled: true, events: ['manual'],
      }],
    });
    const r = await sendWecomNotification('标题', '内容');
    expect(r.sent).toBe(1);
    expect(r.failed).toBe(0);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('无频道 → sent=0 并给出配置提示', async () => {
    const r = await sendWecomNotification('标题', '内容');
    expect(r.sent).toBe(0);
    expect(r.hint).toContain('管理后台');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
