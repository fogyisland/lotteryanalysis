// MCP 工具实现层：纯数据函数，供 MCP server 注册与单元测试复用。
// 每个函数返回可 JSON 序列化的数据；错误用带 message 的 Error 抛出，
// 由 server 层转成对 agent 友好的报错文本。

import type { Db } from '../db/client';
import { pool } from '../db/client';
import { SOURCES } from '../sources/registry';
import { spawnCollect, JobRunningError } from '../jobs/runner';
import { listRecentJobs } from '../jobs/db';
import { runPredict, DEFAULT_WEIGHT_CONFIG } from '../predict/run-predict';
import { GAME_META } from '../predict/game-meta';
import { notifyManual } from '../notify/dispatch';
import { getDataShards, getShardOfDraw, type ShardId } from '../lottery/shards';
import type { GameCode } from '../../../app/lib/games';

/**
 * 面向 MCP 客户端的业务错误（参数不合法、期号不存在等）：消息可以直接返回。
 * 其它未预期异常（SQL、文件系统等）不应把原文暴露给客户端。
 */
export class McpUserError extends Error {}

export interface DrawSummary {
  issue: string;
  drawDate: string;
  numbersMain: number[];
  numbersSpecial: number[];
  salesAmount: number | null;
  poolAmount: number | null;
  /** 所属数据分片（现行 / 历史遗留）。历史遗留分片不参与统计与模型训练。 */
  shard?: ShardId;
}

interface DrawRow {
  issue: string;
  draw_date: string;
  numbers_main: string;
  numbers_special: string;
  sales_amount: number | null;
  pool_amount: number | null;
}

