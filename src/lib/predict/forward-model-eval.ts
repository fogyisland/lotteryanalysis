import type { GameCode } from '../../../app/lib/games';
import type { Db } from '../db/client';
import { DlProvider } from './providers/DlProvider';
import { BayesProvider } from './providers/BayesProvider';
import { brierScoreShaped, scoreShape } from './shape';
import type { ModelTrainingMeta } from './types';

export interface ForwardDraw {
  issue: string;
  drawDate: string;
  numbers: number[];
}

export interface ForwardModelMetrics {
  samples: number;
  brier: number;
  averageHits: number;
  hitCounts: Record<number, number>;
}

export interface ForwardModelEvaluation {
  version: string | null;
  trainedThrough: string | null;
  modelMetrics: ForwardModelMetrics | null;
  frequencyMetrics: ForwardModelMetrics | null;
  uniformMetrics: ForwardModelMetrics | null;
  pairedBrierVsFrequency: { mean: number; se: number; z: number; n: number } | null;
  pairedBrierVsUniform: { mean: number; se: number; z: number; n: number } | null;
  eligibleDraws: number;
}

interface PeriodMetric {
  brier: number;
  hits: number;
}

function parseSnapshotDate(snapshot: string | null): string | null {
  if (!snapshot) return null;
  const separator = snapshot.lastIndexOf('@');
  if (separator < 0) return null;
  const dateText = snapshot.slice(separator + 1).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(dateText) ? dateText : null;
}

export function countForwardDraws(
  draws: ForwardDraw[],
  dataSnapshot: string | null,
  drawPickCount: number,
): number {
  const trainedThrough = parseSnapshotDate(dataSnapshot);
  if (!trainedThrough) return 0;
  return draws.filter((draw) =>
    draw.drawDate.slice(0, 10) > trainedThrough
    && draw.numbers.length === drawPickCount
    && new Set(draw.numbers).size === drawPickCount,
  ).length;
}

export function selectForwardCohort(
  draws: ForwardDraw[],
  dataSnapshot: string | null,
  drawPickCount: number,
  cohortSize = 100,
): Array<{ draw: ForwardDraw; index: number }> {
  const trainedThrough = parseSnapshotDate(dataSnapshot);
  if (!trainedThrough) return [];
  return draws
    .map((draw, index) => ({ draw, index }))
    .filter(({ draw }) => draw.drawDate.slice(0, 10) > trainedThrough)
    .filter(({ draw }) => draw.numbers.length === drawPickCount
      && new Set(draw.numbers).size === drawPickCount)
    .slice(0, cohortSize);
}

function rankTopNumbers(scores: readonly number[], count: number): number[] {
  return scores
    .map((score, index) => ({ score, number: index + 1 }))
    .sort((left, right) => right.score - left.score || left.number - right.number)
    .slice(0, count)
    .map((item) => item.number);
}

function periodMetric(scores: number[], actual: number[], poolSize: number, pickCount: number): PeriodMetric {
  const shape = scoreShape(poolSize);
  const actualSet = new Set(actual);
  const selected = rankTopNumbers(scores, pickCount);
  return {
    brier: brierScoreShaped(scores, actual, shape),
    hits: selected.reduce((total, number) => total + Number(actualSet.has(number)), 0),
  };
}

function summarize(values: PeriodMetric[]): ForwardModelMetrics | null {
  if (values.length === 0) return null;
  const hitCounts: Record<number, number> = {};
  for (let hits = 0; hits <= 10; hits++) hitCounts[hits] = 0;
  for (const value of values) {
    if (Number.isInteger(value.hits)) {
      hitCounts[value.hits] = (hitCounts[value.hits] ?? 0) + 1;
    }
  }
  return {
    samples: values.length,
    brier: values.reduce((sum, value) => sum + value.brier, 0) / values.length,
    averageHits: values.reduce((sum, value) => sum + value.hits, 0) / values.length,
    hitCounts,
  };
}

function pairedBrier(candidate: number[], baseline: number[]) {
  if (candidate.length !== baseline.length || candidate.length < 2) return null;
  const differences = candidate.map((value, index) => value - baseline[index]!);
  const mean = differences.reduce((sum, value) => sum + value, 0) / differences.length;
  const variance = differences.reduce((sum, value) => sum + (value - mean) ** 2, 0)
    / (differences.length - 1);
  const se = Math.sqrt(variance / differences.length);
  return {
    mean,
    se,
    z: se > 0 ? mean / se : mean === 0 ? 0 : Math.sign(mean) * Number.POSITIVE_INFINITY,
    n: differences.length,
  };
}

/**
 * Evaluate a fixed artifact only on draws strictly later than its training snapshot.
 * This is a forward holdout, not a historical walk-forward retraining simulation.
 */
