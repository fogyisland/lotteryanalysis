// src/lib/predict/version-eval.ts
//
// 模型版本评测：预测时把历史模型一起跑一遍，开奖后回填命中与校准分，
// 算出「哪个模型最准」。
//
// 流程：
//   1. 预测（runPredict）时，除了当前模型，还用每个历史版本各跑一次，
//      把「该版本自己的逐号概率分布」和推荐组合写进 model_predictions
//      （此时还没开奖，命中数与 Brier 分为空）。
//   2. 采集到新一期开奖后，evaluatePendingPredictions 把每条预测按 target_issue
//      （没有时退回「预测日之后的第一期」）找出来，用真实号码给这些预测打分
//      （主号命中个数、特别号是否命中、Brier 校准分）。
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
import {
  currentModelVersionId,
  listUsableModels,
  MAX_MODEL_VERSIONS,
} from './model-versions';
import { listModelVersions, type ModelZone } from './model-paths';
import { normalizeLogits, scoreShape, straightHitCount, brierScoreShaped } from './shape';
import { GAME_META } from './game-meta';
import { getGameDefinition } from '../lottery/catalog';
import { multisetHitCount } from './match';
import type { GameCode } from '../../../app/lib/games';
import type { PlayMode } from './types';

/** 一次预测里记录每个版本的前几组推荐。 */
const RECORDED_COMBO_COUNT = 3;

/**
 * 统计基线两路的固定「伪版本」标识与展示名。
 *
 * 它们和 LSTM 各版本一起写进 model_predictions，开奖后同样回填命中/Brier，
 * 于是排行榜与逐期对比里能直接看到「贝叶斯 / 马尔可夫 vs 深度学习」的对照。
 */
export const BRANCH_LABELS: Record<string, string> = {
  bayes: '贝叶斯基线',
  markov: '马尔可夫基线',
};

/**
 * 每个彩种保留最近多少期的预测记录。
 *
 * 10 期时每个版本最多 10 个样本，Brier 差 0.01 以内基本是噪声；30 期才能
 * 让「校准更好的模型」稳定浮出来，同时表增长仍然可控（每期 × 版本数行）。
 * 逐期对比与版本排行共用这个窗口。
 */
