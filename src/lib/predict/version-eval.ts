// src/lib/predict/version-eval.ts
//
// 模型版本评测：预测时把历史模型一起跑一遍，开奖后回填命中与校准分，
// 算出「哪个模型最准」。
//
// 流程：
//   1. 预测（runPredict）时，除了当前模型，还用每个历史版本各跑一次，
//      把「该版本自己的逐号概率分布」和推荐组合写进 model_predictions
//      （此时还没开奖，命中数与 Brier 分为空）。
//   2. 采集到新一期开奖后，evaluatePendingPredictions 把「预测时间之后的第一期」
//      找出来，用真实号码给这些预测打分（主号命中个数、特别号是否命中、
//      Brier 校准分）。
//   3. getModelLeaderboard 按版本聚合 → 排行榜（主排序是 Brier 校准分）。
//
// 为什么要有 Brier：命中个数是 0/1 事件的离散统计，样本少时噪声极大。
// 6 个号码里随机命中的期望约 1.1 个，两个几乎等价的模型要跑几百期开奖
// 才分得出高下 —— 实测差 1 个 epoch 的两个模型逐号最大差异只有 0.4%，
// 命中排行在样本攒够之前基本是噪声排序。Brier 分数衡量的是
// 「预测概率 vs 实际号码」的偏差，是连续量，几十期就能看出模型差异。
//
// 两个指标衡量的都是「这批样本上的表现」，不代表任何中奖概率：
// 彩票每期独立随机，模型再准也不能提高中奖率。
//
// 所有版本（含 current）都只记录 **DL 模型自己** 的概率与组合，
// 这样排行是「模型 vs 模型」；用户在页面上看到的融合推荐（贝叶斯 + 马尔可夫 + DL）
// 记录在 predict_runs 里，不参与版本对比。

import type { Db } from '../db/client';
import { DlProvider } from './providers/DlProvider';
import { listUsableModels, MAX_MODEL_VERSIONS } from './model-versions';
import { listModelVersions } from './model-paths';
import { softmaxWithTemperature } from './normalize';
import { GAME_META } from './game-meta';
import type { GameCode } from '../../../app/lib/games';

/** 一次预测里记录每个版本的前几组推荐。 */
const RECORDED_COMBO_COUNT = 3;

/**
 * 每个彩种保留最近多少期的预测记录。
 *
 * 逐期对比只看最近十期 —— 再往前的样本对「哪个模型更准」没有额外信息量
 * （几十期就能看出差异），留着只是让表无限增长。
 */
export const PREDICTION_KEEP_ISSUES = 10;

/**
 * 「还没对上开奖」的预测最多留多久（天）。
 *
 * 正常情况下它们会在对应期开奖后被 evaluatePendingPredictions 打分；
 * 如果那一期始终没入库（例如当期停开），这些行会永远挂着 —— 超过这个天数
 * 就清掉，免得它们一直占着 pending。
 */
export const PENDING_MAX_AGE_DAYS = 30;

/** 评测用的温度固定为 1.0：所有版本（含 current）必须用同一套标定才能比较。 */
const EVAL_TEMPERATURE = 1;

export interface VersionPredictionInput {
  gameCode: GameCode;
  draws: number[][];
  maxNum: number;
  pickCount: number;
  /** 当前模型（DL）的原始 logits —— 用来算当前模型的概率分布，避免重复推理。 */
  dlLogits: number[];
  /** 号码下界（数字型彩种 3D/排列3/排列5/七星彩 是 0）。 */
  mainMin: number;
  specialPicks: number[];
}

export interface ModelLeaderboardRow {
  version: string;
  label: string;
  isCurrent: boolean;
  /** 打过分的历史版本才进榜；当前模型也要靠上面的记录才有分数 */
  samples: number;
  /** 平均命中个数（越大越好，但样本少时噪声大）。 */
  avgHits: number | null;
  /** 平均 Brier 校准分（越小越好）。没有概率分布的老记录为 null。 */
  avgBrier: number | null;
  specialHits: number | null;
}