function assertGameCode(gameCode: string): GameCode {
  if (!GAME_META[gameCode as GameCode]) {
    throw new McpUserError(
      `未知彩种 "${gameCode}"。可选：${Object.keys(GAME_META).join(', ')}`,
    );
  }
  return gameCode as GameCode;
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function rowToDrawSummary(r: DrawRow): DrawSummary {
  return {
    issue: r.issue,
    drawDate: r.draw_date,
    numbersMain: JSON.parse(r.numbers_main).map(Number),
    numbersSpecial: JSON.parse(r.numbers_special).map(Number),
    salesAmount: r.sales_amount,
    poolAmount: r.pool_amount,
  };
}

/** 彩种列表（含库内期数、最新开奖日期与玩法元数据）。 */
export async function listGames(db: Db = pool) {
  const [rows] = await db.query(
    `SELECT g.code, g.name, g.source, g.first_issue_date, g.category,
            g.main_count, g.main_min, g.main_max, g.has_special,
            g.special_min, g.special_max, g.special_count, g.special_label,
            COUNT(d.issue) AS draw_count, MAX(d.draw_date) AS latest_draw_date
     FROM games g LEFT JOIN draws d ON d.game_code = g.code
     GROUP BY g.code, g.name, g.source, g.first_issue_date, g.category,
              g.main_count, g.main_min, g.main_max, g.has_special,
              g.special_min, g.special_max, g.special_count, g.special_label
     ORDER BY g.code`,
    [],
  );
  return (rows as Array<Record<string, unknown>>).map((r) => ({
    code: String(r.code),
    name: String(r.name),
    source: String(r.source),
    firstIssueDate: (r.first_issue_date as string | null) ?? null,
    // 玩法元数据（来自彩票目录，由 seed 写入 games 表）
    category: String(r.category ?? ''),
    mainCount: Number(r.main_count ?? 0),
    mainMin: Number(r.main_min ?? 0),
    mainMax: Number(r.main_max ?? 0),
    hasSpecial: Boolean(r.has_special),
    specialRange:
      r.special_min !== null && r.special_max !== null
        ? { min: Number(r.special_min), max: Number(r.special_max), count: Number(r.special_count ?? 0) }
        : null,
    specialLabel: (r.special_label as string | null) ?? null,
    drawCount: Number(r.draw_count ?? 0),
    latestDrawDate: (r.latest_draw_date as string | null) ?? null,
  }));
}

/**
 * 最近 N 期开奖。
 *
 * `shard` 默认只取**现行分片**（参与统计的那一片）；需要查旧历史时显式传
 * `legacy`。分片边界来自彩种目录，不在数据库里，所以这里翻译成日期条件。
 */
export async function getLatestDraws(
  gameCode: string,
  limit = 5,
  db: Db = pool,
  shard: ShardId | 'all' = 'current',
): Promise<DrawSummary[]> {
  const safeLimit = clampInt(limit, 1, 500, 5);
  const code = assertGameCode(gameCode);
  const def = shard === 'all' ? null : getDataShards(code).find((s) => s.id === shard);
  const where: string[] = ['game_code = ?'];
  const args: Array<string | number> = [code];
  if (def?.from) {
    where.push('draw_date >= ?');
    args.push(def.from);
  }
  if (def?.to) {
    where.push('draw_date < ?');
    args.push(def.to);
  }
  const [rows] = await db.query(
    `SELECT issue, draw_date, numbers_main, numbers_special, sales_amount, pool_amount
     FROM draws WHERE ${where.join(' AND ')} ORDER BY draw_date DESC LIMIT ?`,
    [...args, safeLimit],
  );
  return (rows as DrawRow[]).map((row) => ({
    ...rowToDrawSummary(row),
    shard: getShardOfDraw(code, row.draw_date),
  }));
}

/** 指定期开奖详情（含奖级与中奖地区）。 */
export async function getDraw(gameCode: string, issue: string, db: Db = pool) {
  const code = assertGameCode(gameCode);
  const [drawRows] = await db.query(
    `SELECT issue, draw_date, numbers_main, numbers_special, sales_amount, pool_amount
     FROM draws WHERE game_code = ? AND issue = ?`,
    [code, issue],
  );
  const draw = (drawRows as DrawRow[])[0];
  if (!draw) {
    throw new McpUserError(`未找到 ${code} 第 ${issue} 期。请用 lottery_get_latest_draws 确认期号格式。`);
  }
  const [tierRows] = await db.query(
    `SELECT tier_key, tier_label, \`tier_order\`, winner_count, prize_per_bet, total_prize
     FROM prize_tiers WHERE game_code = ? AND issue = ? ORDER BY \`tier_order\``,
    [code, issue],
  );
  const [regionRows] = await db.query(
    `SELECT region, bet_count FROM winner_regions WHERE game_code = ? AND issue = ? ORDER BY bet_count DESC`,
    [code, issue],
  );
  return {
    ...rowToDrawSummary(draw),
    shard: getShardOfDraw(code, draw.draw_date),
    prizeTiers: (tierRows as Array<Record<string, unknown>>).map((t) => ({
      tierKey: String(t.tier_key),
      tierLabel: String(t.tier_label),
      winnerCount: Number(t.winner_count),
      prizePerBet: t.prize_per_bet === null ? null : Number(t.prize_per_bet),
      totalPrize: t.total_prize === null ? null : Number(t.total_prize),
    })),
    winnerRegions: (regionRows as Array<Record<string, unknown>>).map((r) => ({
      region: String(r.region),
      betCount: Number(r.bet_count),
    })),
  };
}

/**
 * 最近 window 期主号码频次统计（热号 / 冷号）。
 *
 * 只统计**现行分片** —— 历史遗留分片不参与任何统计结论。
 */
export async function analyzeFrequency(gameCode: string, window = 100, db: Db = pool) {
  const safeWindow = clampInt(window, 1, 2000, 100);
  const code = assertGameCode(gameCode);
  const meta = GAME_META[code];
  const current = getDataShards(code).find((s) => s.id === 'current');
  const where: string[] = ['game_code = ?'];
  const args: Array<string | number> = [code];
  if (current?.from) {
    where.push('draw_date >= ?');
    args.push(current.from);
  }
  const [rows] = await db.query(
    `SELECT numbers_main FROM draws WHERE ${where.join(' AND ')} ORDER BY draw_date DESC LIMIT ?`,
    [...args, safeWindow],
  );
  const draws = (rows as Array<{ numbers_main: string }>).map((r) =>
    JSON.parse(r.numbers_main).map(Number),
  );
  const freq: Record<number, number> = {};
  for (let n = meta.mainMin; n <= meta.mainMax; n++) freq[n] = 0;
  for (const nums of draws) for (const n of nums) if (n in freq) freq[n]!++;
  const sorted = Object.entries(freq)
    .map(([num, count]) => ({ num: Number(num), count }))
    .sort((a, b) => b.count - a.count || a.num - b.num);
  return {
    gameCode: code,
    window: draws.length,
    hot: sorted.slice(0, 10),
    cold: sorted.slice(-10).reverse(),
    frequency: sorted.sort((a, b) => a.num - b.num),
  };
}

/** 跑预测引擎，返回推荐号码组合与逐号评分。 */
export async function predict(gameCode: string, topN = 5, db: Db = pool) {
  const code = assertGameCode(gameCode);
  const resp = await runPredict(db, code, {
    ...DEFAULT_WEIGHT_CONFIG,
    topN,
  });
  if (!resp.ok) {
    throw new McpUserError(
      `预测失败（${resp.error}）。历史数据不足 10 期时无法预测，请先运行 lottery_trigger_collection。`,
    );
  }
  return {
    gameCode: code,
    // 特别号必须一起返回：少一段，agent 侧看到的就是「只有红球」。
    // 网页、MCP、采集后推送三处共用同一个 runPredict，漏字段属于展示层 bug。
    topCombinations: resp.topCombinations.slice(0, topN).map((c) => ({
      combo: c.combo,
      special: c.special ?? [],
      finalScore: Number(c.finalScore.toFixed(6)),
    })),
    special: resp.special
      ? {
          label: resp.special.label,
          min: resp.special.min,
          max: resp.special.max,
          pickCount: resp.special.pickCount,
          topPicks: resp.special.topPicks,
          weightsUsed: resp.special.weightsUsed,
        }
      : null,
    topNumbers: resp.perNumberScores
      .slice()
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map((s) => ({ num: s.num, score: Number(s.score.toFixed(6)) })),
    weightsUsed: resp.weightsUsed,
    weightMode: resp.weightMode,
    providerVersions: resp.providerVersions,
    computedAt: resp.computedAt,
  };
}

/** 触发数据采集（后台异步执行，返回任务句柄）。 */
export async function triggerCollection(gameCodes?: string[]) {
  const codes = gameCodes && gameCodes.length > 0
    ? gameCodes
    : [...new Set(SOURCES.map((s) => s.code))];
  for (const c of codes) assertGameCode(c);

  const started: Array<{ gameCode: string; jobUuid: string; logPath: string }> = [];
  const skipped: Array<{ gameCode: string; reason: string }> = [];
  for (const code of codes) {
    try {
      const r = await spawnCollect({
        gameCode: code,
        scope: 'all',
        triggerUserId: null,
        replay: false,
        trigger: 'manual',
      });
      started.push({ gameCode: code, jobUuid: r.jobUuid, logPath: r.logPath });
    } catch (e) {
      if (e instanceof JobRunningError) {
        skipped.push({ gameCode: code, reason: `已有任务在跑（${e.existingJobUuid}）` });
        continue;
      }
      throw e;
    }
  }
  return {
    started,
    skipped,
    hint: '采集为后台进程，稍后用 lottery_get_jobs 查看完成状态。',
  };
}

/** 最近的任务列表。 */
export async function getJobs(limit = 10) {
  const jobs = await listRecentJobs(limit);
  return jobs.map((j) => ({
    jobUuid: j.jobUuid,
    gameCode: j.gameCode,
    status: j.status,
    startedAt: j.startedAt,
    finishedAt: j.finishedAt,
    exitCode: j.exitCode,
    error: j.error,
  }));
}

/** 手动推送企业微信通知（默认推给订阅了「手动自定义推送」的频道）。 */
export async function sendWecomNotification(title: string, content: string, channelId?: string) {
  const r = await notifyManual(pool, title, content, channelId);
  return {
    sent: r.sent,
    failed: r.failed,
    hint: r.sent === 0 && r.failed === 0
      ? '没有匹配的频道：请在管理后台「企业微信群通知」中配置频道并订阅「手动自定义推送」。'
      : undefined,
  };
}