export const PREDICTION_KEEP_ISSUES = 30;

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
  /** 一注几个号（记录组合用）：快乐8 按玩法（选十 = 10）。 */
  pickCount: number;
  /**
   * 一期**开**几个号（概率量级用）：快乐8 每期开 20 个。
   *
   * 与 pickCount 是两回事 —— 记录里的组合按「一注几个号」，
   * 而 provider 的概率口径按「一期开几个号」。
   * 缺省 = pickCount。
   */
  drawPickCount?: number;
  /**
   * 当前模型的原始 logits —— 用来算当前模型的概率分布，避免重复推理。
   *
   * 用户在预测页选了历史版本时，主流程跑的不是当前模型，调用方拿不出这份
   * logits，就留空：记录时会自己加载当前模型补算一次。
   */
  dlLogits?: number[];
  /**
   * 贝叶斯 / 马尔可夫两路已归一化的逐号概率（索引空间）。
   *
   * 传入后会把这两路作为固定「伪版本」（bayes / markov）一起记录，
   * 与 LSTM 各版本在同一期开奖上对照命中与 Brier。缺省则不记录这两路。
   */
  bayesProbs?: number[];
  markovProbs?: number[];
  /**
   * 调用方已经算好的各版本 logits（键 = 版本标识）。
   *
   * 用户在预测页选了某个历史版本时，主流程跑的就是那一份模型；记录时直接
   * 复用这次推理结果，不必再跑一遍。
   */
  precomputedLogits?: Record<string, number[]>;
  /** 号码下界（数字型彩种 3D/排列3/排列5/七星彩 是 0）。 */
  mainMin: number;
  /** 按位建模的位数；缺省 1 = 袋模型。 */
  positions?: number;
  /** 记录组合时使用的玩法口径（直选按位拼接，组选折叠成多重集）。 */
  playMode?: PlayMode;
  specialPicks: number[];
  /**
   * 这次预测针对的期号（还没开奖时先记下来）。
   *
   * 开奖后 `evaluatePendingPredictions` 会把真正的期号写进 issue；
   * 在那之前，target_issue 让「待开奖」的预测也能按期归组，
   * 逐期对比表里立刻能看见各版本对这一期的分歧。
   */
  targetIssue?: string | null;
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
  positions: number = 1,
): number | null {
  if (probabilities.length === 0) return null;
  if (positions > 1) {
    // 概率数组的长度必须是「位数 × 号码池」的整数倍。
    //
    // 老模型留下的历史预测记录会不满足：比如福彩3D 原来是袋模型（概率长度 10），
    // 现在按位建模（3 位 × 10 = 30）→ 10/3 不是整数 → 池大小算成小数 →
    // 索引越界 → brier 变 NaN → 写库报「Unknown column 'NaN' in 'field list'」，
    // 而且一条坏记录会**中断整批评测**（侧栏的命中/Brier 永远不更新）。
    // 形状对不上就不算 Brier（留 null），命中数照常回填。
    if (probabilities.length % positions !== 0) return null;
    const shape = scoreShape(probabilities.length / positions, positions);
    const indexed = actualNumbers.map((value) => value - mainMin + 1);
    const score = brierScoreShaped(probabilities, indexed, shape);
    return Number.isFinite(score) ? score : null;
  }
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
  let recorded = 0;

  // 统计基线两路（贝叶斯 / 马尔可夫）：不依赖模型文件，只要有概率就记录。
  for (const [version, probs] of [
    ['bayes', input.bayesProbs],
    ['markov', input.markovProbs],
  ] as const) {
    if (!probs || probs.length === 0) continue;
    try {
      const combos = topCombosFromScores(
        probs, input.mainMin, input.pickCount, input.positions ?? 1, input.playMode ?? 'straight',
      );
      await db.query(
        `INSERT INTO model_predictions
           (game_code, version, is_current, top_combos, special_picks, probabilities, target_issue)
         VALUES (?, ?, 0, ?, ?, ?, ?)`,
        [
          input.gameCode,
          version,
          JSON.stringify(combos.slice(0, RECORDED_COMBO_COUNT)),
          JSON.stringify(input.specialPicks),
          JSON.stringify(probs),
          input.targetIssue ?? null,
        ],
      );
      recorded++;
    } catch (error) {
      console.error(`[model-eval] 基线 ${version} 记录失败，跳过：`, error);
    }
  }

  // LSTM 各版本（当前 + 历史）。
  const models = listUsableModels(input.gameCode);
  for (const model of models) {
    try {
      let logits: number[] | undefined;
      if (model.isCurrent) {
        // 当前模型的 logits 已经在主流程里算好了，直接用，不重复推理。
        logits = input.dlLogits;
      } else {
        logits = input.precomputedLogits?.[model.version];
      }
      if (!logits) {
        const provider = new DlProvider(input.gameCode, { modelPath: model.modelPath });
        try {
          logits = await provider.score({
            gameCode: input.gameCode,
            draws: input.draws,
            maxNum: input.maxNum,
            // provider 用「一期开几个号」（概率量级），组合用「一注几个号」
            pickCount: input.drawPickCount ?? input.pickCount,
            positions: input.positions,
          });
        } finally {
          // 必须释放引用：DlProvider 的模型是**进程级共享**的，只断引用不销毁
          // 模型本体。漏掉这一句，这个版本的模型就永远算「有人在用」，
          // 缓存满 8 个之后再也淘汰不掉（RSS 只涨不落）。
          provider.dispose();
        }
      }

      const shape = scoreShape(input.maxNum, input.positions);
      const probabilities = normalizeLogits(logits, shape, EVAL_TEMPERATURE);
      const combos = topCombosFromScores(
        probabilities,
        input.mainMin,
        input.pickCount,
        input.positions ?? 1,
        input.playMode ?? 'straight',
      );

      await db.query(
        `INSERT INTO model_predictions
           (game_code, version, is_current, top_combos, special_picks, probabilities, target_issue)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          input.gameCode,
          model.version,
          model.isCurrent ? 1 : 0,
          JSON.stringify(combos.slice(0, RECORDED_COMBO_COUNT)),
          JSON.stringify(input.specialPicks),
          JSON.stringify(probabilities),
          input.targetIssue ?? null,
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
export function topCombosFromScores(
  scores: number[],
  mainMin: number,
  pickCount: number,
  positions: number,
  playMode: PlayMode,
): number[][] {
  if (positions > 1 && playMode === 'straight') {
    const poolSize = scores.length / positions;
    const combo: number[] = [];
    for (let position = 0; position < positions; position++) {
      const start = position * poolSize;
      let bestIndex = 0;
      for (let i = 1; i < poolSize; i++) {
        if (scores[start + i]! > scores[start + bestIndex]!) bestIndex = i;
      }
      combo.push(mainMin + bestIndex);
    }
    return [combo];
  }

  const poolSize = positions > 1 ? scores.length / positions : scores.length;
  const bag = positions > 1
    ? new Array(poolSize).fill(0).map((_, index) => {
      let sum = 0;
      for (let position = 0; position < positions; position++) {
        sum += scores[position * poolSize + index]!;
      }
      return sum;
    })
    : scores;

  const ranked = bag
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
  predicted_at: string | Date;
  top_combos: string;
  special_picks: string | null;
  probabilities: string | null;
  target_issue: string | null;
}

interface DrawRow {
  issue: string;
  draw_date: string;
  numbers_main: string;
  numbers_special: string;
}

function parseLocalDate(value: string | Date): Date | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 本地时区的 "YYYY-MM-DD"（predicted_at 是本地时间，draw_date 也是日期串）。 */
function localDateKey(value: string | Date): string {
  const date = parseLocalDate(value);
  if (!date) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 只取日期部分，兼容带时间的脏值。 */
function drawDateKey(draw: DrawRow): string {
  return String(draw.draw_date).slice(0, 10);
}

/** 某期开奖的实际开奖时刻（本地时区）。 */
function drawMomentOf(draw: DrawRow, drawTime: string): Date | null {
  const [year, month, day] = drawDateKey(draw).split('-').map(Number);
  const [hh, mm] = drawTime.split(':').map(Number);
  if (![year, month, day, hh, mm].every((n) => n !== undefined && Number.isFinite(n))) return null;
  return new Date(year!, month! - 1, day!, hh!, mm!, 0, 0);
}

/**
 * 给还没打分的预测补分。
 *
 * 「预测针对哪一期」优先用预测时记下的 `target_issue`；老记录没有它时才退回
 * 「预测日之后的第一期开奖」。找到之后，用真实号码给该预测打分：Top1 组合
 * 命中了几个主号、特别号是否命中、概率分布的 Brier 分。
 *
 * 顺手自愈：`issue` 与 `target_issue` 不一致的已打分记录说明当初配错了期
 * （例如 fetched_at 被补采刷新后错配到更早的期），会按 target_issue 重算。
 *
 * 返回本次打分（含重算）的条数。
 */
export async function evaluatePendingPredictions(db: Db, gameCode: GameCode): Promise<number> {
  const meta = GAME_META[gameCode];
  const mainMin = meta?.mainMin ?? 1;
  const positional = meta?.positional ?? false;
  const positions = positional ? meta.mainPick : 1;

  const [pendingRows] = await db.query(
    `SELECT id, version, is_current, predicted_at, top_combos, special_picks,
            probabilities, target_issue
       FROM model_predictions
      WHERE game_code = ?
        AND (
          scored_at IS NULL
          OR (target_issue IS NOT NULL AND issue IS NOT NULL AND issue <> target_issue)
        )
      ORDER BY predicted_at ASC`,
    [gameCode],
  );
  const pending = pendingRows as PendingPrediction[];
  if (pending.length === 0) return 0;

  const [drawRows] = await db.query(
    `SELECT issue, draw_date, numbers_main, numbers_special
       FROM draws
      WHERE game_code = ?
      ORDER BY draw_date ASC`,
    [gameCode],
  );
  const draws = drawRows as DrawRow[];
  if (draws.length === 0) return 0;
  const drawsByIssue = new Map(draws.map((draw) => [draw.issue, draw]));
  const drawTime = getGameDefinition(gameCode)?.drawSchedule.drawTime ?? null;

  let scored = 0;
  for (const prediction of pending) {
    // 目标期号在预测时就记下来了，是唯一可靠的锚点。
    //
    // 以前按「fetched_at > predicted_at 的第一期」找，但 fetched_at 记的是
    // **最近一次采集时间**：补采 / 重采会把旧期的 fetched_at 全部刷新成现在，
    // 于是旧预测会被错配到更早的期（drawn 之后才预测），同一版本的多个目标期
    // 还会挤到同一期里互相覆盖 —— 界面上那几期就「消失」了。
    //
    // 没有 target_issue 的老记录才退回按开奖日期找：预测当天或之后的第一期。
    const predictedAt = parseLocalDate(prediction.predicted_at);
    if (!predictedAt) continue;
    const predictedDate = localDateKey(predictedAt);
    const target = prediction.target_issue
      ? drawsByIssue.get(prediction.target_issue)
      : draws.find((draw) => drawDateKey(draw) >= predictedDate);
    if (!target) continue; // 还没开奖，等下一轮
    // 目标期必须**确实在预测之后开奖**：期号推算可能因未采集的当期而偏差，
    // 不能拿预测之前（或同一时刻）已开出的期给预测打分 —— 那会把原本正确
    // 的记录自愈成错误分数。
    if (drawTime) {
      const moment = drawMomentOf(target, drawTime);
      if (!moment || moment.getTime() <= predictedAt.getTime()) continue;
    } else if (drawDateKey(target) < predictedDate) {
      continue;
    }

    const actualMain = parseNumbers(target.numbers_main);
    const actualSpecial = parseNumbers(target.numbers_special);

    let hits: number | null = null;
    let specialHit: boolean | null = null;
    let brier: number | null = null;
    try {
      const combos = JSON.parse(prediction.top_combos) as number[][];
      const top1 = combos[0] ?? [];
      // 数字型彩种按位直选：位置与数字同时相同才算命中。
      // 非数字型彩种仍按多重集（一注内互异，等价于集合）。
      hits = positional ? straightHitCount(top1, actualMain) : multisetHitCount(top1, actualMain);
      if (prediction.special_picks) {
        const picks = JSON.parse(prediction.special_picks) as number[];
        specialHit = picks.some((num) => actualSpecial.includes(num));
      }
      if (prediction.probabilities) {
        const probs = JSON.parse(prediction.probabilities) as number[];
        if (Array.isArray(probs)) brier = brierScore(probs, actualMain, mainMin, positions);
      }
    } catch (error) {
      console.error('[model-eval] 解析预测记录失败：', error);
      continue;
    }

    // ⚠ **brier 必须是有限数**。
    //
    // 坏模型留下的历史预测记录里存着 NaN 概率（融合分数 NaN → 存进
    // model_predictions.probabilities）→ 算出来的 brier 也是 NaN。
    // NaN 不是合法的 SQL 数值字面量，直接写库会报
    // 「Unknown column 'NaN' in 'field list'」——
    // 而这个异常会**中断整批评测**（后面的记录全评不上），
    // 侧栏的「最近一期各版本预测 / 命中 / Brier」就永远停在旧记录。
    if (brier !== null && !Number.isFinite(brier)) brier = null;

    // 单条写库失败只跳过这一条，不能让整批评测中断。
    try {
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
    } catch (error) {
      console.error('[model-eval] 写入评分失败（跳过这一条，不中断整批）：', error);
    }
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
  zone: ModelZone = 'main',
): Promise<{ keep: string[]; remove: string[] }> {
  const versions = listModelVersions(gameCode, zone); // 新的在前
  if (versions.length <= keep) return { keep: versions, remove: [] };

  const protectedCount = Math.min(recentToKeep, keep);
  const protectedVersions = versions.slice(0, protectedCount);

  // 特别号区的版本没有单独的预测记录（model_predictions 只记主号区），
  // 没有评分可参考，只能按「最近的几个」保留。
  if (zone === 'special') {
    const kept = protectedVersions;
    const keptSet = new Set(kept);
    return { keep: kept, remove: versions.filter((v) => !keptSet.has(v)) };
  }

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
  const currentVersion = currentModelVersionId(gameCode);
  return (rows as Array<Record<string, number | string | null>>).map((row) => {
    const version = String(row.version);
    return {
      version,
      label: labels.get(version)
        ?? BRANCH_LABELS[version]
        ?? (version === 'current' ? '当前模型（旧记录）' : `版本 ${version}`),
      // 「当前」必须按**现在的**当前模型算，不能信记录时的 is_current：
      // 重训后老版本的 is_current 仍是 1，用它会一直挂着「当前」徽章。
      isCurrent: version === currentVersion,
      samples: Number(row.samples ?? 0),
      avgHits: row.avg_hits === null || row.avg_hits === undefined ? null : Number(row.avg_hits),
      avgBrier: row.avg_brier === null || row.avg_brier === undefined ? null : Number(row.avg_brier),
      specialHits: Number(row.special_hits ?? 0),
    };
  });
}

/**
 * 清理历史预测记录：只保留最近 PREDICTION_KEEP_ISSUES 期。
 *
 * 三类要清掉的：
 *   1. 超出最近 N 期的 —— 逐期对比用不到，留着只让表变大。
 *   2. 同一期同一版本的重复记录 —— 同一期跑多次预测会写多行，
 *      对比表与排行榜都只该看**最后一次**（同一期的多次预测是相关样本，
 *      当成多个样本会把权重带偏）。
 *   3. 长期没打分的（超过 PENDING_MAX_AGE_DAYS 天）—— 对应期多半没入库，
 *      再等也没意义。
 *
 * 归组用的期号 = COALESCE(issue, target_issue)：已打分的有 issue，
 * 待开奖的用预测时记下的 target_issue。
 *
 * 返回删掉的行数（合计）。
 */
export async function pruneOldPredictions(
  db: Db,
  gameCode: GameCode,
  keepIssues: number = PREDICTION_KEEP_ISSUES,
): Promise<number> {
  const keep = Math.max(1, Math.floor(keepIssues));

  // 要留的行：最近 N 期里，每个（版本, 期号）最新的一条。
  // 注意 GROUP BY 里不能带非聚合列（MySQL 的 only_full_group_by 会拒绝），
  // 所以先在派生表里算好每组的 MAX(id)。
  const [keepRows] = await db.query(
    `SELECT keep_id FROM (
       SELECT MAX(id) AS keep_id, version, grp FROM (
         SELECT id, version, COALESCE(issue, target_issue) AS grp
           FROM model_predictions
          WHERE game_code = ? AND COALESCE(issue, target_issue) IS NOT NULL
       ) x
       GROUP BY version, grp
     ) y
     WHERE grp IN (
       SELECT grp FROM (
         SELECT DISTINCT COALESCE(issue, target_issue) AS grp
           FROM model_predictions
          WHERE game_code = ? AND COALESCE(issue, target_issue) IS NOT NULL
          ORDER BY grp DESC
          LIMIT ?
       ) w
     )`,
    [gameCode, gameCode, keep],
  );
  const keepIds = (keepRows as Array<{ keep_id: number }>).map((row) => Number(row.keep_id));

  let removed = 0;
  if (keepIds.length > 0) {
    const placeholders = keepIds.map(() => '?').join(', ');
    const [deleted] = await db.query(
      `DELETE FROM model_predictions
        WHERE game_code = ?
          AND COALESCE(issue, target_issue) IS NOT NULL
          AND id NOT IN (${placeholders})`,
      [gameCode, ...keepIds],
    );
    removed += (deleted as { affectedRows?: number }).affectedRows ?? 0;
  }

  // 长期没打分的（还没对上开奖的，且没有目标期号的旧记录）。
  const [pending] = await db.query(
    `DELETE FROM model_predictions
      WHERE game_code = ?
        AND scored_at IS NULL
        AND COALESCE(issue, target_issue) IS NULL
        AND predicted_at < DATE_SUB(NOW(), INTERVAL ? DAY)`,
    [gameCode, PENDING_MAX_AGE_DAYS],
  );
  removed += (pending as { affectedRows?: number }).affectedRows ?? 0;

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
 *
 * 期号归组用 COALESCE(issue, target_issue)：
 *   · 已开奖的 → issue（真实期号）
 *   · 待开奖的 → target_issue（预测时记下的目标期号），这一行没有实际号码，
 *     实际列留空并标「待开奖」。
 * 同一期同一版本有多条记录时，只取**最新**那条。
 */
export async function getIssueComparison(
  db: Db,
  gameCode: GameCode,
  limit: number = PREDICTION_KEEP_ISSUES,
): Promise<IssueCompareRow[]> {
  const keep = Math.max(1, Math.min(100, Math.floor(limit)));

  // 最近 N 期（按期号归组）
  const [issueRows] = await db.query(
    `SELECT grp AS issue, MAX(draw_date) AS draw_date FROM (
       SELECT COALESCE(issue, target_issue) AS grp, draw_date
         FROM model_predictions
        WHERE game_code = ? AND COALESCE(issue, target_issue) IS NOT NULL
     ) g
     GROUP BY grp
     ORDER BY grp DESC
     LIMIT ?`,
    [gameCode, keep],
  );
  const issues = (issueRows as Array<{ issue: string; draw_date: string | null }>)
    .filter((row) => row.issue);
  if (issues.length === 0) return [];

  const issueList = issues.map((row) => row.issue);
  const placeholders = issueList.map(() => '?').join(', ');

  // 这些期里各模型的预测与得分（同一期同一版本取最新一条）
  const [predRows] = await db.query(
    `SELECT version, is_current, issue, target_issue, top_combos, special_picks,
            hits, special_hit, brier
       FROM model_predictions
      WHERE game_code = ? AND COALESCE(issue, target_issue) IN (${placeholders})
      ORDER BY id ASC`,
    [gameCode, ...issueList],
  );
  const predictions = predRows as Array<{
    version: string;
    is_current: number;
    issue: string;
    target_issue: string | null;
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
    // 同一期同一版本：取最新一条（id 最大）
    const latestByVersion = new Map<string, (typeof predictions)[number]>();
    for (const pred of predictions) {
      const grp = pred.issue ?? pred.target_issue ?? '';
      if (grp !== row.issue) continue;
      const prev = latestByVersion.get(pred.version);
      if (!prev) {
        latestByVersion.set(pred.version, pred);
        continue;
      }
      // ORDER BY id ASC → 后来的覆盖先来的
      latestByVersion.set(pred.version, pred);
    }

    const cells: IssueCompareCell[] = [...latestByVersion.values()].map((pred) => {
      const combos = parseCombos(pred.top_combos);
      const top1 = combos[0] ?? [];
      return {
        version: pred.version,
        label: labels.get(pred.version)
          ?? BRANCH_LABELS[pred.version]
          ?? (pred.version === 'current' ? '当前模型（旧记录）' : `版本 ${pred.version}`),
        // 逐期对比看的是「当时」：这一行记录时它确实是当前模型。
        // （排行榜才需要按现在的当前模型重算徽章，见 getModelLeaderboard。）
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
      drawDate: row.draw_date ?? '',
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
