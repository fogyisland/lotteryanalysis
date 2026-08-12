import { describe, it, expect } from 'vitest';
import { openDb } from '../../src/lib/db/client.js';
import { upsertGame, upsertDraws } from '../../src/lib/db/upsert.js';
import type { NormalizedDraw } from '../../src/lib/sources/types.js';

const fixture: NormalizedDraw = {
  gameCode: 'ssq',
  issue: '2026001',
  drawDate: '2026-01-01',
  numbersMain: ['01','02','03','04','05','06'],
  numbersSpecial: ['07'],
  salesAmount: null, poolAmount: null,
  prizeTiers: [], winnerRegions: [],
  sourceRef: 'data/raw/ssq/1.json',
};

describe('schema 002: jobs 表 + draws.batch_id', () => {
  it('jobs 表存在且含必要列', () => {
    const db = openDb(':memory:');
    const cols = db.prepare(`PRAGMA table_info(jobs)`).all() as { name: string }[];
    const names = cols.map(c => c.name);
    expect(names).toEqual(expect.arrayContaining([
      'job_uuid','game_code','scope','batch_id','status',
      'trigger_user_id','started_at','finished_at','pid','log_path',
      'exit_code','error','options',
    ]));
    db.close();
  });

  it('draws.batch_id 列存在且默认 NULL', () => {
    const db = openDb(':memory:');
    type Col = { name: string; dflt_value: string | null; notnull: number };
    const cols = db.prepare(`PRAGMA table_info(draws)`).all() as Col[];
    const c = cols.find(col => col.name === 'batch_id');
    expect(c).toBeDefined();
    expect(c!.dflt_value).toBeNull();
    expect(c!.notnull).toBe(0);
    db.close();
  });

  it('已存在的旧库（无 batch_id）启机时被加上 batch_id 列', () => {
    // 模拟 legacy 库：先 exec 不带 batch_id 的旧 SCHEMA，再 openDb
    const db = openDb(':memory:');
    db.exec(`DROP TABLE draws`);
    db.exec(`
      CREATE TABLE draws (
        game_code TEXT NOT NULL,
        issue TEXT NOT NULL,
        draw_date TEXT NOT NULL,
        numbers_main TEXT NOT NULL,
        numbers_special TEXT NOT NULL DEFAULT '[]',
        sales_amount INTEGER, pool_amount INTEGER,
        source_ref TEXT, fetched_at TEXT NOT NULL,
        PRIMARY KEY (game_code, issue)
      );
    `);
    // 此时 close，重新 open 触发 applyMigrations
    db.close();
    const db2 = openDb(':memory:');
    const cols = db2.prepare(`PRAGMA table_info(draws)`).all() as { name: string }[];
    expect(cols.map(c => c.name)).toContain('batch_id');
    db2.close();
  });

  it('upsertDraws 第三个参数 batchId 写入每行', () => {
    const db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
    upsertDraws(db, [fixture, { ...fixture, issue: '2026002' }], 'batch-abc');
    const rows = db.prepare(
      `SELECT issue, batch_id FROM draws ORDER BY issue`
    ).all() as { issue: string; batch_id: string }[];
    expect(rows).toEqual([
      { issue: '2026001', batch_id: 'batch-abc' },
      { issue: '2026002', batch_id: 'batch-abc' },
    ]);
    db.close();
  });

  it('upsertDraws 不传 batchId 时 batch_id 为 NULL', () => {
    const db = openDb(':memory:');
    upsertGame(db, { code: 'ssq', name: '双色球', source: 'cwl' });
    upsertDraws(db, [fixture]);
    const row = db.prepare(`SELECT batch_id FROM draws`).get() as { batch_id: string | null };
    expect(row.batch_id).toBeNull();
    db.close();
  });
});