/**
 * Brier 分数：预测概率与实际结果的均方误差（越小越准）。
 *
 * @param probabilities 逐号概率，位置 i 对应号码 `mainMin + i`
 * @param actualNumbers 实际开奖号码（真实号码，不是索引空间）
 * @param mainMin 号码下界
 * @returns 分数；概率数组为空时返回 null（没有可算的分布）
 */
export function brierScore(
  probabilities: number[],
  actualNumbers: number[],
  mainMin: number,
): number | null {
  if (probabilities.length === 0) return null;
  const actual = new Set(actualNumbers);
  let sum = 0;
  for (let index = 0; index < probabilities.length; index++) {
    const raw = Number(probabilities[index]);
    const p = Number.isFinite(raw) ? raw : 0;
    const y = actual.has(mainMin + index) ? 1 : 0;
    const diff = p - y;
    sum += diff * diff;
  }
  return sum / probabilities.length;
}

/**
 * 用每个可用模型（当前 + 历史版本）各跑一次预测并记录。
 *
 * 开销：每个版本一次前向推理（20 步 LSTM，8 万参数级），
 * 原生后端几毫秒一次，纯 JS 后端几十毫秒一次 —— 可以接受。
 *
 * 失败不抛：某个版本加载不了只跳过它，不影响主预测结果。
 */
