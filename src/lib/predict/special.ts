// 特别号（双色球蓝球 / 大乐透后区 / 七乐彩特别号 / 七星彩末位）的独立预测与关联分析。
//
// 特别号与主号是两次独立的摇奖，混进主号池会扭曲冷热分布，所以这里使用
// 独立的分区范围、独立的号码归一化和独立的模型权重：
//   - 贝叶斯：带指数时间衰减的频次后验；
//   - 马尔可夫：按位上一位 → 下一位的转移；
//   - 融合：两路加权 + 均匀平滑（没有深度学习分支，模型文件仅覆盖主号）。

import { GAME_META } from './game-meta';
import { BayesProvider } from './providers/BayesProvider';
import { MarkovProvider } from './providers/MarkovProvider';
import { DlProvider } from './providers/DlProvider';
import { listUsableModels, modelFilesPresent } from './model-versions';
import { l1Normalize } from './normalize';
import { normalizeLogits, scoreShape } from './shape';
import { brierScore, evidenceWeights } from './weight';
import {
  applyRewardPenalty,
  computeRewardPenaltyResiduals,
  DEFAULT_REWARD_PENALTY,
} from './reward-penalty';
import type { GameCode } from '../../../app/lib/games';
import { getSpecialLabel } from '../../../app/lib/games';
import type {
  PerNumberScore,
  SpecialCorrelation,
  SpecialResult,
  SpecialTransition,
  SpecialValueStat,
  WeightConfig,
} from './types';

export interface SpecialZone {
  min: number;
  max: number;
  pickCount: number;
  label: string;
}

/** 取彩种的特别号分区；无特别号或元数据不完整时返回 null。 */
export function getSpecialZone(gameCode: GameCode): SpecialZone | null {
  const meta = GAME_META[gameCode];
  if (!meta) return null;
  if (meta.specialMin === null || meta.specialMax === null || !meta.specialPick) return null;

  return {
    min: meta.specialMin,
    max: meta.specialMax,
    pickCount: meta.specialPick,
    label: getSpecialLabel(gameCode),
  };
}

/** 判定号码是否落在分区内（数据源的补零写法不统一，先 Number 再比范围）。 */
function inZone(n: number, zone: SpecialZone): boolean {
  return Number.isFinite(n) && n >= zone.min && n <= zone.max;
}

