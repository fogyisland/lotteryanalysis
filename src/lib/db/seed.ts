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
  /** 播种的采集计划数（已存在同名计划时为 0）。 */
  plansInserted: number;
  /** 播种的训练计划数（已存在同名计划时为 0）。 */
  trainPlansInserted: number;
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

/** 播种用的默认采集计划代码（当天开奖后的首次抓取）。 */
export const DEFAULT_COLLECT_PLAN_CODE = 'daily';
/** 播种用的复采校验计划代码（当天开奖两小时后的第二次抓取）。 */
export const VERIFY_COLLECT_PLAN_CODE = 'verify';
/** 复采校验计划的触发时刻：所有彩种开奖（最晚 21:30）后 2 小时。 */
export const VERIFY_COLLECT_FIRE_AT = '23:30';

/**
 * 旧版默认采集时间（2026-12 之前）。各彩种 21:15–21:30 开奖，
 * 凌晨两点跑「抓当天」时所有彩种都还没开奖 → 当天新期号一次都抓不到。
 *
 * 只用于「迁移仍然等于旧默认值的行」，见 migrateLegacyDefaults。
 */
const LEGACY_COLLECT_FIRE_AT = '02:30';

/** 当前默认采集时间（与 settings.DEFAULTS.schedule.fireAt 一致）。 */
const DEFAULT_COLLECT_FIRE_AT: string = DEFAULTS.schedule.fireAt;

/**
 * 播种默认采集计划（两条）。
 *
 * 1. `daily` —— 当天开奖后的首次抓取，fire_at 沿用 settings 里的
 *    schedule.fireAt（默认 22:00 —— 各彩种 21:15–21:30 开奖，抓「当天」要等
 *    开奖之后）。这样老环境升级后抓取时机不变；最近期数沿用 collect.recentDraws。
 * 2. `verify` —— 当天开奖两小时后的复采校验。它有两个作用：
 *    · 兜底：第一次抓取时数据源还没入库，第二次再抓一次（recent 模式本来就是
 *      「抓最近 N 期」，重复抓是幂等的，顺便补上昨天漏掉的期号）；
 *    · 告警：此时所有彩种都已过宽限期 30 分钟（快乐8 21:30 → 23:30 是 120 分钟），
 *      还缺数据就一定是数据源真的出了问题 → failed → job_failed 告警。
 *      否则只有第一次抓取会判失败，而它恰好落在宽限期边界上，容易误报。
 *
 * 已经存在的同名计划不动——用户改过的时间/范围不能被默认值冲掉。
 */
export async function seedCollectPlans(db: Db): Promise<number> {
  const [existing] = await db.query(
    `SELECT code FROM collect_plans WHERE code IN (?, ?)`,
    [DEFAULT_COLLECT_PLAN_CODE, VERIFY_COLLECT_PLAN_CODE],
  );
  const existingCodes = new Set(
    (existing as Array<{ code: string }>).map((row) => row.code),
  );
  if (existingCodes.has(DEFAULT_COLLECT_PLAN_CODE) && existingCodes.has(VERIFY_COLLECT_PLAN_CODE)) {
    return 0;
  }

  let fireAt = DEFAULT_COLLECT_FIRE_AT;
  const [schedRows] = await db.query(
    `SELECT value FROM settings WHERE \`key\` = 'schedule'`,
    [],
  );
  const schedRaw = (schedRows as Array<{ value: string }>)[0]?.value;
  if (schedRaw) {
    try {
      const parsed = JSON.parse(schedRaw) as { fireAt?: string };
      if (parsed.fireAt && /^\d{2}:\d{2}$/.test(parsed.fireAt)) fireAt = parsed.fireAt;
    } catch {
      // 解析失败就用默认值。
    }
  }

  let recentDraws = 3;
  const [collectRows] = await db.query(
    `SELECT value FROM settings WHERE \`key\` = 'collect'`,
    [],
  );
  const collectRaw = (collectRows as Array<{ value: string }>)[0]?.value;
  if (collectRaw) {
    try {
      const parsed = JSON.parse(collectRaw) as { recentDraws?: number };
      if (Number.isInteger(parsed.recentDraws) && (parsed.recentDraws as number) >= 1) {
        recentDraws = parsed.recentDraws as number;
      }
    } catch {
      // 解析失败就用默认值。
    }
  }

  let inserted = 0;
  const presets: Array<{ code: string; name: string; fireAt: string }> = [
    { code: DEFAULT_COLLECT_PLAN_CODE, name: '每日开奖抓取', fireAt },
    { code: VERIFY_COLLECT_PLAN_CODE, name: '当日复采校验', fireAt: VERIFY_COLLECT_FIRE_AT },
  ];
  for (const preset of presets) {
    if (existingCodes.has(preset.code)) continue;
    const [info] = await db.query(
      `INSERT IGNORE INTO collect_plans
         (code, name, enabled, fire_at, mode, recent_draws, games)
       VALUES (?, ?, 1, ?, 'recent', ?, ?)`,
      [preset.code, preset.name, preset.fireAt, recentDraws, JSON.stringify([])],
    );
    if ((info as { affectedRows?: number }).affectedRows) inserted++;
  }
  return inserted;
}

