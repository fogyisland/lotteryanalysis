import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

  describe('已存在的旧库（无 batch_id）', () => {
    let tmp: string;
    let dbPath: string;

    beforeEach(() => {
      tmp = mkdtempSync(join(tmpdir(), 'legacy-db-'));
      dbPath = join(tmp, 'legacy.db');
      // 用裸 Database 建 legacy 状态：不能走 openDb（它会跑 SCHEMA + applyMigrations）。
      // 落到真实文件，状态才能跨 close()/open() 存活——:memory: 每个连接是独立的库。
      const legacy = new Database(dbPath);
      legacy.exec(`
        CREATE TABLE games (
          code             TEXT PRIMARY KEY,
          name             TEXT NOT NULL,
          source           TEXT NOT NULL,
          first_issue_date TEXT
        );
        CREATE TABLE draws (
          game_code TEXT NOT NULL REFERENCES games(code),
          issue TEXT NOT NULL,
          draw_date TEXT NOT NULL,
          numbers_main TEXT NOT NULL,
          numbers_special TEXT NOT NULL DEFAULT '[]',
          sales_amount INTEGER, pool_amount INTEGER,
          source_ref TEXT, fetched_at TEXT NOT NULL,
          PRIMARY KEY (game_code, issue)
        );
      `);
      legacy.close();
    });

    afterEach(() => {
      rmSync(tmp, { recursive: true, force: true });
    });

    it('启机时 openDb 不抛错并给 draws 加上 batch_id 列', () => {
      // 前置断言：确认 fixture 真的是 legacy 状态（没有 batch_id）
      const before = new Database(dbPath);
      const beforeCols = before.prepare(`PRAGMA table_info(draws)`).all() as { name: string }[];
      expect(beforeCols.map(c => c.name)).not.toContain('batch_id');
      before.close();

      const db = openDb(dbPath);
      const cols = db.prepare(`PRAGMA table_info(draws)`).all() as { name: string }[];
      expect(cols.map(c => c.name)).toContain('batch_id');
      db.close();
    });

    it('迁移后 idx_draws_batch 索引存在', () => {
      const db = openDb(dbPath);
      const idx = db.prepare(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_draws_batch'`
      ).get() as { name: string } | undefined;
      expect(idx).toBeDefined();
      db.close();
    });

    it('openDb 幂等：第二次打开旧库不重复 ALTER', () => {
      openDb(dbPath).close();
      const db = openDb(dbPath);
      const cols = db.prepare(`PRAGMA table_info(draws)`).all() as { name: string }[];
      expect(cols.filter(c => c.name === 'batch_id')).toHaveLength(1);
      db.close();
    });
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