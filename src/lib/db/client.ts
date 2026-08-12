import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { SCHEMA, SCHEMA_POST_MIGRATION } from './schema';

export type Db = Database.Database;

export const DEFAULT_DB_PATH = 'data/lottery.db';

/**
 * 幂等迁移：处理 SCHEMA 字符串里写不下的 ALTER TABLE（SQLite 不支持
 * `ADD COLUMN IF NOT EXISTS`），用 PRAGMA table_info 检查列存在性后追加。
 * 当前只迁一批：draws.batch_id。
 */
function applyMigrations(db: Db): void {
  const cols = db.prepare(`PRAGMA table_info(draws)`).all() as { name: string }[];
  if (!cols.some(c => c.name === 'batch_id')) {
    db.exec(`ALTER TABLE draws ADD COLUMN batch_id TEXT`);
  }
}

export function openDb(path: string = DEFAULT_DB_PATH): Db {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }

  const db = new Database(path);

  // 外键用于保证 prize_tiers / winner_regions 不会孤立于 draws 之外，
  // better-sqlite3 默认关闭，必须显式开启才生效
  db.pragma('foreign_keys = ON');
  // 全量重拉会在单个事务里写入上万行，WAL 显著降低写放大
  db.pragma('journal_mode = WAL');

  db.exec(SCHEMA);
  applyMigrations(db);
  db.exec(SCHEMA_POST_MIGRATION);
  return db;
}
