// src/lib/predict/version-eval.ts
//
// 模型版本评测：预测时把历史模型一起跑一遍，开奖后回填命中，算出「哪个版本最准」。
//
// 流程：
//   1. 预测（runPredict）时，除了当前模型，还用每个历史版本各跑一次，
//      把推荐组合写进 model_predictions（此时还没开奖，命中数为空）。
//   2. 采集到新一期开奖后，evaluatePendingPredictions 把「预测时间之后的第一期」
//      找出来，用真实号码给这些预测打分（主号命中个数、特别号是否命中）。
//   3. getModelLeaderboard 按版本聚合平均命中数 → 排行榜。
//
// 注意：这里衡量的是「历史模型在真实开奖上的命中」，不是任何意义上的中奖概率。
// 彩票每期独立随机，命中个数高只说明这批样本上的表现，不能外推。

import type { Db } from '../db/client';
import { DlProvider } from './providers/DlProvider';
import { listUsableModels, MAX_MODEL_VERSIONS } from './model-versions';
import { listModelVersions } from './model-paths';
import type { GameCode } from '../../../app/lib/games';

/** 一次预测里记录每个版本的前几组推荐。 */
const RECORDED_COMBO_COUNT = 3;

export interface VersionPredictionInput {
  gameCode: GameCode;
  draws: number[][];
  maxNum: number;
  pickCount: number;
  /** 当前模型算出的推荐组合（真实号码，用于第一行记录）。 */
  topCombos: number[][];
  specialPicks: number[];
}

export interface ModelLeaderboardRow {
  version: string;
  label: string;
  isCurrent: boolean;
  /** 打过分的历史版本才进榜；当前模型也要靠上面的记录才有分数 */
  samples: number;
  avgHits: number | null;
  specialHits: number | null;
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
      let combos: number[][];
      if (model.isCurrent) {
        // 当前模型的推荐已经算好了，直接用，不重复推理。
        combos = input.topCombos;
      } else {
        const provider = new DlProvider(input.gameCode, { modelPath: model.modelPath });
        const logits = await provider.score({
          gameCode: input.gameCode,
          draws: input.draws,
          maxNum: input.maxNum,
          pickCount: input.pickCount,
        });
        combos = topCombosFromScores(logits, input.maxNum, input.pickCount);
      }

      await db.query(
        `INSERT INTO model_predictions
           (game_code, version, is_current, top_combos, special_picks)
         VALUES (?, ?, ?, ?, ?)`,
        [
          input.gameCode,
          model.version,
          model.isCurrent ? 1 : 0,
          JSON.stringify(combos.slice(0, RECORDED_COMBO_COUNT)),
          JSON.stringify(input.specialPicks),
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
 */
function topCombosFromScores(scores: number[], maxNum: number, pickCount: number): number[][] {
  const ranked = scores
    .map((score, index) => ({ num: index + 1, score }))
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
 * 给该预测打分：Top1 组合命中了几个主号、特别号是否命中。
 *
 * 返回本次打分的条数。
 */
export async function evaluatePendingPredictions(db: Db, gameCode: GameCode): Promise<number> {
  const [pendingRows] = await db.query(
    `SELECT id, version, is_current, predicted_at, top_combos, special_picks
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
    try {
      const combos = JSON.parse(prediction.top_combos) as number[][];
      const top1 = combos[0] ?? [];
      hits = top1.filter((num) => actualMain.includes(num)).length;
      if (prediction.special_picks) {
        const picks = JSON.parse(prediction.special_picks) as number[];
        specialHit = picks.some((num) => actualSpecial.includes(num));
      }
    } catch (error) {
      console.error('[model-eval] 解析预测记录失败：', error);
      continue;
    }

    await db.query(
      `UPDATE model_predictions
          SET issue = ?, draw_date = ?, hits = ?, special_hit = ?, scored_at = NOW()
        WHERE id = ?`,
      [target.issue, target.draw_date, hits, specialHit === null ? null : specialHit ? 1 : 0, prediction.id],
    );
    scored++;
  }
  return scored;
}

/**
 * 决定保留哪些历史版本。
 *
 * 保留策略是「**最近的几个 + 评分最好的几个**」：
 *   · 最近 `recentToKeep` 个无条件保留 —— 它们才刚训出来，还没被评测过，
 *     按评分排会被立刻删掉；
 *   · 剩下的名额按**评分**（历史平均命中个数）从高到低填。
 *
 * 没有评分的版本排在有评分的后面（按时间，新的在前）。
 * 评分相同时样本多的优先。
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
    `SELECT version, AVG(hits) AS avg_hits, COUNT(*) AS samples
       FROM model_predictions
      WHERE game_code = ? AND hits IS NOT NULL AND version <> 'current'
      GROUP BY version`,
    [gameCode],
  );
  const scores = new Map<string, { avg: number; samples: number }>();
  for (const row of rows as Array<Record<string, number | string>>) {
    scores.set(String(row.version), {
      avg: Number(row.avg_hits ?? 0),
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
    if (sb.avg !== sa.avg) return sb.avg - sa.avg; // 评分高的在前
    if (sb.samples !== sa.samples) return sb.samples - sa.samples;
    return 0;
  });

  const kept = [
    ...protectedVersions,
    ...ranked.slice(0, Math.max(0, keep - protectedCount)),
  ];
  const keptSet = new Set(kept);
  return { keep: kept, remove: versions.filter((v) => !keptSet.has(v)) };
}

/**
 * 模型版本排行榜：按版本聚合历史命中情况。
 *
 * 「平均命中个数」高只说明这批样本上表现好，不是中奖概率。
 */
export async function getModelLeaderboard(
  db: Db,
  gameCode: GameCode,
): Promise<ModelLeaderboardRow[]> {
  const [rows] = await db.query(
    `SELECT version, is_current, COUNT(*) AS samples, AVG(hits) AS avg_hits,
            SUM(COALESCE(special_hit, 0)) AS special_hits
       FROM model_predictions
      WHERE game_code = ? AND hits IS NOT NULL
      GROUP BY version, is_current
      ORDER BY avg_hits DESC, samples DESC`,
    [gameCode],
  );

  const labels = new Map(listUsableModels(gameCode).map((m) => [m.version, m.label]));
  return (rows as Array<Record<string, number | string>>).map((row) => {
    const version = String(row.version);
    return {
      version,
      label: labels.get(version) ?? (version === 'current' ? '当前模型' : `版本 ${version}`),
      isCurrent: row.is_current === 1,
      samples: Number(row.samples ?? 0),
      avgHits: row.avg_hits === null ? null : Number(row.avg_hits),
      specialHits: Number(row.special_hits ?? 0),
    };
  });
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
