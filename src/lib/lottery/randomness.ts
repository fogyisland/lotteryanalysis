// src/lib/lottery/randomness.ts
//
// 随机性体检：历史开奖号码是否显著偏离理论均匀分布。
//
// 这是平台核心论点的**数据证据**：彩票是独立同分布的随机过程，
// 因此历史频率不应显著偏离均匀分布。用卡方检验（Chi-Square Test）检验：
//
//   H0：号码 n 出现的概率 = pickPerDraw / (号码总数)（均匀分布）
//   统计量 χ² = Σ (观测频数 - 期望频数)² / 期望频数
//   自由度 df = 号码总数 - 1
//   p 值 = P(χ²_df ≥ 观测值)
//
// p 值大（> 0.05）→ 与均匀分布没有显著差异 → 数据与「随机」一致。
// p 值极小 → 存在显著偏离 → 需要警惕数据采集错误或设备异常。
//
// 注意：样本量极大时（几千期）即使极小的偏离也会显著，所以
// 「显著」不等于「有问题」—— 看的是偏离的**实际幅度**（χ²/df ≈ 1 附近即为正常）。

import type { Db } from '../db/client';
import { getGameDefinition } from './catalog';

export interface ChiSquareResult {
  /** 卡方统计量。 */
  chiSquare: number;
  /** 自由度。 */
  dof: number;
  /** p 值（近似）：越大越与均匀分布一致。 */
  pValue: number;
  /** 归一化统计量 χ²/df：接近 1 表示偏离很小。 */
  normalized: number;
  /**
   * 最大偏离（以标准差为单位）：最偏离的那个号码的出现频数
   * 偏离期望值多少个标准差（频数的标准差 ≈ √期望）。
   *
   * 这是「实际幅度」的度量 —— 大样本下 p 值几乎必然很小，
   * 只有这个数才能说明偏离是否值得担心。
   */
  maxSigma: number;
  /** 结论。 */
  verdict: 'consistent' | 'deviates';
  /** 中文说明（直接展示给用户）。 */
  note: string;
}

/** 偏离多少个标准差才提示「可能有问题」。 */
export const MAX_SIGMA_ALERT = 5;

/**
 * 标准正态分布的累积分布函数 Φ(z)（近似，Abramowitz & Stegun 7.1.26 式的
 * 有理逼近，精度约 1e-7）。
 */
function normalCdf(z: number): number {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly = (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t
    + 0.254829592) * t;
  const y = 1 - poly * Math.exp(-x * x);
  return 0.5 * (1 + sign * y);
}

/**
 * 卡方分布的右尾概率 P(X > x)。
 *
 * 卡方 df=2a 的生存函数就是 Γ(a, 2) 的生存函数：
 *   P(X > x) = e^{-z} Σ_{k=0}^{a-1} z^k / k!   （z = x/2，a 为整数时精确）
 * df = 1 时：P(X > x) = erfc(√(x/2))
 * df ≥ 3 的奇数：用 Wilson–Hilferty 正态近似（精度足够，判定另有幅度兜底）
 */
export function chiSquareSurvival(chiSquare: number, dof: number): number {
  if (dof <= 0) return 1;
  if (chiSquare <= 0) return 1;

  if (dof === 1) {
    const v = Math.sqrt(chiSquare / 2);
    const erfV = 2 * normalCdf(v * Math.SQRT2) - 1;
    return Math.min(1, Math.max(0, 1 - erfV));
  }

  if (dof % 2 === 0) {
    const a = dof / 2;
    const z = chiSquare / 2;
    let term = Math.exp(-z);
    let sum = term;
    for (let k = 1; k < a; k++) {
      term *= z / k;
      sum += term;
    }
    return Math.min(1, Math.max(0, sum));
  }

  const z = ((chiSquare / dof) ** (1 / 3) - (1 - 2 / (9 * dof))) / Math.sqrt(2 / (9 * dof));
  return Math.min(1, Math.max(0, 1 - normalCdf(z)));
}

/**
 * 对一组号码频次做均匀性卡方检验。
 *
 * @param counts       每个号码出现的期数（按号码顺序，缺项补 0）
 * @param totalDraws   参与统计的期数
 * @param pickPerDraw  每期从该号码集合里取几个（如双色球主号 6）
 */
