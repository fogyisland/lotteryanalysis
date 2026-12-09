// 数据库种子数据：8 个彩种 + 默认设置。
// 幂等：INSERT IGNORE 不会覆盖已有数据（采集后 games.source 会变成真实数据源，
// 用户改过的设置也不会被默认值冲掉）。
//
// 调用时机：
//   1. 初始化向导创建管理员后（app/setup/actions.ts）
//   2. 后台采集控制页发现 games 表为空时自愈（app/admin/(authed)/page.tsx）
//   3. 手动 `npm run seed`

import type { Db } from './client';
import { GAMES } from '../../../app/lib/games';
import { SOURCES } from '../sources/registry';
import { DEFAULTS } from '../settings';

export interface SeedResult {
  gamesInserted: number;
  settingsInserted: number;
}

/** 写入 8 个彩种；source 取该彩种注册的第一个数据源。 */
export async function seedGames(db: Db): Promise<number> {
  const sourceByCode = new Map<string, string>();
  for (const s of SOURCES) {
    if (!sourceByCode.has(s.code)) sourceByCode.set(s.code, s.source);
  }

  let inserted = 0;
  for (const game of GAMES) {
    const [info] = await db.query(
      'INSERT IGNORE INTO games (code, name, source) VALUES (?, ?, ?)',
      [game.code, game.name, sourceByCode.get(game.code) ?? 'manual'],
    );
    if ((info as { affectedRows?: number }).affectedRows) inserted++;
  }
  return inserted;
}

/** 写入默认设置（跳过 last_triggered_date / last_backup_date 这类运行状态键）。 */
export async function seedSettings(db: Db): Promise<number> {
  let inserted = 0;
  for (const [key, value] of Object.entries(DEFAULTS)) {
    if (key === 'last_triggered_date' || key === 'last_backup_date') continue;
    const [info] = await db.query(
      'INSERT IGNORE INTO settings(`key`, value) VALUES(?, ?)',
      [key, JSON.stringify(value)],
    );
    if ((info as { affectedRows?: number }).affectedRows) inserted++;
  }
  return inserted;
}

/** 完整种子：彩种 + 默认设置。可重复调用。 */
export async function seedDatabase(db: Db): Promise<SeedResult> {
  const [gamesInserted, settingsInserted] = await Promise.all([
    seedGames(db),
    seedSettings(db),
  ]);
  return { gamesInserted, settingsInserted };
}
