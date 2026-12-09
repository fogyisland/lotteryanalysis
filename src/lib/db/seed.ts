// src/lib/db/seed.ts
//
// 数据库种子数据：彩种玩法元数据 + 默认设置。
//
// 幂等：
//   - 彩种行的静态元数据（名称/机构/号码范围/特别号/规则区间）以彩票目录为准，
//     每次播种刷新；
//   - games.source（采集后的真实来源）与 first_issue_date 不覆盖；
//   - 设置用 INSERT IGNORE，只补齐缺失的键，用户改过的值保留。
//
// 调用时机：
//   1. 进程启动时（src/instrumentation.ts）—— 补齐代码新增的彩种/设置键
//   2. 初始化向导创建管理员后（app/setup/actions.ts）
//   3. 后台采集控制页发现 games 表为空时自愈（app/admin/(authed)/page.tsx）
//   4. 手动 `npm run seed`
//
// 「彩票域」静态数据（彩种名称、机构、号码范围、特别号规则、组合规则区间、
// 采集数据源）全部来自 src/lib/lottery/catalog.ts，这里只负责落库。

import type { Db } from './client';
import { CATALOG, type LotteryGameDefinition } from '../lottery/catalog';
import { DEFAULTS } from '../settings';

export interface SeedResult {
  gamesInserted: number;
  settingsInserted: number;
  /** 被去重修正的 games.source 行数（历史遗留的重复拼接）。 */
  sourcesNormalized: number;
}

/**
 * 彩种行的全部列值，顺序与 seedGames 的 INSERT 占位符一一对应。
 */
function gameRowValues(def: LotteryGameDefinition): unknown[] {
  return [
    def.code,
    def.name,
    def.sources.join(','),
    def.category,
    def.mainCount,
    def.mainMin,
    def.mainMax,
    def.special ? 1 : 0,
    def.special?.min ?? null,
    def.special?.max ?? null,
    def.special?.count ?? null,
    def.special?.label ?? null,
    def.ruleRanges ? JSON.stringify(def.ruleRanges) : null,
  ];
}

/**
 * 写入 8 个彩种。
 *
 * - 新增：插入完整的一行（含玩法元数据）。
 * - 已存在：只刷新「静态元数据」列（名称、机构、号码范围、特别号、规则区间），
 *   这些列的唯一来源是彩种目录；**不覆盖 source**——它是采集过程中累积的真实值，
 *   以及 first_issue_date。
 *
 * 为什么用 INSERT IGNORE + UPDATE 两条语句，而不是 INSERT ... ON DUPLICATE KEY UPDATE：
 * mysql2 默认带 CLIENT_FOUND_ROWS 标志，affectedRows 返回的是「匹配到的行数」，
 * ON DUPLICATE KEY UPDATE 时新增与「值没变的重复」都是 1，无法据此判断是否真的插入。
 * INSERT IGNORE 命中已有行时 affectedRows 恒为 0，可以精确统计新增数量。
 */
export async function seedGames(db: Db): Promise<number> {
  let inserted = 0;
  for (const def of CATALOG) {
    const [info] = await db.query(
      `INSERT IGNORE INTO games (
         code, name, source, category, main_count, main_min, main_max,
         has_special, special_min, special_max, special_count, special_label, rule_ranges
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      gameRowValues(def),
    );
    if ((info as { affectedRows?: number }).affectedRows) inserted++;

    // 已有行：刷新静态元数据。source 与 first_issue_date 保持不动。
    await db.query(
      `UPDATE games SET
         name          = ?,
         category      = ?,
         main_count    = ?,
         main_min      = ?,
         main_max      = ?,
         has_special   = ?,
         special_min   = ?,
         special_max   = ?,
         special_count = ?,
         special_label = ?,
         rule_ranges   = ?
       WHERE code = ?`,
      [
        def.name,
        def.category,
        def.mainCount,
        def.mainMin,
        def.mainMax,
        def.special ? 1 : 0,
        def.special?.min ?? null,
        def.special?.max ?? null,
        def.special?.count ?? null,
        def.special?.label ?? null,
        def.ruleRanges ? JSON.stringify(def.ruleRanges) : null,
        def.code,
      ],
    );
  }
  return inserted;
}

/**
 * 把 games.source 里的重复项去掉。
 *
 * 历史问题：upsertGame 每次采集都往 source 后面追加一次来源名，
 * 于是 ssq 的 source 变成了 'zhcw,cwl,zhcw,cwl,zhcw,cwl,zhcw,cwl'。
 * 这里保留首次出现顺序去重，语义不变（仍表示「这个彩种由哪些来源贡献」）。
 */
export async function normalizeGameSources(db: Db): Promise<number> {
  const [rows] = await db.query(`SELECT code, source FROM games`);
  let fixed = 0;
  for (const row of rows as Array<{ code: string; source: string }>) {
    const parts = (row.source ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const normalized = [...new Set(parts)].join(',');
    if (normalized !== (row.source ?? '')) {
      await db.query(`UPDATE games SET source = ? WHERE code = ?`, [normalized, row.code]);
      fixed++;
    }
  }
  return fixed;
}

/** 写入默认设置（跳过 last_triggered_date / last_backup_date 这类运行状态键）。 */
export async function seedSettings(db: Db): Promise<number> {
  let inserted = 0;
  for (const [key, value] of Object.entries(DEFAULTS)) {
    if (key === 'last_triggered_date' || key === 'last_backup_date') continue;
    const [info] = await db.query(
      `INSERT IGNORE INTO settings(\`key\`, value) VALUES(?, ?)`,
      [key, JSON.stringify(value)],
    );
    if ((info as { affectedRows?: number }).affectedRows) inserted++;
  }
  return inserted;
}

/** 完整种子：彩种 + 设置 + 数据源去重。可重复调用。 */
export async function seedDatabase(db: Db): Promise<SeedResult> {
  const [gamesInserted, settingsInserted] = await Promise.all([
    seedGames(db),
    seedSettings(db),
  ]);
  const sourcesNormalized = await normalizeGameSources(db);
  return { gamesInserted, settingsInserted, sourcesNormalized };
}
