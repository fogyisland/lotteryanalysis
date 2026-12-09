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
import { l1Normalize } from './normalize';
import { brierScore, twoWayWeightsFromBrier } from './weight';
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

/** 两路模型的自适应权重：回看 K 期，用 Brier Score 反向映射。 */
async function adaptiveSpecialWeights(
  normalizedDraws: number[][],
  zone: SpecialZone,
  gameCode: GameCode,
  config: WeightConfig,
): Promise<{ bayes: number; markov: number }> {
  const gamma = config.adaptive?.gamma ?? 2.0;
  const requestedK = config.adaptive?.K ?? 200;
  const K = Math.min(requestedK, normalizedDraws.length - 1);
  if (K < 1) return { bayes: 0.5, markov: 0.5 };

  const bayes = new BayesProvider();
  const markov = new MarkovProvider();
  let bayesBrier = 0;
  let markovBrier = 0;

  for (let t = 1; t <= K; t++) {
    const history = normalizedDraws.slice(0, normalizedDraws.length - t);
    const actual = normalizedDraws[normalizedDraws.length - t]!;
    const input = {
      gameCode,
      draws: history,
      maxNum: zone.max - zone.min + 1,
      pickCount: zone.pickCount,
    };
    const [bayesPred, markovPred] = await Promise.all([
      bayes.score(input),
      markov.score(input),
    ]);
    bayesBrier += brierScore(bayesPred, actual);
    markovBrier += brierScore(markovPred, actual);
  }

  return twoWayWeightsFromBrier(
    {
      bayes: bayesBrier / K,
      markov: markovBrier / K,
    },
    gamma,
  );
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

  let weights: { bayes: number; markov: number };
  if (config.mode === 'manual') {
    const bayesWeight = Math.max(0, config.manual?.bayes ?? 0);
    const markovWeight = Math.max(0, config.manual?.markov ?? 0);
    const total = bayesWeight + markovWeight;
    weights = total > 0
      ? { bayes: bayesWeight / total, markov: markovWeight / total }
      : { bayes: 0.5, markov: 0.5 };
  } else {
    weights = await adaptiveSpecialWeights(normalizedDraws, zone, gameCode, config);
  }

  const bayes = new BayesProvider();
  const markov = new MarkovProvider();
  const input = { gameCode, draws: normalizedDraws, maxNum: N, pickCount: zone.pickCount };
  const [bayesProbs, markovProbs] = await Promise.all([
    bayes.score(input),
    markov.score(input),
  ]);

  const lambda = clamp01(config.lambdaSmooth);
  const uniform = 1 / N;
  const fused = bayesProbs.map((p, i) => {
    const ensemble = weights.bayes * p + weights.markov * markovProbs[i]!;
    return (1 - lambda) * ensemble + lambda * uniform;
  });
  const scores = l1Normalize(fused);

  const perNumberScores: PerNumberScore[] = scores.map((score, i) => ({
    num: zone.min + i,
    score,
  }));

  const topPicks = perNumberScores
    .slice()
    .sort((a, b) => b.score - a.score || a.num - b.num)
    .slice(0, zone.pickCount)
    .map((s) => s.num)
    .sort((a, b) => a - b);

  return {
    label: zone.label,
    min: zone.min,
    max: zone.max,
    pickCount: zone.pickCount,
    perNumberScores,
    topPicks,
    weightsUsed: weights,
    providerVersions: { bayes: 'v1', markov: 'v1' },
    correlation: computeSpecialCorrelation(rawSpecial, rawMain, zone),
  };
}
