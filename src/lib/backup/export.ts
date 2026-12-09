import type { Db } from '../db/client';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  type BackupDraw,
  type BackupFile,
  type BackupGame,
  type BackupPrizeTier,
  type BackupWinnerRegion,
} from './types';

export interface BackupStats {
  gameCount: number;
  drawCount: number;
  prizeTierCount: number;
  winnerRegionCount: number;
  latestFetchAt: string | null;
}

interface GameRow {
  code: string;
  name: string;
  source: string;
  first_issue_date: string | null;
}

interface DrawRow {
  game_code: string;
  issue: string;
  draw_date: string;
  numbers_main: string;
  numbers_special: string;
  sales_amount: number | string | null;
  pool_amount: number | string | null;
  source_ref: string | null;
  fetched_at: string;
}

interface PrizeTierRow {
  game_code: string;
  issue: string;
  tier_key: string;
  tier_label: string;
  tier_order: number | string;
  winner_count: number | string;
  prize_per_bet: number | string | null;
  total_prize: number | string | null;
}

interface WinnerRegionRow {
  game_code: string;
  issue: string;
  region: string;
  bet_count: number | string;
}

function toNumber(value: number | string | null): number | null {
  if (value === null) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 数据库中的号码列是 JSON 文本；导出前统一还原为字符串数组。 */
function parseNumbers(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((value) => String(value));
  } catch {
    return [];
  }
}

export async function getBackupStats(db: Db): Promise<BackupStats> {
  const [gameRows] = await db.query('SELECT count(*) AS c FROM games');
  const [drawRows] = await db.query(
    'SELECT count(*) AS c, max(fetched_at) AS latest FROM draws',
  );
  const [tierRows] = await db.query('SELECT count(*) AS c FROM prize_tiers');
  const [regionRows] = await db.query('SELECT count(*) AS c FROM winner_regions');

  const gameCount = Number((gameRows as Array<{ c: number | string }>)[0]?.c ?? 0);
  const drawRow = (drawRows as Array<{ c: number | string; latest: string | null }>)[0];
  return {
    gameCount,
    drawCount: Number(drawRow?.c ?? 0),
    prizeTierCount: Number((tierRows as Array<{ c: number | string }>)[0]?.c ?? 0),
    winnerRegionCount: Number((regionRows as Array<{ c: number | string }>)[0]?.c ?? 0),
    latestFetchAt: drawRow?.latest ?? null,
  };
}

/** 读取全库数据并组装为备份对象（不负责打包 ZIP）。 */
export async function collectBackup(db: Db): Promise<BackupFile> {
  const [gameRows] = await db.query(
    `SELECT code, name, source, first_issue_date
       FROM games ORDER BY code`,
  );
  const [drawRows] = await db.query(
    `SELECT game_code, issue, draw_date, numbers_main, numbers_special,
            sales_amount, pool_amount, source_ref, fetched_at
       FROM draws ORDER BY game_code, draw_date, issue`,
  );
  const [tierRows] = await db.query(
    `SELECT game_code, issue, tier_key, tier_label, tier_order,
            winner_count, prize_per_bet, total_prize
       FROM prize_tiers ORDER BY game_code, issue, tier_order`,
  );
  const [regionRows] = await db.query(
    `SELECT game_code, issue, region, bet_count
       FROM winner_regions ORDER BY game_code, issue, region`,
  );

  const games: BackupGame[] = (gameRows as GameRow[]).map((row) => ({
    code: row.code,
    name: row.name,
    source: row.source,
    firstIssueDate: row.first_issue_date,
  }));

  const draws: BackupDraw[] = (drawRows as DrawRow[]).map((row) => ({
    gameCode: row.game_code,
    issue: row.issue,
    drawDate: row.draw_date,
    numbersMain: parseNumbers(row.numbers_main),
    numbersSpecial: parseNumbers(row.numbers_special),
    salesAmount: toNumber(row.sales_amount),
    poolAmount: toNumber(row.pool_amount),
    sourceRef: row.source_ref,
    fetchedAt: String(row.fetched_at),
  }));

  const prizeTiers: BackupPrizeTier[] = (tierRows as PrizeTierRow[]).map((row) => ({
    gameCode: row.game_code,
    issue: row.issue,
    tierKey: row.tier_key,
    tierLabel: row.tier_label,
    tierOrder: Number(row.tier_order),
    winnerCount: Number(row.winner_count),
    prizePerBet: toNumber(row.prize_per_bet),
    totalPrize: toNumber(row.total_prize),
  }));

  const winnerRegions: BackupWinnerRegion[] = (regionRows as WinnerRegionRow[]).map((row) => ({
    gameCode: row.game_code,
    issue: row.issue,
    region: row.region,
    betCount: Number(row.bet_count),
  }));

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    games,
    draws,
    prizeTiers,
    winnerRegions,
  };
}

/** 备份文件名：lottery-backup-2026-12-08-2045.zip */
export function backupFileName(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `lottery-backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.zip`;
}