export function chiSquareAgainstUniform(
  counts: readonly number[],
  totalDraws: number,
  pickPerDraw: number,
): ChiSquareResult {
  const cells = counts.length;
  if (cells < 2 || totalDraws <= 0) {
    return {
      chiSquare: 0, dof: 0, pValue: 1, normalized: 0, maxSigma: 0,
      verdict: 'consistent', note: '样本不足，无法检验',
    };
  }

  const expected = (totalDraws * pickPerDraw) / cells;
  let chiSquare = 0;
  let maxSigma = 0;
  for (const observed of counts) {
    const diff = observed - expected;
    chiSquare += (diff * diff) / expected;
    // 频数的标准差 ≈ √期望（泊松近似）
    const sigma = Math.abs(diff) / Math.sqrt(expected);
    if (sigma > maxSigma) maxSigma = sigma;
  }
  const dof = cells - 1;
  const pValue = chiSquareSurvival(chiSquare, dof);
  const normalized = chiSquare / dof;

  // 判定：p 值足够小（统计显著）**且**实际幅度够大（偏离若干个标准差）才算异常。
  // 只看 p 值在大样本下几乎必然「显著」，那说明不了任何问题；
  // 只看幅度则可能漏掉真实异常 —— 两个都要。
  const deviates = pValue < 0.001 && maxSigma > MAX_SIGMA_ALERT;
  const note = deviates
    ? `最偏离的号码偏离期望 ${maxSigma.toFixed(1)} 个标准差，χ²/df = ${normalized.toFixed(3)}，p = ${pValue.toExponential(2)}：与均匀分布有显著差异，建议核对数据采集`
    : `χ²/df = ${normalized.toFixed(3)}（越接近 1 越均匀），最大偏离 ${maxSigma.toFixed(1)} 个标准差，p = ${pValue.toFixed(4)}：与均匀分布无显著差异，符合随机过程的预期`;

  return {
    chiSquare,
    dof,
    pValue,
    normalized,
    maxSigma,
    verdict: deviates ? 'deviates' : 'consistent',
    note,
  };
}

/** 单个彩种的随机性体检结果。 */
export interface RandomnessReport {
  gameCode: string;
  /** 主号号码个数（号码总数）。 */
  cells: number;
  /** 每期取几个号。 */
  pickPerDraw: number;
  /** 参与统计的期数。 */
  totalDraws: number;
  /** 主号检验。 */
  main: ChiSquareResult;
  /** 特别号检验（无特别号的彩种为 null）。 */
  special: ChiSquareResult | null;
  /** 号码区间的分界（展示用）。 */
  mainMin: number;
  mainMax: number;
  /** 特别号区间的分界。 */
  specialMin: number | null;
  specialMax: number | null;
}

/**
 * 取某个彩种的随机性体检结果（查库）。
 *
 * **严格逐彩种**：号码范围、每期取号个数、特别号规则都取自该彩种自己的目录定义，
 * 查询也只取该彩种的期数 —— 8 个彩种混在一起算毫无意义。
 *
 * 用该彩种最近的 lastIssues 期（上限 5000，避免极端长历史下的慢查询）。
 */
export async function getRandomnessReport(
  db: Db,
  gameCode: string,
  lastIssues = 5000,
): Promise<RandomnessReport | null> {
  const def = getGameDefinition(gameCode);
  if (!def) return null;

  const mainMin = def.mainMin;
  const mainMax = def.mainMax;
  const mainPick = def.mainCount;
  const specialMin = def.special?.min ?? null;
  const specialMax = def.special?.max ?? null;
  const specialPick = def.special?.count ?? null;

  const mainCells = mainMax - mainMin + 1;
  const specialCells = specialMin !== null && specialMax !== null ? specialMax - specialMin + 1 : 0;

  const [rows] = await db.query(
    `SELECT numbers_main, numbers_special
       FROM (
         SELECT numbers_main, numbers_special
           FROM draws
          WHERE game_code = ?
          ORDER BY draw_date DESC
          LIMIT ?
       ) recent`,
    [gameCode, lastIssues],
  );
  const draws = rows as Array<{ numbers_main: string; numbers_special: string }>;
  if (draws.length < 100) return null;

  const mainCounts = new Array<number>(mainCells).fill(0);
  const specialCounts = new Array<number>(Math.max(0, specialCells)).fill(0);

  for (const draw of draws) {
    for (const n of parseNumbers(draw.numbers_main)) {
      const index = n - mainMin;
      if (index >= 0 && index < mainCounts.length) mainCounts[index]! += 1;
    }
    if (specialCounts.length > 0 && specialMin !== null) {
      for (const n of parseNumbers(draw.numbers_special)) {
        const index = n - specialMin;
        if (index >= 0 && index < specialCounts.length) specialCounts[index]! += 1;
      }
    }
  }

  const main = chiSquareAgainstUniform(mainCounts, draws.length, mainPick);

  let special: ChiSquareResult | null = null;
  if (specialCounts.length > 1 && specialPick !== null) {
    special = chiSquareAgainstUniform(specialCounts, draws.length, specialPick);
  }

  return {
    gameCode,
    cells: mainCells,
    pickPerDraw: mainPick,
    totalDraws: draws.length,
    main,
    special,
    mainMin,
    mainMax,
    specialMin,
    specialMax,
  };
}

function parseNumbers(raw: unknown): number[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((n) => Number(n)).filter((n) => Number.isFinite(n));
  } catch {
    return [];
  }
}
