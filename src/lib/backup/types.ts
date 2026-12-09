import { z } from 'zod';

/** 备份格式标识——导入时用于拒绝无关 JSON。 */
export const BACKUP_FORMAT = 'lottery-backup';
export const BACKUP_VERSION = 1;

export interface BackupGame {
  code: string;
  name: string;
  source: string;
  firstIssueDate: string | null;
}

export interface BackupDraw {
  gameCode: string;
  issue: string;
  drawDate: string;
  numbersMain: string[];
  numbersSpecial: string[];
  salesAmount: number | null;
  poolAmount: number | null;
  sourceRef: string | null;
  fetchedAt: string;
}

export interface BackupPrizeTier {
  gameCode: string;
  issue: string;
  tierKey: string;
  tierLabel: string;
  tierOrder: number;
  winnerCount: number;
  prizePerBet: number | null;
  totalPrize: number | null;
}

export interface BackupWinnerRegion {
  gameCode: string;
  issue: string;
  region: string;
  betCount: number;
}

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exportedAt: string;
  games: BackupGame[];
  draws: BackupDraw[];
  prizeTiers: BackupPrizeTier[];
  winnerRegions: BackupWinnerRegion[];
}

export class BackupParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupParseError';
  }
}

const numberList = z
  .array(z.union([z.string(), z.number()]).transform((value) => String(value).trim()))
  .max(32)
  .transform((values) => values.filter((value) => value.length > 0));

const nullableInt = z.number().int().nullable().optional();

const gameSchema = z.object({
  code: z.string().min(1).max(16),
  name: z.string().min(1).max(64),
  source: z.string().min(1).max(64),
  firstIssueDate: z.string().max(32).nullable().optional(),
});

const drawSchema = z.object({
  gameCode: z.string().min(1).max(16),
  issue: z.string().min(1).max(32),
  drawDate: z.string().regex(/^\d{4}-\d{2}-\d{2}/, '开奖日期格式应为 YYYY-MM-DD').max(32),
  numbersMain: numberList,
  numbersSpecial: numberList.default([]),
  salesAmount: nullableInt,
  poolAmount: nullableInt,
  sourceRef: z.string().max(2048).nullable().optional(),
  fetchedAt: z.string().min(1).max(32).optional(),
});

const prizeTierSchema = z.object({
  gameCode: z.string().min(1).max(16),
  issue: z.string().min(1).max(32),
  tierKey: z.string().min(1).max(32),
  tierLabel: z.string().min(1).max(128),
  tierOrder: z.number().int(),
  winnerCount: z.number().int().nonnegative(),
  prizePerBet: nullableInt,
  totalPrize: nullableInt,
});

const winnerRegionSchema = z.object({
  gameCode: z.string().min(1).max(16),
  issue: z.string().min(1).max(32),
  region: z.string().min(1).max(64),
  betCount: z.number().int().nonnegative(),
});

const backupSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(BACKUP_VERSION),
  exportedAt: z.string().min(1).max(64),
  games: z.array(gameSchema).default([]),
  draws: z.array(drawSchema),
  prizeTiers: z.array(prizeTierSchema).default([]),
  winnerRegions: z.array(winnerRegionSchema).default([]),
});

/** 把 JSON 文本解析为备份对象；错误信息直接面向管理员展示。 */
export function parseBackupJson(text: string): BackupFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BackupParseError('文件内容不是合法的 JSON');
  }

  const parsed = backupSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const path = first?.path.join('.') ?? '';
    throw new BackupParseError(
      `备份数据结构不符合要求${path ? `（${path}）` : ''}：${first?.message ?? '未知错误'}`,
    );
  }

  const data = parsed.data;
  const now = new Date().toISOString();

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: data.exportedAt,
    games: data.games.map((game) => ({
      code: game.code,
      name: game.name,
      source: game.source,
      firstIssueDate: game.firstIssueDate ?? null,
    })),
    draws: data.draws.map((draw) => ({
      gameCode: draw.gameCode,
      issue: draw.issue,
      drawDate: draw.drawDate,
      numbersMain: draw.numbersMain,
      numbersSpecial: draw.numbersSpecial,
      salesAmount: draw.salesAmount ?? null,
      poolAmount: draw.poolAmount ?? null,
      sourceRef: draw.sourceRef ?? null,
      fetchedAt: draw.fetchedAt ?? now,
    })),
    prizeTiers: data.prizeTiers.map((tier) => ({
      gameCode: tier.gameCode,
      issue: tier.issue,
      tierKey: tier.tierKey,
      tierLabel: tier.tierLabel,
      tierOrder: tier.tierOrder,
      winnerCount: tier.winnerCount,
      prizePerBet: tier.prizePerBet ?? null,
      totalPrize: tier.totalPrize ?? null,
    })),
    winnerRegions: data.winnerRegions.map((region) => ({
      gameCode: region.gameCode,
      issue: region.issue,
      region: region.region,
      betCount: region.betCount,
    })),
  };
}