export async function recordVersionPredictions(
  db: Db,
  input: VersionPredictionInput,
): Promise<number> {
  const models = listUsableModels(input.gameCode);
  if (models.length === 0) return 0;

  let recorded = 0;
  for (const model of models) {
    try {
      let logits: number[];
      if (model.isCurrent) {
        // 当前模型的 logits 已经在主流程里算好了，直接用，不重复推理。
        logits = input.dlLogits;
      } else {
        const provider = new DlProvider(input.gameCode, { modelPath: model.modelPath });
        logits = await provider.score({
          gameCode: input.gameCode,
          draws: input.draws,
          maxNum: input.maxNum,
          pickCount: input.pickCount,
        });
      }

      const probabilities = softmaxWithTemperature(logits, EVAL_TEMPERATURE);
      const combos = topCombosFromScores(logits, input.mainMin, input.pickCount);

      await db.query(
        `INSERT INTO model_predictions
           (game_code, version, is_current, top_combos, special_picks, probabilities)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          input.gameCode,
          model.version,
          model.isCurrent ? 1 : 0,
          JSON.stringify(combos.slice(0, RECORDED_COMBO_COUNT)),
          JSON.stringify(input.specialPicks),
          JSON.stringify(probabilities),
        ],
      );
      recorded++;
    } catch (error) {
      console.error(`[model-eval] 版本 ${model.version} 预测失败，跳过：`, error);
    }
  }
  return recorded;
}

/**
 * 从逐号得分里取前 N 组组合（按得分降序取号码，与主引擎的取法一致：
 * 先取分数最高的若干个号码，再按号码升序排列）。
 *
 * 索引空间是 1..N，真实号码 = 索引 + mainMin - 1。数字型彩种下界是 0，
 * 这里必须带上 mainMin，否则组合里的号码会整体偏移 1，评测全错。
 */
function topCombosFromScores(
  scores: number[],
  mainMin: number,
  pickCount: number,
): number[][] {
  const ranked = scores
    .map((score, index) => ({ num: mainMin + index, score }))
    .sort((a, b) => b.score - a.score)
    .slice(0, pickCount)
    .map((x) => x.num)
    .sort((a, b) => a - b);
  return [ranked];
}

interface PendingPrediction {
  id: number;
  version: string;
  is_current: number;
  predicted_at: string;
  top_combos: string;
  special_picks: string | null;
  probabilities: string | null;
}

interface DrawRow {
  issue: string;
  draw_date: string;
  numbers_main: string;
  numbers_special: string;
  fetched_at: string;
}

/**
 * 给还没打分的预测补分。
 *
 * 「预测针对哪一期」= 预测时间之后的**第一期**开奖。找到它之后，用真实号码
 * 给该预测打分：Top1 组合命中了几个主号、特别号是否命中、概率分布的 Brier 分。
 *
 * 返回本次打分的条数。
 */
export async function evaluatePendingPredictions(db: Db, gameCode: GameCode): Promise<number> {
  const mainMin = GAME_META[gameCode]?.mainMin ?? 1;

  const [pendingRows] = await db.query(
    `SELECT id, version, is_current, predicted_at, top_combos, special_picks, probabilities
       FROM model_predictions
      WHERE game_code = ? AND scored_at IS NULL
      ORDER BY predicted_at ASC`,
    [gameCode],
  );
  const pending = pendingRows as PendingPrediction[];
  if (pending.length === 0) return 0;

  const [drawRows] = await db.query(
    `SELECT issue, draw_date, numbers_main, numbers_special, fetched_at
       FROM draws
      WHERE game_code = ?
      ORDER BY draw_date ASC`,
    [gameCode],
  );
  const draws = drawRows as DrawRow[];
  if (draws.length === 0) return 0;

  let scored = 0;
  for (const prediction of pending) {
    // 预测时间之后的第一期开奖，就是它预测的那一期。
    // 注意：MySQL 的 DATETIME 取出来是 Date 对象，必须按时间戳比较——
    // 直接 String() 比较是字典序（'Fri Jan 02' < 'Thu Jan 01'），会判错。
    const predictedAt = new Date(prediction.predicted_at).getTime();
    const target = draws.find(
      (draw) => new Date(draw.fetched_at).getTime() > predictedAt,
    );
    if (!target) continue; // 还没开奖，等下一轮

    const actualMain = parseNumbers(target.numbers_main);
    const actualSpecial = parseNumbers(target.numbers_special);

    let hits: number | null = null;
    let specialHit: boolean | null = null;
    let brier: number | null = null;
    try {
      const combos = JSON.parse(prediction.top_combos) as number[][];
      const top1 = combos[0] ?? [];
      hits = top1.filter((num) => actualMain.includes(num)).length;
      if (prediction.special_picks) {
        const picks = JSON.parse(prediction.special_picks) as number[];
        specialHit = picks.some((num) => actualSpecial.includes(num));
      }
      if (prediction.probabilities) {
        const probs = JSON.parse(prediction.probabilities) as number[];
        if (Array.isArray(probs)) brier = brierScore(probs, actualMain, mainMin);
      }
    } catch (error) {
      console.error('[model-eval] 解析预测记录失败：', error);
      continue;
    }

    await db.query(
      `UPDATE model_predictions
          SET issue = ?, draw_date = ?, hits = ?, special_hit = ?, brier = ?, scored_at = NOW()
        WHERE id = ?`,
      [
        target.issue,
        target.draw_date,
        hits,
        specialHit === null ? null : specialHit ? 1 : 0,
        brier,
        prediction.id,
      ],
    );
    scored++;
  }
  return scored;
}

/** 一个版本的评测分数：有校准分优先，没有才退回命中数。 */
interface VersionScore {
  avgBrier: number | null;
  avgHits: number | null;
  samples: number;
}

/**
 * 版本之间的排序：校准分小的在前；没有校准分的排在有校准分的后面，
 * 这类版本之间按命中数（大的在前）排；再并列就按样本数多的在前。
 */
function compareVersionScores(a: VersionScore, b: VersionScore): number {
  if (a.avgBrier !== null && b.avgBrier !== null) {
    if (b.avgBrier !== a.avgBrier) return a.avgBrier - b.avgBrier;
  } else if (a.avgBrier !== null) {
    return -1;
  } else if (b.avgBrier !== null) {
    return 1;
  }

  if (a.avgHits !== null && b.avgHits !== null) {
    if (b.avgHits !== a.avgHits) return b.avgHits - a.avgHits;
  } else if (a.avgHits !== null) {
    return -1;
  } else if (b.avgHits !== null) {
    return 1;
  }

  if (b.samples !== a.samples) return b.samples - a.samples;
  return 0;
}

/**
 * 决定保留哪些历史版本。
 *
 * 保留策略是「**最近的几个 + 评分最好的几个**」：
 *   · 最近 `recentToKeep` 个无条件保留 —— 它们才刚训出来，还没被评测过，
 *     按评分排会被立刻删掉；
 *   · 剩下的名额按**评分**择优：主排序是 Brier 校准分（越小越好），
 *     没有校准分的老记录退回按平均命中个数（越大越好）。
 */
export async function selectVersionsToKeep(
  db: Db,
  gameCode: GameCode,
  keep: number = MAX_MODEL_VERSIONS,
  recentToKeep: number = 3,
): Promise<{ keep: string[]; remove: string[] }> {
  const versions = listModelVersions(gameCode); // 新的在前
  if (versions.length <= keep) return { keep: versions, remove: [] };

  const [rows] = await db.query(
    `SELECT version,
            AVG(brier) AS avg_brier,
            AVG(hits)  AS avg_hits,
            COUNT(*)   AS samples
       FROM model_predictions
      WHERE game_code = ? AND hits IS NOT NULL AND version <> 'current'
      GROUP BY version`,
    [gameCode],
  );
  const scores = new Map<string, VersionScore>();
  for (const row of rows as Array<Record<string, number | string | null>>) {
    scores.set(String(row.version), {
      avgBrier: row.avg_brier === null || row.avg_brier === undefined ? null : Number(row.avg_brier),
      avgHits: row.avg_hits === null || row.avg_hits === undefined ? null : Number(row.avg_hits),
      samples: Number(row.samples ?? 0),
    });
  }

  const protectedCount = Math.min(recentToKeep, keep);
  const protectedVersions = versions.slice(0, protectedCount);
  const rest = versions.slice(protectedCount);

  const ranked = [...rest].sort((a, b) => {
    const sa = scores.get(a);
    const sb = scores.get(b);
    if (!sa && !sb) return 0; // 都没评分 → 保持原顺序（新的在前）
    if (!sa) return 1; // 没评分的排后面
    if (!sb) return -1;
    return compareVersionScores(sa, sb);
  });

  const kept = [
    ...protectedVersions,
    ...ranked.slice(0, Math.max(0, keep - protectedCount)),
  ];
  const keptSet = new Set(kept);
  return { keep: kept, remove: versions.filter((v) => !keptSet.has(v)) };
}

/** 排行榜的排序键。 */
export type LeaderboardSort = 'brier' | 'hits' | 'samples';

const LEADERBOARD_SORTS: LeaderboardSort[] = ['brier', 'hits', 'samples'];

/** 判断外部传入的排序键是否合法（页面 query 参数用）。 */
export function isLeaderboardSort(raw: string | undefined): raw is LeaderboardSort {
  return raw !== undefined && (LEADERBOARD_SORTS as string[]).includes(raw);
}

/**
 * 模型版本排行榜：按版本聚合历史评测结果。
 *
 * 排序键：
 *   · `brier`   —— 主排序。Brier 校准分越小越准；没有校准分的老记录排在后面，
 *                   内部再按平均命中个数排。
 *   · `hits`    —— 按主号平均命中个数排（大的在前）；命中相同时看校准分。
 *   · `samples` —— 按样本数排（多的在前）；样本相同时看校准分。
 *
 * 三个指标都只说明这批样本上的表现，不是中奖概率。
 */
export async function getModelLeaderboard(
  db: Db,
  gameCode: GameCode,
  sort: LeaderboardSort = 'brier',
): Promise<ModelLeaderboardRow[]> {
  // MySQL 不允许在 ORDER BY 里对聚合别名做表达式（"reference to group function"），
  // 所以每种排序都直接写聚合表达式本身。
  const orderBy: Record<LeaderboardSort, string> = {
    brier: '(AVG(brier) IS NULL) ASC, AVG(brier) ASC, AVG(hits) DESC, COUNT(*) DESC',
    hits: 'AVG(hits) DESC, (AVG(brier) IS NULL) ASC, AVG(brier) ASC, COUNT(*) DESC',
    samples: 'COUNT(*) DESC, (AVG(brier) IS NULL) ASC, AVG(brier) ASC, AVG(hits) DESC',
  };

  const [rows] = await db.query(
    `SELECT version, is_current, COUNT(*) AS samples, AVG(hits) AS avg_hits,
            AVG(brier) AS avg_brier,
            SUM(COALESCE(special_hit, 0)) AS special_hits
       FROM model_predictions
      WHERE game_code = ? AND hits IS NOT NULL
      GROUP BY version, is_current
      ORDER BY ${orderBy[sort]}`,
    [gameCode],
  );

  const labels = new Map(listUsableModels(gameCode).map((m) => [m.version, m.label]));
  return (rows as Array<Record<string, number | string | null>>).map((row) => {
    const version = String(row.version);
    return {
      version,
      label: labels.get(version) ?? (version === 'current' ? '当前模型' : `版本 ${version}`),
      isCurrent: row.is_current === 1,
      samples: Number(row.samples ?? 0),
      avgHits: row.avg_hits === null || row.avg_hits === undefined ? null : Number(row.avg_hits),
      avgBrier: row.avg_brier === null || row.avg_brier === undefined ? null : Number(row.avg_brier),
      specialHits: Number(row.special_hits ?? 0),
    };
  });
}

/**
 * 清理历史预测记录：只保留最近 PREDICTION_KEEP_ISSUES 期，外加清理长期没打分的。
 *
 * 两类垃圾：
 *   1. 已打分但超出最近十期的 —— 逐期对比用不到，留着只让表变大。
 *   2. 一直没打分的（超过 PENDING_MAX_AGE_DAYS 天）—— 对应期多半没入库，
 *      再等也没意义。
 *
 * 返回删掉的行数（两类合计）。
 */
export async function pruneOldPredictions(
  db: Db,
  gameCode: GameCode,
  keepIssues: number = PREDICTION_KEEP_ISSUES,
): Promise<number> {
  const keep = Math.max(1, Math.floor(keepIssues));

  // 1) 已打分但不在最近 N 期内的。
  //    MySQL 不允许 DELETE 的子查询直接引用同一张表 → 包一层派生表。
  const [scored] = await db.query(
    `DELETE FROM model_predictions
      WHERE game_code = ?
        AND issue IS NOT NULL
        AND issue NOT IN (
          SELECT issue FROM (
            SELECT DISTINCT issue
              FROM model_predictions
             WHERE game_code = ? AND issue IS NOT NULL AND scored_at IS NOT NULL
             ORDER BY issue DESC
             LIMIT ?
          ) recent
        )`,
    [gameCode, gameCode, keep],
  );

  // 2) 长期没打分的（还没对上开奖的）。
  const [pending] = await db.query(
    `DELETE FROM model_predictions
      WHERE game_code = ?
        AND scored_at IS NULL
        AND predicted_at < DATE_SUB(NOW(), INTERVAL ? DAY)`,
    [gameCode, PENDING_MAX_AGE_DAYS],
  );

  const removed =
    ((scored as { affectedRows?: number }).affectedRows ?? 0) +
    ((pending as { affectedRows?: number }).affectedRows ?? 0);
  return removed;
}

/** 一个模型在一期上的预测与得分（对比表的一格）。 */
export interface IssueCompareCell {
  version: string;
  label: string;
  isCurrent: boolean;
  /** Top1 组合的主号。 */
  numbers: number[];
  /** Top1 组合的特别号。 */
  special: number[];
  /** 命中的主号个数（未打分时 null）。 */
  hits: number | null;
  /** 特别号是否命中（未打分或无特别号时 null）。 */
  specialHit: boolean | null;
  /** Brier 校准分（未打分时 null）。 */
  brier: number | null;
}

/** 一期的对比：行头是这期的实际号码，格子是各模型的预测。 */
export interface IssueCompareRow {
  issue: string;
  drawDate: string;
  /** 实际开奖的主号。 */
  actualMain: number[];
  /** 实际开奖的特别号。 */
  actualSpecial: number[];
  cells: IssueCompareCell[];
}

/**
 * 最近 N 期的**逐期对比**：每一期一行，每个模型版本一格。
 *
 * 与排行榜（getModelLeaderboard，按版本聚合）互补：排行榜回答「哪个模型更准」，
 * 这里回答「具体到某一期，各模型分别猜了什么、命中几个」。
 */
export async function getIssueComparison(
  db: Db,
  gameCode: GameCode,
  limit: number = PREDICTION_KEEP_ISSUES,
): Promise<IssueCompareRow[]> {
  const keep = Math.max(1, Math.min(100, Math.floor(limit)));

  // 最近 N 期（只取已打分的 —— 没开奖的期没有可比的东西）
  const [issueRows] = await db.query(
    `SELECT issue, MAX(draw_date) AS draw_date
       FROM model_predictions
      WHERE game_code = ? AND issue IS NOT NULL AND scored_at IS NOT NULL
      GROUP BY issue
      ORDER BY issue DESC
      LIMIT ?`,
    [gameCode, keep],
  );
  const issues = (issueRows as Array<{ issue: string; draw_date: string }>)
    .filter((row) => row.issue);
  if (issues.length === 0) return [];

  const issueList = issues.map((row) => row.issue);
  const placeholders = issueList.map(() => '?').join(', ');

  // 这些期里各模型的预测与得分
  const [predRows] = await db.query(
    `SELECT version, is_current, issue, top_combos, special_picks, hits, special_hit, brier
       FROM model_predictions
      WHERE game_code = ? AND issue IN (${placeholders})
      ORDER BY issue DESC, is_current DESC, version ASC`,
    [gameCode, ...issueList],
  );
  const predictions = predRows as Array<{
    version: string;
    is_current: number;
    issue: string;
    top_combos: string;
    special_picks: string | null;
    hits: number | null;
    special_hit: number | null;
    brier: number | null;
  }>;

  // 实际开奖号码（行头）
  const [drawRows] = await db.query(
    `SELECT issue, numbers_main, numbers_special
       FROM draws
      WHERE game_code = ? AND issue IN (${placeholders})`,
    [gameCode, ...issueList],
  );
  const actuals = new Map<string, { main: number[]; special: number[] }>();
  for (const row of drawRows as Array<{
    issue: string;
    numbers_main: string;
    numbers_special: string;
  }>) {
    actuals.set(row.issue, {
      main: parseNumbers(row.numbers_main),
      special: parseNumbers(row.numbers_special),
    });
  }

  const labels = new Map(listUsableModels(gameCode).map((m) => [m.version, m.label]));

  return issues.map((row) => {
    const cells: IssueCompareCell[] = predictions
      .filter((pred) => pred.issue === row.issue)
      .map((pred) => {
        const combos = parseCombos(pred.top_combos);
        const top1 = combos[0] ?? [];
        return {
          version: pred.version,
          label: labels.get(pred.version)
            ?? (pred.version === 'current' ? '当前模型' : `版本 ${pred.version}`),
          isCurrent: pred.is_current === 1,
          numbers: top1,
          special: pred.special_picks ? parseNumbers(pred.special_picks) : [],
          hits: pred.hits,
          specialHit: pred.special_hit === null || pred.special_hit === undefined
            ? null
            : pred.special_hit === 1,
          brier: pred.brier,
        };
      });
    const actual = actuals.get(row.issue);
    return {
      issue: row.issue,
      drawDate: row.draw_date,
      actualMain: actual?.main ?? [],
      actualSpecial: actual?.special ?? [],
      cells,
    };
  });
}

/** 解析 top_combos（JSON 的号码数组数组）。 */
function parseCombos(raw: string): number[][] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((combo): combo is unknown[] => Array.isArray(combo))
      .map((combo) => combo.map(Number).filter((n) => Number.isFinite(n)));
  } catch {
    return [];
  }
}

function parseNumbers(raw: string): number[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((n) => Number(n)).filter((n) => Number.isFinite(n));
  } catch {
    return [];
  }
}
