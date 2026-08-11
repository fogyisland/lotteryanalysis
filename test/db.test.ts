import { describe, it, expect, afterEach } from 'vitest';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/lib/db/client.js';
import type { Db } from '../src/lib/db/client.js';
import { upsertGame, upsertDraws, countDraws, backfillFirstIssueDate } from '../src/lib/db/upsert.js';
import type { NormalizedDraw } from '../src/lib/sources/types.js';

describe('openDb', () => {
  let db: Db | null = null;
  let tmpDir: string | null = null;

  afterEach(() => {
    db?.close();
    db = null;
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = null;
    }
  });

  it(':memory: 创建内存库并初始化 4 张表', () => {
    db = openDb(':memory:');
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
    ).all() as { name: string }[];
    const names = tables.map((t) => t.name);
    expect(names).toContain('games');
    expect(names).toContain('draws');
    expect(names).toContain('prize_tiers');
    expect(names).toContain('winner_regions');
  });

  it(':memory: 也会启用 foreign_keys', () => {
    db = openDb(':memory:');
    // brief 期望 'wal'，但 :memory: 在 SQLite 下始终返回 'memory'（审计 D1）；
    // 所以只断言 foreign_keys 这条对 :memory: 也生效的字段。
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('文件型 DB 上 journal_mode = wal', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'lottery-db-'));
    const path = join(tmpDir, 'test.db');
    db = openDb(path);
    const journal = db.pragma('journal_mode') as { journal_mode: string }[];
    expect(journal[0]!.journal_mode).toBe('wal');
  });

  it('prize_tiers 主键约束生效：同 (game,issue,tier) 重复插入抛错', () => {
    db = openDb(':memory:');
    db.exec(`
      INSERT INTO games(code, name, source) VALUES('ssq','双色球','cwl');
      INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
        VALUES('ssq','2024001','2024-01-01','["01"]','["02"]','2024-01-01T00:00:00Z');
      INSERT INTO prize_tiers(game_code, issue, tier_key, tier_label, tier_order, winner_count)
        VALUES('ssq','2024001','1','一等奖',0,1);
    `);
    expect(() => {
      db!.exec(`
        INSERT INTO prize_tiers(game_code, issue, tier_key, tier_label, tier_order, winner_count)
          VALUES('ssq','2024001','1','一等奖',0,1);
      `);
    }).toThrow();
  });

  it('draws 外键级联：删 draws → prize_tiers 自动删', () => {
    db = openDb(':memory:');
    db.exec(`
      INSERT INTO games(code, name, source) VALUES('ssq','双色球','cwl');
      INSERT INTO draws(game_code, issue, draw_date, numbers_main, numbers_special, fetched_at)
        VALUES('ssq','2024001','2024-01-01','["01"]','["02"]','2024-01-01T00:00:00Z');
      INSERT INTO prize_tiers(game_code, issue, tier_key, tier_label, tier_order, winner_count)
        VALUES('ssq','2024001','1','一等奖',0,1);
      INSERT INTO winner_regions(game_code, issue, region, bet_count)
        VALUES('ssq','2024001','湖南',1);
    `);
    const wcntBefore = db.prepare('SELECT count(*) AS c FROM winner_regions').get() as { c: number };
    expect(wcntBefore.c).toBe(1);
    db.prepare('DELETE FROM draws WHERE game_code=?').run('ssq');
    const cnt = db.prepare('SELECT count(*) AS c FROM prize_tiers').get() as { c: number };
    expect(cnt.c).toBe(0);

    const wcnt = db.prepare('SELECT count(*) AS c FROM winner_regions').get() as { c: number };
    expect(wcnt.c).toBe(0);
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
