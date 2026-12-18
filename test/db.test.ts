import './_lib/mock-client.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getTestPool } from './setup.js';
import { truncateAllTables } from './_lib/truncate.js';
import { upsertGame, upsertDraws, countDraws, backfillFirstIssueDate } from '../src/lib/db/upsert.js';
import type { NormalizedDraw } from '../src/lib/sources/types.js';

beforeEach(async () => {
  await truncateAllTables(getTestPool());
});

describe('schema 与外键', () => {
  it('test schema 含全部基础表（含登录记录与审计）', async () => {
    const pool = getTestPool();
    const [tables] = await pool.query(
      `SELECT TABLE_NAME AS name FROM information_schema.tables
       WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME`,
    ) as [Array<{ name: string }>, unknown];
    const names = tables.map((t) => t.name);
    expect(names).toContain('games');
    expect(names).toContain('draws');
    expect(names).toContain('prize_tiers');
    expect(names).toContain('winner_regions');
    expect(names).toContain('jobs');
    expect(names).toContain('settings');
    expect(names).toContain('users');
    expect(names).toContain('login_attempts');
    expect(names).toContain('audit_log');
  });

  it('prize_tiers 主键约束生效：同 (game,issue,tier) 重复插入抛错', async () => {
    const pool = getTestPool();
    await pool.query(
      `INSERT INTO games(code, name, source) VALUES('ssq','双色球','cwl')`,
    );
    await pool.query(
      `INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
       VALUES('ssq','2024001','2024-01-01','["01"]','["02"]','2024-01-01T00:00:00Z')`,
    );
    await pool.query(
      `INSERT INTO prize_tiers(game_code, issue, tier_key, tier_label, tier_order, winner_count)
       VALUES('ssq','2024001','1','一等奖',0,1)`,
    );
    await expect(pool.query(
      `INSERT INTO prize_tiers(game_code, issue, tier_key, tier_label, tier_order, winner_count)
       VALUES('ssq','2024001','1','一等奖',0,1)`,
    )).rejects.toThrow();
  });

  it('draws 外键级联：删 draws → prize_tiers 自动删', async () => {
    const pool = getTestPool();
    await pool.query(
      `INSERT INTO games(code, name, source) VALUES('ssq','双色球','cwl')`,
    );
    await pool.query(
      `INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
       VALUES('ssq','2024001','2024-01-01','["01"]','["02"]','2024-01-01T00:00:00Z')`,
    );
    await pool.query(
      `INSERT INTO prize_tiers(game_code, issue, tier_key, tier_label, tier_order, winner_count)
       VALUES('ssq','2024001','1','一等奖',0,1)`,
    );
    await pool.query(
      `INSERT INTO winner_regions(game_code, issue, region, bet_count)
       VALUES('ssq','2024001','湖南',1)`,
    );
    const [before] = await pool.query(
      `SELECT count(*) AS c FROM winner_regions`,
    ) as [Array<{ c: number }>, unknown];
    expect(before[0]!.c).toBe(1);

    await pool.query(`DELETE FROM draws WHERE game_code=?`, ['ssq']);

    const [tiers] = await pool.query(
      `SELECT count(*) AS c FROM prize_tiers`,
    ) as [Array<{ c: number }>, unknown];
    expect(tiers[0]!.c).toBe(0);

    const [regions] = await pool.query(
      `SELECT count(*) AS c FROM winner_regions`,
    ) as [Array<{ c: number }>, unknown];
    expect(regions[0]!.c).toBe(0);
  });
});

function draw(overrides: Partial<NormalizedDraw> = {}): NormalizedDraw {
  return {
    gameCode: 'ssq',
    issue: '2026091',
    drawDate: '2026-08-09',
    numbersMain: ['02', '13', '14', '16', '20', '24'],
    numbersSpecial: ['05'],
    salesAmount: 36736227400,
    poolAmount: 58323568200,
    prizeTiers: [
      { tierKey: '1', tierLabel: '一等奖', tierOrder: 0, winnerCount: 4, prizePerBet: 1000000000, totalPrize: null },
      { tierKey: '2', tierLabel: '二等奖', tierOrder: 1, winnerCount: 79, prizePerBet: 32870900, totalPrize: null },
    ],
    winnerRegions: [
      { region: '湖南', betCount: 1 },
      { region: '广东', betCount: 1 },
    ],
    sourceRef: 'data/raw/ssq/1.json',
    ...overrides,
  };
}

async function setup() {
  const pool = getTestPool();
  await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
  return pool;
}