export async function evaluateForwardModel(options: {
  gameCode: GameCode;
  modelPath: string;
  meta: ModelTrainingMeta;
  draws: ForwardDraw[];
  poolSize: number;
  drawPickCount: number;
  betPick: number;
  historyLimit?: number;
}): Promise<ForwardModelEvaluation> {
  const trainedThrough = parseSnapshotDate(options.meta.dataSnapshot);
  const empty: ForwardModelEvaluation = {
    version: options.meta.version,
    trainedThrough,
    modelMetrics: null,
    frequencyMetrics: null,
    uniformMetrics: null,
    pairedBrierVsFrequency: null,
    pairedBrierVsUniform: null,
    eligibleDraws: 0,
  };
  if (!trainedThrough) return empty;

  const eligibleIndexes = selectForwardCohort(
    options.draws,
    options.meta.dataSnapshot,
    options.drawPickCount,
  );
  if (eligibleIndexes.length < 100) return empty;
  const firstForwardIndex = eligibleIndexes[0]!.index;
  if (firstForwardIndex < 20) return empty;

  const provider = new DlProvider(options.gameCode, { modelPath: options.modelPath });
  const bayes = new BayesProvider();
  const modelScores: PeriodMetric[] = [];
  const frequencyScores: PeriodMetric[] = [];
  const uniformScores: PeriodMetric[] = [];
  const uniform = new Array(options.poolSize).fill(options.drawPickCount / options.poolSize);
  const historyLimit = options.historyLimit ?? 1000;

  try {
    for (const { draw, index } of eligibleIndexes) {
      const history = options.draws
        .slice(Math.max(0, index - historyLimit), index)
        .map((item) => item.numbers);
      if (history.length < 20) continue;
      const input = {
        gameCode: options.gameCode,
        draws: history,
        maxNum: options.poolSize,
        pickCount: options.drawPickCount,
      };
      const [modelProbabilities, frequencyProbabilities] = await Promise.all([
        provider.score(input),
        bayes.score(input),
      ]);
      if (provider.version() === 'fallback') continue;
      modelScores.push(periodMetric(modelProbabilities, draw.numbers, options.poolSize, options.betPick));
      frequencyScores.push(periodMetric(frequencyProbabilities, draw.numbers, options.poolSize, options.betPick));
      uniformScores.push({
        brier: brierScoreShaped(uniform, draw.numbers, scoreShape(options.poolSize)),
        hits: options.betPick * options.drawPickCount / options.poolSize,
      });
    }
  } finally {
    provider.dispose();
  }

  return {
    ...empty,
    modelMetrics: summarize(modelScores),
    frequencyMetrics: summarize(frequencyScores),
    uniformMetrics: summarize(uniformScores),
    pairedBrierVsFrequency: pairedBrier(
      modelScores.map((item) => item.brier),
      frequencyScores.map((item) => item.brier),
    ),
    pairedBrierVsUniform: pairedBrier(
      modelScores.map((item) => item.brier),
      uniformScores.map((item) => item.brier),
    ),
    eligibleDraws: modelScores.length,
  };
}

/**
 * 参考结论：固定前 100 期前瞻样本里，LSTM 的配对 Brier 是否同时显著优于
 * 频率基线与均匀基准。**只用于展示，不拦截预测** —— 当前模型默认参与融合。
 */
export function isForwardModelBetter(evaluation: ForwardModelEvaluation): boolean {
  const comparison = evaluation.pairedBrierVsFrequency;
  const uniformComparison = evaluation.pairedBrierVsUniform;
  return Boolean(
    evaluation.modelMetrics
    && comparison
    && comparison.n >= 100
    && comparison.mean < 0
    && comparison.z < -2.58
    && uniformComparison
    && uniformComparison.n >= 100
    && uniformComparison.mean < 0
    && uniformComparison.z < -2.58,
  );
}

/**
 * 读取（或首次计算）某模型版本的固定窗口前瞻评估，并持久化到
 * `model_forward_evaluations`：同版本 + 同训练快照直接复用存档，
 * 页面刷新 / 重启 / 多进程都不会重复跑 100 次 LSTM 推理。
 */
export async function loadOrComputeForwardEvaluation(
  db: Db,
  options: Parameters<typeof evaluateForwardModel>[0],
): Promise<ForwardModelEvaluation> {
  try {
    const [rows] = await db.query(
      `SELECT training_snapshot, evaluation FROM model_forward_evaluations
        WHERE game_code = ? AND artifact_version = ? LIMIT 1`,
      [options.gameCode, options.meta.version],
    );
    const stored = (rows as Array<{ training_snapshot: string; evaluation: string }>)[0];
    if (stored && stored.training_snapshot === options.meta.dataSnapshot) {
      const parsed: unknown = JSON.parse(stored.evaluation);
      if (
        typeof parsed === 'object' && parsed !== null
        && 'version' in parsed && parsed.version === options.meta.version
        && 'eligibleDraws' in parsed
      ) {
        return parsed as ForwardModelEvaluation;
      }
    }
  } catch (error) {
    console.warn('[forward-eval] 读取已存评估失败，将重新计算：', error);
  }

  // 样本不足：返回空报告（不跑推理、不写库），等新开奖攒够固定窗口。
  if (countForwardDraws(options.draws, options.meta.dataSnapshot, options.drawPickCount) < 100) {
    return evaluateForwardModel({ ...options, draws: [] });
  }

  const evaluation = await evaluateForwardModel(options);
  if (evaluation.eligibleDraws >= 100 && options.meta.dataSnapshot) {
    try {
      // INSERT IGNORE：并发下先写者生效；同一固定窗口的计算是确定性的，结果一致。
      await db.query(
        `INSERT IGNORE INTO model_forward_evaluations
          (game_code, artifact_version, training_snapshot, evaluation)
         VALUES (?, ?, ?, ?)`,
        [options.gameCode, options.meta.version, options.meta.dataSnapshot, JSON.stringify(evaluation)],
      );
    } catch (error) {
      console.warn('[forward-eval] 保存评估失败（不影响本次展示）：', error);
    }
  }
  return evaluation;
}