/**
 * 播种默认训练计划（预设）。
 *
 * 训练时间几乎完全由 epochs 决定。实测（4 核 Linux，同一份数据）：
 * 原生后端约 19 秒/轮、纯 JS 约 57 秒/轮 —— 100 轮就是 31 分钟 / 95 分钟
 * 一个彩种，8 个彩种串行是 4.1 小时 / 12.7 小时。所以给三档预设：
 *   quick  快速验证（10 轮 / 大 batch）——先看能不能收敛，默认不自动跑
 *   daily  日常训练（30 轮）——每周一 03:00 自动跑（用前一天 22:00 采到的数据）
 *   full   完整重训（100 轮）——每周六 03:00，**默认不启用**
 *
 * 为什么「完整重训」默认不启用：一装好就自动开跑一个 4–13 小时的任务，
 * 是很糟的默认行为（尤其它可能正好赶上你刚部署完）。管理员应该先跑一次
 * 单彩种看看实际耗时，再决定要不要放开 —— 后台「训练计划」页面一键启用。
 * 「日常训练」（30 轮、每周一、约 3.8 小时）作为日常维护的默认值保留启用。
 *
 * 已经存在的同名计划不动——用户改过的轮数与启用状态不能被默认值冲掉。
 */
export async function seedTrainPlans(db: Db): Promise<number> {
  const presets = [
    { code: 'quick', name: '快速验证', epochs: 10, batchSize: 64, fireAt: '', fireDays: null, enabled: 1 },
    { code: 'daily', name: '日常训练', epochs: 30, batchSize: 32, fireAt: '03:00', fireDays: [1], enabled: 1 },
    { code: 'full', name: '完整重训', epochs: 100, batchSize: 32, fireAt: '03:00', fireDays: [6], enabled: 0 },
  ];
  let inserted = 0;
  for (const preset of presets) {
    const [result] = await db.query(
      `INSERT IGNORE INTO train_plans
         (code, name, enabled, epochs, batch_size, scope, games, fire_at, fire_days)
       VALUES (?, ?, ?, ?, ?, 'all', ?, ?, ?)`,
      [
        preset.code,
        preset.name,
        preset.enabled,
        preset.epochs,
        preset.batchSize,
        JSON.stringify([]),
        preset.fireAt,
        preset.fireDays ? JSON.stringify(preset.fireDays) : null,
      ],
    );
    if ((result as { affectedRows?: number }).affectedRows) inserted++;
  }
  return inserted;
}

/**
 * 把「代码默认值变更」同步到已有的行。
 *
 * 播种的规矩是「已存在的同名行不动 —— 用户改过的时间/范围不能被默认值冲掉」。
 * 但这有个副作用：**代码改了默认值、而行还是上一次播种时写进去的默认值**时，
 * 老环境会永远停在旧默认值上。比如采集时间从 02:30 改成 22:00，对一个已经
 * 播过种的库是不生效的（播种不覆盖已有行），修复等于没修。
 *
 * 这里的做法是**只迁移仍然等于旧默认值的行**：
 *   · 值不等于旧默认值 → 用户改过，不动；
 *   · 值正好等于旧默认值 → 那它就是播种时写进去的，可以安全升级。
 *
 * 每条规则都写明「旧值」；以后再改默认值，就在这里补一条迁移。
 * 返回被迁移的行数。
 */
