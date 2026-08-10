import { describe, it, expect } from 'vitest';
import { openDb } from '../src/lib/db/client.js';
import { upsertGame, upsertDraws, countDraws, backfillFirstIssueDate } from '../src/lib/db/upsert.js';
import type { NormalizedDraw } from '../src/lib/sources/types.js';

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

function setup() {
  const db = openDb(':memory:');
  upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
  return db;
}

describe('upsertDraws', () => {
  it('写入一期并能完整读回', () => {
    const db = setup();
    upsertDraws(db, [draw()]);

    const row = db.prepare('SELECT * FROM draws WHERE game_code=? AND issue=?').get('ssq', '2026091') as any;
    expect(row.draw_date).toBe('2026-08-09');
    expect(JSON.parse(row.numbers_main)).toEqual(['02', '13', '14', '16', '20', '24']);
    expect(JSON.parse(row.numbers_special)).toEqual(['05']);
    expect(row.sales_amount).toBe(36736227400);

    const tiers = db.prepare('SELECT * FROM prize_tiers WHERE issue=? ORDER BY tier_order').all('2026091') as any[];
    expect(tiers).toHaveLength(2);
    expect(tiers[0].tier_key).toBe('1');
    expect(tiers[0].tier_label).toBe('一等奖');

    const regions = db.prepare('SELECT * FROM winner_regions WHERE issue=? ORDER BY region').all('2026091') as any[];
    expect(regions.map((r) => r.region)).toEqual(['广东', '湖南']);
  });

  it('重复写入同一批数据不产生任何变化', () => {
    const db = setup();
    const batch = [draw(), draw({ issue: '2026090', drawDate: '2026-08-06' })];

    upsertDraws(db, batch);
    const snapshot = () => ({
      draws: db.prepare('SELECT game_code,issue,draw_date,numbers_main,numbers_special,sales_amount,pool_amount FROM draws ORDER BY issue').all(),
      tiers: db.prepare('SELECT * FROM prize_tiers ORDER BY issue,tier_order').all(),
      regions: db.prepare('SELECT * FROM winner_regions ORDER BY issue,region').all(),
    });
    const before = snapshot();

    upsertDraws(db, batch);
    expect(snapshot()).toEqual(before);
    expect(countDraws(db, 'ssq')).toBe(2);
  });

  it('官方事后订正数据时覆盖旧值', () => {
    const db = setup();
    upsertDraws(db, [draw({ poolAmount: 100 })]);
    upsertDraws(db, [draw({ poolAmount: 999 })]);

    const row = db.prepare('SELECT pool_amount FROM draws WHERE issue=?').get('2026091') as any;
    expect(row.pool_amount).toBe(999);
    expect(countDraws(db, 'ssq')).toBe(1);
  });

  it('奖级减少时清除残留的旧奖级行', () => {
    const db = setup();
    upsertDraws(db, [draw()]);
    expect(db.prepare('SELECT count(*) c FROM prize_tiers').get() as any).toEqual({ c: 2 });

    upsertDraws(db, [draw({
      prizeTiers: [
        { tierKey: '1', tierLabel: '一等奖', tierOrder: 0, winnerCount: 4, prizePerBet: 1000000000, totalPrize: null },
      ],
    })]);
    expect(db.prepare('SELECT count(*) c FROM prize_tiers').get() as any).toEqual({ c: 1 });
  });

  it('中奖地区为空时不写入任何行', () => {
    const db = setup();
    upsertDraws(db, [draw({ winnerRegions: [] })]);
    expect(db.prepare('SELECT count(*) c FROM winner_regions').get() as any).toEqual({ c: 0 });
  });

  it('零注中奖的奖级正常写入且为 0', () => {
    const db = setup();
    upsertDraws(db, [draw({
      prizeTiers: [
        { tierKey: '1', tierLabel: '一等奖', tierOrder: 0, winnerCount: 0, prizePerBet: 0, totalPrize: null },
      ],
    })]);
    const row = db.prepare('SELECT winner_count FROM prize_tiers').get() as any;
    expect(row.winner_count).toBe(0);
  });
});

describe('backfillFirstIssueDate', () => {
  it('取该彩种最早的开奖日期回填到 games', () => {
    const db = setup();
    upsertDraws(db, [
      draw({ issue: '2026091', drawDate: '2026-08-09' }),
      draw({ issue: '2003001', drawDate: '2003-02-23' }),
    ]);
    backfillFirstIssueDate(db, 'ssq');

    const row = db.prepare('SELECT first_issue_date FROM games WHERE code=?').get('ssq') as any;
    expect(row.first_issue_date).toBe('2003-02-23');
  });
});

describe('upsertGame — 两源叠加', () => {
  it('同一彩种被多个源覆盖时，source 字段以逗号拼接', () => {
    const db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'zhcw' });
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });

    const row = db.prepare('SELECT source FROM games WHERE code=?').get('ssq') as any;
    expect(row.source).toBe('zhcw,cwl');
  });

  it('同一源重复注册不会重复拼接到 source', () => {
    const db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'zhcw' });
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'zhcw' });

    const row = db.prepare('SELECT source FROM games WHERE code=?').get('ssq') as any;
    expect(row.source).toBe('zhcw');
  });
});