describe('upsertDraws', () => {
  it('写入一期并能完整读回', async () => {
    const pool = await setup();
    await upsertDraws([draw()]);

    const [rows] = await pool.query(
      `SELECT * FROM draws WHERE game_code=? AND issue=?`,
      ['ssq', '2026091'],
    ) as [Array<Record<string, unknown>>, unknown];
    const row = rows[0]!;
    expect(row.draw_date).toBe('2026-08-09');
    expect(JSON.parse(row.numbers_main as string)).toEqual(['02', '13', '14', '16', '20', '24']);
    expect(JSON.parse(row.numbers_special as string)).toEqual(['05']);
    expect(Number(row.sales_amount)).toBe(36736227400);

    const [tiers] = await pool.query(
      `SELECT * FROM prize_tiers WHERE issue=? ORDER BY tier_order`,
      ['2026091'],
    ) as [Array<Record<string, unknown>>, unknown];
    expect(tiers).toHaveLength(2);
    expect(tiers[0]!.tier_key).toBe('1');
    expect(tiers[0]!.tier_label).toBe('一等奖');

    const [regions] = await pool.query(
      `SELECT * FROM winner_regions WHERE issue=? ORDER BY region`,
      ['2026091'],
    ) as [Array<Record<string, unknown>>, unknown];
    expect(regions.map((r) => r.region)).toEqual(['广东', '湖南']);
  });

  it('重复写入同一批数据不产生任何变化', async () => {
    const pool = await setup();
    const batch = [draw(), draw({ issue: '2026090', drawDate: '2026-08-06' })];

    await upsertDraws(batch);
    const snapshot = async () => ({
      draws: (await pool.query(
        `SELECT game_code,issue,draw_date,numbers_main,numbers_special,sales_amount,pool_amount FROM draws ORDER BY issue`,
      ) as [unknown[], unknown])[0],
      tiers: (await pool.query(
        `SELECT * FROM prize_tiers ORDER BY issue,tier_order`,
      ) as [unknown[], unknown])[0],
      regions: (await pool.query(
        `SELECT * FROM winner_regions ORDER BY issue,region`,
      ) as [unknown[], unknown])[0],
    });
    const before = await snapshot();

    await upsertDraws(batch);
    expect(await snapshot()).toEqual(before);
    expect(await countDraws(pool, 'ssq')).toBe(2);
  });

  it('官方事后订正数据时覆盖旧值', async () => {
    const pool = await setup();
    await upsertDraws([draw({ poolAmount: 100 })]);
    await upsertDraws([draw({ poolAmount: 999 })]);

    const [rows] = await pool.query(
      `SELECT pool_amount FROM draws WHERE issue=?`,
      ['2026091'],
    ) as [Array<{ pool_amount: number }>, unknown];
    expect(rows[0]!.pool_amount).toBe(999);
    expect(await countDraws(pool, 'ssq')).toBe(1);
  });

  it('奖级减少时清除残留的旧奖级行', async () => {
    const pool = await setup();
    await upsertDraws([draw()]);
    const [c1] = await pool.query(`SELECT count(*) c FROM prize_tiers`) as [Array<{ c: number }>, unknown];
    expect(c1[0]!.c).toBe(2);

    await upsertDraws([draw({
      prizeTiers: [
        { tierKey: '1', tierLabel: '一等奖', tierOrder: 0, winnerCount: 4, prizePerBet: 1000000000, totalPrize: null },
      ],
    })]);
    const [c2] = await pool.query(`SELECT count(*) c FROM prize_tiers`) as [Array<{ c: number }>, unknown];
    expect(c2[0]!.c).toBe(1);
  });

  it('中奖地区为空时不写入任何行', async () => {
    const pool = await setup();
    await upsertDraws([draw({ winnerRegions: [] })]);
    const [c] = await pool.query(`SELECT count(*) c FROM winner_regions`) as [Array<{ c: number }>, unknown];
    expect(c[0]!.c).toBe(0);
  });

  it('零注中奖的奖级正常写入且为 0', async () => {
    const pool = await setup();
    await upsertDraws([draw({
      prizeTiers: [
        { tierKey: '1', tierLabel: '一等奖', tierOrder: 0, winnerCount: 0, prizePerBet: 0, totalPrize: null },
      ],
    })]);
    const [rows] = await pool.query(`SELECT winner_count FROM prize_tiers`) as [Array<{ winner_count: number }>, unknown];
    expect(rows[0]!.winner_count).toBe(0);
  });
});

