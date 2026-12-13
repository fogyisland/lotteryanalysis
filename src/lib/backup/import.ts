import type { PoolConnection } from 'mysql2/promise';
import type { Db } from '../db/client';
import { readZip } from './zip';
import { parseBackupJson, BackupParseError, type BackupDraw, type BackupFile } from './types';

const DRAW_CHUNK = 200;
const CHILD_CHUNK = 400;

export interface ImportSummary {
  totalDraws: number;
  importedDraws: number;
  skippedExisting: number;
  skippedDuplicate: number;
  importedPrizeTiers: number;
  importedWinnerRegions: number;
  games: string[];
  exportedAt: string;
}

export class BackupImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupImportError';
  }
}

function keyOf(gameCode: string, issue: string): string {
  return `${gameCode}\u0000${issue}`;
}

/**
 * 合并两个「逗号分隔的来源列表」，返回并集（保持首次出现顺序）。
 *
 * games.source 记录的是「这个彩种由哪些采集来源贡献过」，例如 'zhcw,cwl'。
 * 合并而不是拼接，否则重复导入备份会得到 'zhcw,cwl,zhcw,cwl' 这种脏值。
 */
export function mergeSourceList(existing: string, incoming: string): string {
  const merged: string[] = [];
  for (const part of `${existing},${incoming}`.split(',')) {
    const trimmed = part.trim();
    if (trimmed && !merged.includes(trimmed)) merged.push(trimmed);
  }
  return merged.join(',');
}

/** 从 ZIP 或纯 JSON 中提取备份对象。 */
export function extractBackup(buffer: Buffer, fileName = ''): BackupFile {
  const isZip =
    buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) ||
    fileName.toLowerCase().endsWith('.zip');

  if (isZip) {
    const entries = readZip(buffer);
    const preferred = entries.find((entry) => entry.name === 'lottery-backup.json');
    const jsonEntry = preferred ?? entries.find((entry) => entry.name.toLowerCase().endsWith('.json'));
    if (!jsonEntry) throw new BackupImportError('ZIP 中没有找到 .json 备份文件');
    return parseBackupJson(jsonEntry.data.toString('utf8'));
  }

  const text = buffer.toString('utf8').trim();
  if (!text.startsWith('{')) {
    throw new BackupImportError('无法识别的文件格式，请上传 ZIP 或 JSON 备份');
  }
  return parseBackupJson(text);
}

async function withTransaction<T>(db: Db, fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    try {
      const result = await fn(conn);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback();
      throw err;
    }
  } finally {
    conn.release();
  }
}

/**
 * 导入进度回调。
 *
 * 为什么需要：3.8 万期开奖 + 22 万条奖级 + 1.4 万条中奖地区的导入要几十秒，
 * 而后台「备份与迁移」页只有一个转圈的按钮 —— 用户不知道是在动还是卡住了，
 * 很容易重复点（重复导入虽然幂等，但每次都要重新解析整包）。
 */
export interface BackupImportProgress {
  /** 阶段。 */
  phase: 'parse' | 'draws' | 'tiers' | 'regions' | 'done';
  /** 已处理的量。 */
  done: number;
  /** 总量。 */
  total: number;
  /** 给用户看的一句话。 */
  message: string;
}

/**
 * 只导入库中不存在的新期号：
 *  - 同一 ZIP 内重复的期号取最后一条；
 *  - 库中已存在的期号整条跳过（不覆盖本地已采集/已校验的数据）；
 *  - 仅对真正新导入的期号写入奖级与中奖地区。
 */
