import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { SCHEMA } from './schema.js';

export type Db = Database.Database;

export const DEFAULT_DB_PATH = 'data/lottery.db';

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
  return db;
}