/** 把真实号码映射到 1..N 的索引空间，模型只认识索引。 */
function normalizeSpecialDraws(raw: number[][], zone: SpecialZone): number[][] {
  return raw.map((nums) =>
    nums
      .map((n) => n - zone.min + 1)
      .filter((n) => n >= 1 && n <= zone.max - zone.min + 1),
  );
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/** 特别号区自适应权重：回看 K 期，两路按样本外 Brier 分，DL 给固定先验份额。 */
async function adaptiveSpecialWeights(
  normalizedDraws: number[][],
  zone: SpecialZone,
  gameCode: GameCode,
  config: WeightConfig,
  hasDlModel: boolean,
): Promise<{ bayes: number; markov: number; dl?: number }> {
  const gamma = config.adaptive?.gamma ?? 2.0;
  const requestedK = config.adaptive?.K ?? 200;
  const K = Math.min(requestedK, normalizedDraws.length - 1);
  const dlPrior = hasDlModel ? 1 / 3 : 0;
  if (K < 1) {
    return hasDlModel
      ? { bayes: 1 / 3, markov: 1 / 3, dl: 1 / 3 }
      : { bayes: 0.5, markov: 0.5 };
  }

  const N = zone.max - zone.min + 1;
  const bayes = new BayesProvider();
  const markov = new MarkovProvider();
  let bayesBrier = 0;
  let markovBrier = 0;

  // DL 不参与回测：模型权重见过历史，回测必然前视（见 weight.ts 的说明）。
  for (let t = 1; t <= K; t++) {
    const history = normalizedDraws.slice(0, normalizedDraws.length - t);
    const actual = normalizedDraws[normalizedDraws.length - t]!;
    const input = {
      gameCode,
      draws: history,
      maxNum: N,
      pickCount: zone.pickCount,
    };
    const [bayesPred, markovPred] = await Promise.all([
      bayes.score(input),
      markov.score(input),
    ]);
    bayesBrier += brierScore(bayesPred, actual);
    markovBrier += brierScore(markovPred, actual);
  }

  const weights = evidenceWeights(
    { bayes: bayesBrier / K, markov: markovBrier / K },
    gamma,
    dlPrior,
  );
  if (hasDlModel) return weights;
  return { bayes: weights.bayes, markov: weights.markov };
}

/**
 * 特别号关联性分析：不依赖模型，纯历史统计。
 *
 * `rawSpecial` 与 `rawMain` 必须按「旧 → 新」对齐（同一次查询的行）。
 */
export function computeSpecialCorrelation(
  rawSpecial: number[][],
  rawMain: number[][],
  zone: SpecialZone,
): SpecialCorrelation {
  const totalDraws = Math.min(rawSpecial.length, rawMain.length);
  const center = Math.floor((zone.min + zone.max) / 2);

  let odd = 0;
  let even = 0;
  let small = 0;
  let large = 0;
  let repeatDraws = 0;
  let paritySync = 0;
  let parityTotal = 0;

  const transitionCounts = new Map<string, number>();
  const countByValue = new Map<number, number>();
  const sumMainByValue = new Map<number, number>();
  const lastIndexByValue = new Map<number, number>();

  for (let i = 0; i < totalDraws; i++) {
    const specialNums = rawSpecial[i]!.filter((n) => inZone(n, zone));
    const mainNums = rawMain[i] ?? [];
    const mainOddCount = mainNums.filter((n) => n % 2 === 1).length;

    for (const n of specialNums) {
      if (n % 2 === 0) even++;
      else odd++;

      if (n <= center) small++;
      else large++;

      countByValue.set(n, (countByValue.get(n) ?? 0) + 1);
      sumMainByValue.set(n, (sumMainByValue.get(n) ?? 0) + mainNums.reduce((a, b) => a + b, 0));
      lastIndexByValue.set(n, i);

      parityTotal++;
      if ((n % 2) === (mainOddCount % 2)) paritySync++;
    }

    if (i > 0) {
      const prev = rawSpecial[i - 1]!.filter((n) => inZone(n, zone));
      const prevSet = new Set(prev);
      if (specialNums.some((n) => prevSet.has(n))) repeatDraws++;

      for (const from of prev) {
        for (const to of specialNums) {
          const key = `${from}->${to}`;
          transitionCounts.set(key, (transitionCounts.get(key) ?? 0) + 1);
        }
      }
    }
  }

  const transitions: SpecialTransition[] = [...transitionCounts.entries()]
    .map(([key, count]) => {
      const parts = key.split('->');
      return { from: Number(parts[0]!), to: Number(parts[1]!), count };
    })
    .sort((a, b) => b.count - a.count || a.from - b.from || a.to - b.to)
    .slice(0, 6);

  const values: SpecialValueStat[] = [];
  for (let n = zone.min; n <= zone.max; n++) {
    const count = countByValue.get(n) ?? 0;
    const mainSumTotal = sumMainByValue.get(n) ?? 0;
    const lastIndex = lastIndexByValue.get(n);
    values.push({
      num: n,
      count,
      avgMainSum: count > 0 ? mainSumTotal / count : 0,
      lastSeenDrawsAgo: lastIndex === undefined ? null : totalDraws - 1 - lastIndex,
    });
  }

  return {
    totalDraws,
    odd,
    even,
    small,
    large,
    center,
    repeatDraws,
    paritySync,
    parityTotal,
    transitions,
    values,
  };
}

/**
 * 特别号预测入口。历史不足 10 期时返回 null（与主号预测的阈值一致）。
 */
export async function predictSpecial(
  gameCode: GameCode,
  config: WeightConfig,
  rawSpecial: number[][],
  rawMain: number[][],
): Promise<SpecialResult | null> {
  const zone = getSpecialZone(gameCode);
  if (!zone) return null;

  const usableDraws = rawSpecial.filter((row) => row.some((n) => inZone(n, zone)));
  if (usableDraws.length < 10) return null;

  const N = zone.max - zone.min + 1;
  const normalizedDraws = normalizeSpecialDraws(rawSpecial, zone);

  // 特别号区的独立模型：与主号区完全分开的文件、版本与训练任务（zone='special'）。
  // 没有模型文件时深度学习分支不参与，与旧版两路模型行为一致。
  const specialModel = listUsableModels(gameCode, 'special').find((model) => model.isCurrent);
  let dlProvider: DlProvider | null = null;
  if (specialModel && modelFilesPresent(specialModel.modelPath)) {
    dlProvider = new DlProvider(gameCode, { modelPath: specialModel.modelPath });
  }

  try {
    let dlProbs: number[] | null = null;
    if (dlProvider) {
      const raw = await dlProvider.score({
        gameCode,
        draws: normalizedDraws,
        maxNum: N,
        pickCount: zone.pickCount,
      });
      dlProbs = normalizeLogits(raw, scoreShape(N), config.temperature);
    }

    let weights: { bayes: number; markov: number; dl?: number };
    if (config.mode === 'manual') {
      const bayesWeight = Math.max(0, config.manual?.bayes ?? 0);
      const markovWeight = Math.max(0, config.manual?.markov ?? 0);
      const dlWeight = dlProbs ? Math.max(0, config.manual?.dl ?? 0) : 0;
      const total = bayesWeight + markovWeight + dlWeight;
      weights = total > 0
        ? (dlProbs
          ? {
              bayes: bayesWeight / total,
              markov: markovWeight / total,
              dl: dlWeight / total,
            }
          : { bayes: bayesWeight / total, markov: markovWeight / total })
        : (dlProbs
          ? { bayes: 1 / 3, markov: 1 / 3, dl: 1 / 3 }
          : { bayes: 0.5, markov: 0.5 });
    } else {
      weights = await adaptiveSpecialWeights(normalizedDraws, zone, gameCode, config, dlProbs !== null);
    }

    const bayes = new BayesProvider();
    const markov = new MarkovProvider();
    const input = { gameCode, draws: normalizedDraws, maxNum: N, pickCount: zone.pickCount };
    const [bayesProbs, markovProbs] = await Promise.all([
      bayes.score(input),
      markov.score(input),
    ]);

    const lambda = clamp01(config.lambdaSmooth);
    // 均匀项的基准要与三路同量级（「每号开出来的概率」= 一期开号数 / 号码池大小），
    // 不能写成份额 1/N：pickCount=2 的后区那样会把平滑项额外缩小 2 倍。
    const uniform = zone.pickCount / N;
    const dlWeight = dlProbs ? (weights.dl ?? 0) : 0;
    const fused = bayesProbs.map((p, i) => {
      const ensemble = weights.bayes * p
        + weights.markov * markovProbs[i]!
        + (dlProbs ? dlWeight * dlProbs[i]! : 0);
      return (1 - lambda) * ensemble + lambda * uniform;
    });

    // 回测奖惩（特别号区独立计算）：残差只用历史期次，调整后仍是概率量级，
    // 之后 l1Normalize 成「份额」展示。
    const rewardPenaltyConfig = config.rewardPenalty ?? DEFAULT_REWARD_PENALTY;
    let rewardPenaltyApplied = false;
    let adjusted = fused;
    if (rewardPenaltyConfig.enabled) {
      try {
        const residuals = await computeRewardPenaltyResiduals(normalizedDraws, {
          gameCode,
          maxNum: N,
          positions: 1,
          drawPickCount: zone.pickCount,
          lookback: rewardPenaltyConfig.lookback,
          decay: rewardPenaltyConfig.decay,
        });
        adjusted = applyRewardPenalty(fused, residuals, rewardPenaltyConfig, scoreShape(N));
        rewardPenaltyApplied = true;
      } catch (e) {
        console.warn(`[predict] ${gameCode} 特别号回测奖惩计算失败，已跳过：`, e);
      }
    }
    const scores = l1Normalize(adjusted);

    const perNumberScores: PerNumberScore[] = scores.map((score, i) => ({
      num: zone.min + i,
      score,
    }));

    const topPicks = selectSpecialTopPicks(scores, zone, normalizedDraws);

    return {
      label: zone.label,
      min: zone.min,
      max: zone.max,
      pickCount: zone.pickCount,
      perNumberScores,
      topPicks,
      weightsUsed: weights,
      providerVersions: {
        bayes: 'v1',
        markov: 'v1',
        ...(dlProvider ? { dl: dlProvider.version() } : {}),
      },
      correlation: computeSpecialCorrelation(rawSpecial, rawMain, zone),
      dlModel: dlProvider ? dlProvider.trainingMeta?.() ?? null : null,
      rewardPenaltyApplied,
    };
  } finally {
    dlProvider?.dispose();
  }
}

/**
 * 特别号推荐值。
 *
 * pickCount > 1（大乐透后区选 2 个）时用**联合分**而不是各自取前 2：
 * 后区两个号是一起摇出来的，历史共现高的组合更合理。联合分 =
 * Σ ln p_i + β · ln((共现次数 + 1) / (总期数 + 1))。
 */
function selectSpecialTopPicks(
  scores: number[],
  zone: SpecialZone,
  normalizedDraws: number[][],
): number[] {
  const N = zone.max - zone.min + 1;
  if (zone.pickCount <= 1) {
    return scores
      .map((score, index) => ({ num: zone.min + index, score }))
      .sort((a, b) => b.score - a.score || a.num - b.num)
      .slice(0, 1)
      .map((entry) => entry.num);
  }

  const totalDraws = normalizedDraws.length;
  const coOccurrence = new Map<string, number>();
  for (const draw of normalizedDraws) {
    const values = [...new Set(draw.filter((value) => value >= 1 && value <= N))].sort((a, b) => a - b);
    for (let i = 0; i < values.length; i++) {
      for (let j = i + 1; j < values.length; j++) {
        const key = `${values[i]}-${values[j]}`;
        coOccurrence.set(key, (coOccurrence.get(key) ?? 0) + 1);
      }
    }
  }

  const candidates = scores
    .map((score, index) => ({ num: index + 1, score }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(N, zone.pickCount + 10));

  interface PickState { picks: number[]; score: number }
  let beam: PickState[] = [{ picks: [], score: 0 }];
  for (let slot = 0; slot < zone.pickCount; slot++) {
    const next: PickState[] = [];
    for (const state of beam) {
      for (const candidate of candidates) {
        if (state.picks.includes(candidate.num)) continue;
        let increment = Math.log(Math.max(scores[candidate.num - 1]!, 1e-10));
        for (const picked of state.picks) {
          const key = `${Math.min(picked, candidate.num)}-${Math.max(picked, candidate.num)}`;
          increment += 0.5 * Math.log(((coOccurrence.get(key) ?? 0) + 1) / (totalDraws + 1));
        }
        next.push({ picks: [...state.picks, candidate.num], score: state.score + increment });
      }
    }
    next.sort((a, b) => b.score - a.score);
    beam = next.slice(0, 20);
  }

  return beam[0]!.picks
    .map((value) => zone.min + value - 1)
    .sort((a, b) => a - b);
}

/**
 * 特别号区的期望命中：Σ 推荐号码在该区**每号开出的概率**。
 *
 * `perNumberScores` 存的是「份额」（和为 1），换算成每号开出概率要乘该区
 * 每期开号数：蓝球 1 个 ×1，大乐透后区 2 个 ×2（否则期望命中恒偏小 2 倍）。
 */
export function specialExpectedHits(
  result: Pick<SpecialResult, 'topPicks' | 'perNumberScores' | 'pickCount'>,
): number {
  return result.topPicks.reduce((sum, num) => {
    const found = result.perNumberScores.find((item) => item.num === num);
    return sum + (found && Number.isFinite(found.score) ? found.score * result.pickCount : 0);
  }, 0);
}

/**
 * 特别号与主号互斥的彩种（七乐彩）：给一组主号挑出合法的特别号。
 *
 * 特别号是从剩余号码里摇出的，不能与这组主号重复；模型给出的 topPicks
 * 若撞上主号，顺延到该位置评分最高的未使用号码。
 */
export function pickSpecialForMain(
  main: readonly number[],
  special: SpecialResult,
  excludesMain: boolean,
): number[] {
  if (!excludesMain) return special.topPicks;
  const used = new Set(main);
  return special.perNumberScores
    .filter((entry) => !used.has(entry.num))
    .sort((a, b) => b.score - a.score || a.num - b.num)
    .slice(0, special.pickCount)
    .map((entry) => entry.num)
    .sort((a, b) => a - b);
}