describe('upsertDraws — 批量写入', () => {
  it('同一 (game, issue) 在一批里出现两次：后一条生效', async () => {
    const pool = await setup();
    await upsertDraws([
      draw({
        poolAmount: 100,
        prizeTiers: [
          { tierKey: '1', tierLabel: '一等奖', tierOrder: 0, winnerCount: 1, prizePerBet: 1, totalPrize: null },
        ],
      }),
      draw({
        poolAmount: 999,
        prizeTiers: [
          { tierKey: '2', tierLabel: '二等奖', tierOrder: 1, winnerCount: 2, prizePerBet: 2, totalPrize: null },
        ],
      }),
    ]);

    const [rows] = await pool.query(
      `SELECT pool_amount FROM draws WHERE issue=?`,
      ['2026091'],
    ) as [Array<{ pool_amount: number }>, unknown];
    expect(rows[0]!.pool_amount).toBe(999);

    // 子表「先删后插」：最终只剩后一条的奖级（不会两份都留下来）
    const [tiers] = await pool.query(
      `SELECT tier_key FROM prize_tiers WHERE issue=? ORDER BY tier_order`,
      ['2026091'],
    ) as [Array<{ tier_key: string }>, unknown];
    expect(tiers.map((t) => t.tier_key)).toEqual(['2']);

    const [regions] = await pool.query(
      `SELECT count(*) AS c FROM winner_regions WHERE issue=?`,
      ['2026091'],
    ) as [Array<{ c: number }>, unknown];
    expect(Number(regions[0]!.c)).toBe(2);
  });

  it('超过一批（> 200 期）也能全部写入，子表不丢行', async () => {
    const pool = await setup();
    const many = Array.from({ length: 250 }, (_, index) => draw({
      issue: `2026${String(index).padStart(3, '0')}`,
    }));
    await upsertDraws(many, 'batch-big');

    expect(await countDraws(pool, 'ssq')).toBe(250);
    const [batched] = await pool.query(
      `SELECT count(*) AS c FROM draws WHERE batch_id='batch-big'`,
    ) as [Array<{ c: number }>, unknown];
    expect(Number(batched[0]!.c)).toBe(250);

    const [tiers] = await pool.query(`SELECT count(*) AS c FROM prize_tiers`) as [Array<{ c: number }>, unknown];
    expect(Number(tiers[0]!.c)).toBe(250 * 2);
    const [regions] = await pool.query(`SELECT count(*) AS c FROM winner_regions`) as [Array<{ c: number }>, unknown];
    expect(Number(regions[0]!.c)).toBe(250 * 2);
  });

  it('空数组直接返回（不开事务、不报错）', async () => {
    await expect(upsertDraws([])).resolves.toBeUndefined();
  });
});

describe('backfillFirstIssueDate', () => {
  it('取该彩种最早的开奖日期回填到 games', async () => {
    const pool = await setup();
    await upsertDraws([
      draw({ issue: '2026091', drawDate: '2026-08-09' }),
      draw({ issue: '2003001', drawDate: '2003-02-23' }),
    ]);
    await backfillFirstIssueDate(pool, 'ssq');

    const [rows] = await pool.query(
      `SELECT first_issue_date FROM games WHERE code=?`,
      ['ssq'],
    ) as [Array<{ first_issue_date: string }>, unknown];
    expect(rows[0]!.first_issue_date).toBe('2003-02-23');
  });
});

describe('upsertGame — 两源叠加', () => {
  it('同一彩种被多个源覆盖时，source 字段以逗号拼接', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'zhcw' });
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });

    const [rows] = await pool.query(
      `SELECT source FROM games WHERE code=?`,
      ['ssq'],
    ) as [Array<{ source: string }>, unknown];
    expect(rows[0]!.source).toBe('zhcw,cwl');
  });

  it('同一源重复注册不会重复拼接到 source', async () => {
    const pool = getTestPool();
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'zhcw' });
    await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'zhcw' });

    const [rows] = await pool.query(
      `SELECT source FROM games WHERE code=?`,
      ['ssq'],
    ) as [Array<{ source: string }>, unknown];
    expect(rows[0]!.source).toBe('zhcw');
  });

  it('两个来源交替写入时不会重复累积（历史遗留的 source 膨胀）', async () => {
    const pool = getTestPool();
    // 旧实现无条件 CONCAT，ssq 的 source 会变成
    // 'zhcw,cwl,zhcw,cwl,zhcw,cwl,zhcw,cwl'。
    for (let i = 0; i < 4; i++) {
      await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'zhcw' });
      await upsertGame(pool, { code: 'ssq', name: '双色球', source: 'cwl' });
    }

    const [rows] = await pool.query(
      `SELECT source FROM games WHERE code=?`,
      ['ssq'],
    ) as [Array<{ source: string }>, unknown];
    expect(rows[0]!.source).toBe('zhcw,cwl');
  });
});