export async function importBackup(
  db: Db,
  backup: BackupFile,
  onProgress?: (progress: BackupImportProgress) => void,
): Promise<ImportSummary> {
  const uniqueDraws = new Map<string, BackupDraw>();
  let skippedDuplicate = 0;
  for (const draw of backup.draws) {
    const key = keyOf(draw.gameCode, draw.issue);
    if (uniqueDraws.has(key)) skippedDuplicate += 1;
    uniqueDraws.set(key, draw);
  }

  const gameCodes = [...new Set([...uniqueDraws.values()].map((draw) => draw.gameCode))];

  const existing = new Set<string>();
  for (const code of gameCodes) {
    const [rows] = await db.query('SELECT issue FROM draws WHERE game_code = ?', [code]);
    for (const row of rows as Array<{ issue: string }>) {
      existing.add(keyOf(code, row.issue));
    }
  }

  const missing: BackupDraw[] = [];
  let skippedExisting = 0;
  for (const [key, draw] of uniqueDraws) {
    if (existing.has(key)) {
      skippedExisting += 1;
    } else {
      missing.push(draw);
    }
  }

  const missingKeys = new Set(missing.map((draw) => keyOf(draw.gameCode, draw.issue)));
  const tiers = backup.prizeTiers.filter((tier) => missingKeys.has(keyOf(tier.gameCode, tier.issue)));
  const regions = backup.winnerRegions.filter((region) => missingKeys.has(keyOf(region.gameCode, region.issue)));

  // 先补 games 表（外键依赖）。备份里没有对应 games 记录的彩种用占位名称兜底。
  //
  // source 是「逗号分隔的来源列表」（例如 'zhcw,cwl'），所以这里做的是
  // **两个列表的并集**，不是字符串拼接：
  //   · 旧实现无条件 CONCAT，重复导入同一份备份会把 source 拼成
  //     'zhcw,cwl,zhcw,cwl' 这种脏值；
  //   · 用 FIND_IN_SET 按整串匹配也不对——备份里的 'zhcw,cwl' 会被当成一个
  //     元素，而库里存的是两个元素。
  const gameRecords = new Map(backup.games.map((game) => [game.code, game]));
  for (const code of gameCodes) {
    const game = gameRecords.get(code);
    const [existingRows] = await db.query(
      `SELECT source FROM games WHERE code = ?`,
      [code],
    );
    const existingSource = (existingRows as Array<{ source: string }>)[0]?.source ?? '';
    const incomingSource = game?.source ?? '';
    // 备份里没有这个彩种时不引入 'import' 占位来源，避免污染已有列表。
    const merged = incomingSource
      ? mergeSourceList(existingSource, incomingSource)
      : (existingSource || 'import');

    await db.query(
      `INSERT INTO games (code, name, source, first_issue_date) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         source = VALUES(source)`,
      [code, game?.name ?? code, merged, game?.firstIssueDate ?? null],
    );
  }

  if (missing.length > 0) {
    await withTransaction(db, async (conn) => {
      for (let i = 0; i < missing.length; i += DRAW_CHUNK) {
        const chunk = missing.slice(i, i + DRAW_CHUNK);
        const values = chunk.map((draw) => [
          draw.gameCode,
          draw.issue,
          draw.drawDate,
          JSON.stringify(draw.numbersMain),
          JSON.stringify(draw.numbersSpecial),
          draw.salesAmount,
          draw.poolAmount,
          draw.sourceRef,
          draw.fetchedAt,
          null,
        ]);
        await conn.query(
          `INSERT INTO draws (
             game_code, issue, draw_date, numbers_main, numbers_special,
             sales_amount, pool_amount, source_ref, fetched_at, batch_id
           ) VALUES ?`,
          [values],
        );
        onProgress?.({
          phase: 'draws',
          done: Math.min(i + DRAW_CHUNK, missing.length),
          total: missing.length,
          message: `正在写入开奖数据 ${Math.min(i + DRAW_CHUNK, missing.length).toLocaleString('zh-CN')} / ${missing.length.toLocaleString('zh-CN')} 期`,
        });
      }

      for (let i = 0; i < tiers.length; i += CHILD_CHUNK) {
        const values = tiers.slice(i, i + CHILD_CHUNK).map((tier) => [
          tier.gameCode,
          tier.issue,
          tier.tierKey,
          tier.tierLabel,
          tier.tierOrder,
          tier.winnerCount,
          tier.prizePerBet,
          tier.totalPrize,
        ]);
        await conn.query(
          `INSERT INTO prize_tiers (
             game_code, issue, tier_key, tier_label, \`tier_order\`,
             winner_count, prize_per_bet, total_prize
           ) VALUES ?`,
          [values],
        );
        onProgress?.({
          phase: 'tiers',
          done: Math.min(i + CHILD_CHUNK, tiers.length),
          total: tiers.length,
          message: `正在写入奖级 ${Math.min(i + CHILD_CHUNK, tiers.length).toLocaleString('zh-CN')} / ${tiers.length.toLocaleString('zh-CN')} 条`,
        });
      }

      for (let i = 0; i < regions.length; i += CHILD_CHUNK) {
        const values = regions.slice(i, i + CHILD_CHUNK).map((region) => [
          region.gameCode,
          region.issue,
          region.region,
          region.betCount,
        ]);
        await conn.query(
          `INSERT INTO winner_regions (game_code, issue, region, bet_count) VALUES ?`,
          [values],
        );
        onProgress?.({
          phase: 'regions',
          done: Math.min(i + CHILD_CHUNK, regions.length),
          total: regions.length,
          message: `正在写入中奖地区 ${Math.min(i + CHILD_CHUNK, regions.length).toLocaleString('zh-CN')} / ${regions.length.toLocaleString('zh-CN')} 条`,
        });
      }
    });
  }

  // 回填每个彩种的最早开奖日期（含原有数据，保证 games 表一致）
  for (const code of gameCodes) {
    await db.query(
      `UPDATE games SET first_issue_date = (
         SELECT min(draw_date) FROM draws WHERE game_code = ?
       ) WHERE code = ?`,
      [code, code],
    );
  }

  return {
    totalDraws: uniqueDraws.size,
    importedDraws: missing.length,
    skippedExisting,
    skippedDuplicate,
    importedPrizeTiers: tiers.length,
    importedWinnerRegions: regions.length,
    games: gameCodes,
    exportedAt: backup.exportedAt,
  };
}

export { BackupParseError };