export async function migrateLegacyDefaults(db: Db): Promise<number> {
  let migrated = 0;

  // ① 采集计划：旧的默认触发时刻 02:30 → 22:00
  const [collectRows] = await db.query(
    `SELECT id FROM collect_plans WHERE code = ? AND fire_at = ?`,
    [DEFAULT_COLLECT_PLAN_CODE, LEGACY_COLLECT_FIRE_AT],
  );
  for (const row of collectRows as Array<{ id: number }>) {
    await db.query(
      `UPDATE collect_plans SET fire_at = ?, updated_at = NOW() WHERE id = ?`,
      [DEFAULT_COLLECT_FIRE_AT, row.id],
    );
    migrated++;
  }

  // ② settings 里的 schedule：同一个旧默认值
  const [schedRows] = await db.query(
    `SELECT value FROM settings WHERE \`key\` = 'schedule'`,
  );
  const schedRaw = (schedRows as Array<{ value: string }>)[0]?.value;
  if (schedRaw) {
    try {
      const parsed = JSON.parse(schedRaw) as { fireAt?: string } & Record<string, unknown>;
      if (parsed.fireAt === LEGACY_COLLECT_FIRE_AT) {
        await db.query(
          `UPDATE settings SET value = ?, updated_at = NOW() WHERE \`key\` = 'schedule'`,
          [JSON.stringify({ ...parsed, fireAt: DEFAULT_COLLECT_FIRE_AT })],
        );
        migrated++;
      }
    } catch {
      // JSON 坏了就保持原样，交给 settings 的解析容错兜底。
    }
  }

  // ③ 训练计划：老行没有 fire_at / fire_days（全是手动档），补上周计划。
  //    只动「轮数与批大小都还是预设值」的行 —— 用户改过训练参数的不碰。
  const presets = [
    { code: 'daily', epochs: 30, batchSize: 32, fireAt: '03:00', fireDays: [1] },
    { code: 'full', epochs: 100, batchSize: 32, fireAt: '03:00', fireDays: [6] },
  ];
  for (const preset of presets) {
    const [rows] = await db.query(
      `SELECT id FROM train_plans
        WHERE code = ? AND epochs = ? AND batch_size = ?
          AND (fire_at IS NULL OR fire_at = '') AND fire_days IS NULL`,
      [preset.code, preset.epochs, preset.batchSize],
    );
    for (const row of rows as Array<{ id: number }>) {
      await db.query(
        `UPDATE train_plans SET fire_at = ?, fire_days = ?, updated_at = NOW() WHERE id = ?`,
        [preset.fireAt, JSON.stringify(preset.fireDays), row.id],
      );
      migrated++;
    }
  }

  // ④ 「完整重训」计划默认停用。
  //
  // 早先把默认值改成 enabled=0 只对**新库**生效（播种用 INSERT IGNORE，
  // 已存在的同名计划不动 —— 那是「不覆盖用户改过的值」的原则）。
  // 但这条规则是「默认值」而不是「用户的选择」：老库里 `full` 仍然是
  // enabled=1 → 每周六照样自动跑 4–13 小时，正是这次要避免的默认行为。
  //
  // 所以在这里补一次迁移：**只动「仍然是预设值、且从没被改过」的行**
  // （轮数 100 / batch 32 / 周六 03:00）→ 停用。
  // 用户自己调过的（轮数或时间不一样）→ 不碰。
  {
    const [fullRows] = await db.query(
      `SELECT id FROM train_plans
        WHERE code = 'full' AND enabled = 1 AND epochs = 100 AND batch_size = 32
          AND fire_at = '03:00' AND fire_days = '[6]'`,
    );
    for (const row of fullRows as Array<{ id: number }>) {
      await db.query(
        `UPDATE train_plans SET enabled = 0, updated_at = NOW() WHERE id = ?`,
        [row.id],
      );
      migrated++;
    }
  }

  return migrated;
}

/** 完整种子：彩种 + 设置 + 采集计划 + 训练计划 + 数据源去重。可重复调用。 */
export async function seedDatabase(db: Db): Promise<SeedResult> {
  const [gamesInserted, settingsInserted] = await Promise.all([
    seedGames(db),
    seedSettings(db),
  ]);
  const plansInserted = await seedCollectPlans(db);
  const trainPlansInserted = await seedTrainPlans(db);
  const sourcesNormalized = await normalizeGameSources(db);
  // 老环境迁移：把「仍然是旧默认值」的行升级到当前默认值。
  await migrateLegacyDefaults(db);
  return { gamesInserted, settingsInserted, plansInserted, trainPlansInserted, sourcesNormalized };
}
