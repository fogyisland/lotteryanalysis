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
// 怎么读这个检验：
//
//   · **p 值回答「能不能拒绝均匀」**。卡方拟合优度检验在 H0 下 p 值服从
//     均匀分布，与样本量无关 —— 样本越多，检验力越强（轻微的**系统性**
//     偏离也会被检出），但纯粹的抽样噪声不会让 p 值变小。
//     所以「几千期样本 p 值天然很小」是**误解**，本模块不使用这个说法。
//   · **幅度回答「偏得有多厉害」**：χ²/df 越接近 1 越均匀（原假设下它的
//     期望就是 1），最大偏离（几个标准差）说的是最离谱的那个号码偏了多少。
//   · 两个都要报。只给 p 值会把「统计显著但幅度极小」说成开奖有问题；
//     只给幅度又会漏掉「每个号码都偏一点点」的��统性偏移。
//
// **结论只针对历史数据本身**。偏离可能是开奖机制异常，也可能是数据采集
// 口径问题（大乐透 2014 年前的公开历史数据就是后者）—— 所以本模块额外
// 输出「可信历史起点」之后的分段结果，用来把两者分开。

import type { Db } from '../db/client';
import { getGameDefinition, getTrustedHistoryFrom } from './catalog';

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
   * 这是「实际幅度」的度量 —— 统计显著说明不了「偏得有多离谱」，
   * 只有这个数能。
   */
  maxSigma: number;
  /** 结论。 */
  verdict: 'consistent' | 'deviates';
  /** 偏离幅度分级（仅 verdict = 'deviates' 时有意义）。 */
  severity: 'none' | 'mild' | 'clear' | 'severe';
  /** 中文说明（直接展示给用户）。 */
  note: string;
  /**
   * 无放回抽样（超几何）有限总体校正后的等价统计量：
   * E[χ²_raw / df] = (C - k) / (C - 1)，校正因子 = (C - 1) / (C - k)，
   * 二项方差 = expected * (1 - k / C)。
   */
  hypergeometric?: {
    factor: number;
    chiSquare: number;
    pValue: number;
    normalized: number;
    maxSigma: number;
  };
}

/**
 * 偏离多少个标准差算「明显」「显著」。
 *
 * 注意这几个阈值**不参与判定**，只用来给已经判定为偏离的结果分级：
 * 判定看的是 p 值（能不能拒绝均匀），分级看的是幅度（偏得有多离谱）。
 */
export const SIGMA_CLEAR = 3;
export const SIGMA_SEVERE = 5;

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
      verdict: 'consistent', severity: 'none', note: '样本不足，无法检验',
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

  // 判定只看 p 值：卡方拟合优度检验在 H0 下 p 值服从均匀分布，样本量再大
  // 也不会让「抽样噪声」变显著。显著的**系统性**偏移一定会被检出 ——
  // 这正是本模块要抓的东西。
  // 幅度单独用 severity 表达，不参与判定。
  const deviates = pValue < 0.001;
  const severity: ChiSquareResult['severity'] = !deviates
    ? 'none'
    : maxSigma >= SIGMA_SEVERE
      ? 'severe'
      : maxSigma >= SIGMA_CLEAR
        ? 'clear'
        : 'mild';

  const stats = `χ²/df = ${normalized.toFixed(3)}，最大偏离 ${maxSigma.toFixed(1)} 个标准差，p = ${
    pValue < 1e-4 ? pValue.toExponential(2) : pValue.toFixed(4)
  }`;
  const note = !deviates
    ? `${stats}：与均匀分布无显著差异，符合随机过程的预期`
    : severity === 'severe'
      ? `${stats}：与均匀分布有显著差异（偏离幅度大），建议核对数据采集`
      : severity === 'clear'
        ? `${stats}：与均匀分布有明显差异，建议核对数据采集`
        : `${stats}：与均匀分布存在统计显著差异，但偏离幅度不大`;

  const hyperFactor = cells > pickPerDraw && pickPerDraw > 1
    ? (cells - 1) / (cells - pickPerDraw)
    : 1;
  const hgChiSquare = chiSquare * hyperFactor;
  const hgNormalized = hgChiSquare / dof;
  const hgPValue = hyperFactor > 1 ? chiSquareSurvival(hgChiSquare, dof) : pValue;
  const hgSigmaScale = pickPerDraw < cells && pickPerDraw > 1
    ? 1 / Math.sqrt(1 - pickPerDraw / cells)
    : 1;
  const hgMaxSigma = maxSigma * hgSigmaScale;

  return {
    chiSquare,
    dof,
    pValue,
    normalized,
    maxSigma,
    verdict: deviates ? 'deviates' : 'consistent',
    severity,
    note,
    ...(hyperFactor > 1
      ? {
          hypergeometric: {
            factor: hyperFactor,
            chiSquare: hgChiSquare,
            pValue: hgPValue,
            normalized: hgNormalized,
            maxSigma: hgMaxSigma,
          },
        }
      : {}),
  };
}

export interface RandomnessChangePoint {
  /** 滑动窗口内出现最显著偏离的日期（窗口末期）。 */
  date: string;
  /** 窗口内超几何校正后的最小 p 值。 */
  minPValue: number;
  /** 窗口内最大归一化卡方 χ²/df。 */
  maxNormalized: number;
  /** CUSUM 累积漂移峰值（标准差单位）。 */
  cusumPeak: number;
  /** 是否检测到显著结构性断点（minPValue < 0.001）。 */
  detected: boolean;
}

export interface RunsTestResult {
  runs: number;
  expectedRuns: number;
  z: number;
  pValue: number;
  verdict: 'consistent' | 'deviates';
}

export interface SumAuditResult {
  observedMean: number;
  expectedMean: number;
  z: number;
  pValue: number;
  verdict: 'consistent' | 'deviates';
}

export interface SerialAudit {
  /** 每期主号和值高于/低于理论中值的游程检验（检验期与期之间的序列独立性）。 */
  sumRuns: RunsTestResult;
  /** 每期主号和值均值与理论均值的 Z 检验（带无放回有限总体校正）。 */
  sumMean: SumAuditResult;
}

/**
 * Wald-Wolfowitz 游程检验：检验二值序列是否满足前后独立同分布。
 */
export function runsTest(bits: readonly boolean[]): RunsTestResult {
  const n = bits.length;
  if (n < 20) {
    return { runs: 0, expectedRuns: 0, z: 0, pValue: 1, verdict: 'consistent' };
  }
  let n1 = 0;
  let runs = 1;
  for (let i = 0; i < n; i++) {
    if (bits[i]) n1 += 1;
    if (i > 0 && bits[i] !== bits[i - 1]) runs += 1;
  }
  const n0 = n - n1;
  if (n0 === 0 || n1 === 0) {
    return { runs, expectedRuns: 1, z: 0, pValue: 1, verdict: 'consistent' };
  }
  const expectedRuns = 1 + (2 * n1 * n0) / n;
  const num = 2 * n1 * n0 * (2 * n1 * n0 - n);
  const den = n * n * (n - 1);
  const variance = den > 0 ? num / den : 0;
  const sd = variance > 0 ? Math.sqrt(variance) : 0;
  const z = sd > 0 ? (runs - expectedRuns) / sd : 0;
  const pValue = Math.min(1, Math.max(0, 2 * (1 - normalCdf(Math.abs(z)))));
  return {
    runs,
    expectedRuns,
    z,
    pValue,
    verdict: pValue < 0.001 ? 'deviates' : 'consistent',
  };
}

/**
 * 每期主号和值均值 Z 检验（对比理论均匀抽样分布；袋模型带无放回有限总体校正）。
 */
export function sumDistributionTest(
  draws: ReadonlyArray<readonly number[]>,
  minNum: number,
  maxNum: number,
  pickPerDraw: number,
  positional: boolean = false,
): SumAuditResult {
  const T = draws.length;
  const M = maxNum - minNum + 1;
  const expectedMean = pickPerDraw * ((minNum + maxNum) / 2);
  if (T < 20 || M < 2 || pickPerDraw < 1) {
    return { observedMean: expectedMean, expectedMean, z: 0, pValue: 1, verdict: 'consistent' };
  }
  let sumTotal = 0;
  for (const draw of draws) {
    let s = 0;
    for (const n of draw) s += n;
    sumTotal += s;
  }
  const observedMean = sumTotal / T;
  const singleVar = (M * M - 1) / 12;
  const fpc = !positional && M > pickPerDraw && M > 1 ? (M - pickPerDraw) / (M - 1) : 1;
  const drawVar = pickPerDraw * singleVar * fpc;
  const se = drawVar > 0 ? Math.sqrt(drawVar / T) : 0;
  const z = se > 0 ? (observedMean - expectedMean) / se : 0;
  const pValue = Math.min(1, Math.max(0, 2 * (1 - normalCdf(Math.abs(z)))));
  return {
    observedMean,
    expectedMean,
    z,
    pValue,
    verdict: pValue < 0.001 ? 'deviates' : 'consistent',
  };
}

/**
 * 滑动窗口卡方 + CUSUM 结构性变点检测（Regime Shift Detection）。
 *
 * 按自然年分段可能把跨年发生的短暂偏差稀释；用固定宽度滑动窗口逐期推进，
 * 可精确定位偏离峰值出现的日期与 CUSUM 漂移强度。
 */
export function detectRandomnessChangePoint(
  draws: ReadonlyArray<{ draw_date: string; numbers: readonly number[] }>,
  minNum: number,
  maxNum: number,
  pickPerDraw: number,
  windowSize: number = 120,
): RandomnessChangePoint | null {
  const cells = maxNum - minNum + 1;
  if (cells < 2 || draws.length < windowSize || windowSize < MIN_DRAWS_PER_SEGMENT) {
    return null;
  }

  const counts = new Float64Array(cells);
  for (let i = 0; i < windowSize; i++) {
    for (const n of draws[i]!.numbers) {
      if (n >= minNum && n <= maxNum) counts[n - minNum]! += 1;
    }
  }

  const dof = cells - 1;
  const expected = (windowSize * pickPerDraw) / cells;
  const hyperFactor = cells > pickPerDraw && pickPerDraw > 1
    ? (cells - 1) / (cells - pickPerDraw)
    : 1;

  let minPValue = 1;
  let maxNormalized = 0;
  let peakDate = draws[windowSize - 1]!.draw_date;
  let cusum = 0;
  let cusumPeak = 0;
  // 每期归一化超几何卡方在 H0 下期望 = 1，标准差 ≈ sqrt(2 / dof)。
  const zScale = Math.sqrt(dof / 2);

  const evalWindow = (date: string): void => {
    let rawChi = 0;
    for (let c = 0; c < cells; c++) {
      const diff = counts[c]! - expected;
      rawChi += (diff * diff) / expected;
    }
    const hgChi = rawChi * hyperFactor;
    const norm = hgChi / dof;
    const pVal = chiSquareSurvival(hgChi, dof);
    if (pVal < minPValue) {
      minPValue = pVal;
      peakDate = date;
    }
    if (norm > maxNormalized) maxNormalized = norm;

    const z = (norm - 1) * zScale;
    cusum = Math.max(0, cusum + (z - 0.5));
    if (cusum > cusumPeak) cusumPeak = cusum;
  };

  evalWindow(draws[windowSize - 1]!.draw_date);

  for (let i = windowSize; i < draws.length; i++) {
    for (const n of draws[i]!.numbers) {
      if (n >= minNum && n <= maxNum) counts[n - minNum]! += 1;
    }
    for (const n of draws[i - windowSize]!.numbers) {
      if (n >= minNum && n <= maxNum) counts[n - minNum]! -= 1;
    }
    evalWindow(draws[i]!.draw_date);
  }

  return {
    date: peakDate,
    minPValue,
    maxNormalized,
    cusumPeak,
    detected: minPValue < 0.001,
  };
}

/** 一段历史区间的检验结果（按年分段，或「可信历史起点」之后的整段）。 */
export interface RandomnessSegment {
  /** 分段标签：按年时是年份，否则是自定义描述。 */
  label: string;
  /** 段内起始日期（含）。 */
  from: string;
  /** 段内结束日期（含）；null = 至今。 */
  to: string | null;
  /** 段内期数。 */
  draws: number;
  /** 主号检验。 */
  main: ChiSquareResult;
  /** 特别号检验（无特别号的彩种为 null）。 */
  special: ChiSquareResult | null;
  /** 多重检验校正（Holm-Bonferroni）后的主号 p 值（仅分年检验填充）。 */
  adjustedMainPValue?: number;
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
  /** 主号检验（全历史）。 */
  main: ChiSquareResult;
  /** 特别号检验（全历史；无特别号的彩种为 null）。 */
  special: ChiSquareResult | null;
  /** 号码区间的分界（展示用）。 */
  mainMin: number;
  mainMax: number;
  /** 特别号区间的分界。 */
  specialMin: number | null;
  specialMax: number | null;
  /**
   * 分年明细（从早到晚）。用来定位偏离出现在哪一段时间 ——
   * 「整体偏离」和「某几年偏离」是完全不同的两件事。
   */
  years: RandomnessSegment[];
  /**
   * 已知可信的历史起点（来自彩种目录）；null = 全历史都可信。
   * 存在这个字段的彩种，其更早的历史数据已知有系统性偏差。
   */
  trustedFrom: string | null;
  /** 可信区段（trustedFrom 之后）的检验结果；null = 未定义可信区段或样本不足。 */
  trusted: RandomnessSegment | null;
  /**
   * 偏离是否**只**出现在可信起点之前的旧历史里。
   *
   * true → 是历史数据口径问题，不是开奖机制问题（结论要按这个口径说）。
   */
  legacyOnly: boolean;
  /** 滑动窗口 + CUSUM 结构性变点检测（若样本充足）。 */
  changePoint?: RandomnessChangePoint | null;
  /** 序列独立性（游程检验）与和值分布审计（可信区间样本）。 */
  serialAudit?: SerialAudit;
}

/** 参与分段检验的最少期数：低于这个数，卡方检验的 p 值没有意义。 */
export const MIN_DRAWS_PER_SEGMENT = 60;

/** 一期开奖的号码（已解析成数字）。 */
interface ParsedDraw {
  draw_date: string;
  main: number[];
  special: number[];
}

/**
 * Holm-Bonferroni 步降多重检验校正（控制族错误率 FWER）。
 * 分年检验同时跑 M 个独立年份时，不校正会把偶发年份的噪声误判为显著偏离。
 */
export function holmBonferroniAdjust(pValues: readonly number[]): number[] {
  const m = pValues.length;
  if (m === 0) return [];
  const order = pValues
    .map((p, index) => ({ p: Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 1, index }))
    .sort((a, b) => a.p - b.p);
  const adjusted = new Array<number>(m);
  let runningMax = 0;
  for (let rank = 0; rank < m; rank++) {
    const val = Math.min(1, order[rank]!.p * (m - rank));
    runningMax = Math.max(runningMax, val);
    adjusted[order[rank]!.index] = runningMax;
  }
  return adjusted;
}

/**
 * 对一组开奖做均匀性检验（主号 + 特别号）。
 */
function testSegment(
  draws: ParsedDraw[],
  mainMin: number,
  mainMax: number,
  mainPick: number,
  specialMin: number | null,
  specialMax: number | null,
  specialPick: number | null,
): { main: ChiSquareResult; special: ChiSquareResult | null } {
  const mainCells = mainMax - mainMin + 1;
  const specialCells = specialMin !== null && specialMax !== null ? specialMax - specialMin + 1 : 0;

  const mainCounts = new Array<number>(mainCells).fill(0);
  const specialCounts = new Array<number>(Math.max(0, specialCells)).fill(0);

  for (const draw of draws) {
    for (const n of draw.main) {
      const index = n - mainMin;
      if (index >= 0 && index < mainCounts.length) mainCounts[index]! += 1;
    }
    if (specialCounts.length > 0 && specialMin !== null) {
      for (const n of draw.special) {
        const index = n - specialMin;
        if (index >= 0 && index < specialCounts.length) specialCounts[index]! += 1;
      }
    }
  }

  const main = chiSquareAgainstUniform(mainCounts, draws.length, mainPick);
  const special =
    specialCounts.length > 1 && specialPick !== null
      ? chiSquareAgainstUniform(specialCounts, draws.length, specialPick)
      : null;
  return { main, special };
}

/**
 * 取某个彩种的随机性体检结果（查库）。
 *
 * **严格逐彩种**：号码范围、每期取号个数、特别号规则都取自该彩种自己的目录定义，
 * 查询也只取该彩种的期数 —— 8 个彩种混在一起算毫无意义。
 *
 * 用该彩种最近的 lastIssues 期（上限 5000，避免极端长历史下的慢查询），
 * 同时给出**分年明细**：整体检验只能告诉你「有没有偏离」，
 * 分年才能告诉你「偏离在哪一段时间」——
 * 大乐透就是靠这个才分清「数据口径问题」和「开奖机制问题」。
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
  const trustedFrom = getTrustedHistoryFrom(gameCode);

  const [rows] = await db.query(
    `SELECT draw_date, numbers_main, numbers_special
       FROM (
         SELECT draw_date, numbers_main, numbers_special
           FROM draws
          WHERE game_code = ?
          ORDER BY draw_date DESC
          LIMIT ?
       ) recent`,
    [gameCode, lastIssues],
  );
  const draws = (rows as Array<{ draw_date: string; numbers_main: string; numbers_special: string }>)
    .map((row) => ({
      draw_date: row.draw_date,
      main: parseNumbers(row.numbers_main),
      special: parseNumbers(row.numbers_special),
    }))
    .sort((a, b) => a.draw_date.localeCompare(b.draw_date));
  if (draws.length < 100) return null;

  const { main, special } = testSegment(
    draws, mainMin, mainMax, mainPick, specialMin, specialMax, specialPick,
  );

  // 分年明细：从早到晚。
  const byYear = new Map<string, ParsedDraw[]>();
  for (const draw of draws) {
    const year = draw.draw_date.slice(0, 4);
    const bucket = byYear.get(year);
    if (bucket) bucket.push(draw);
    else byYear.set(year, [draw]);
  }
  const years: RandomnessSegment[] = [];
  for (const [year, bucket] of [...byYear.entries()].sort()) {
    if (bucket.length < MIN_DRAWS_PER_SEGMENT) continue;
    const seg = testSegment(
      bucket, mainMin, mainMax, mainPick, specialMin, specialMax, specialPick,
    );
    years.push({
      label: year,
      from: `${year}-01-01`,
      to: `${year}-12-31`,
      draws: bucket.length,
      main: seg.main,
      special: seg.special,
    });
  }
  const adjustedYearPs = holmBonferroniAdjust(years.map((y) => y.main.pValue));
  for (let i = 0; i < years.length; i++) {
    years[i]!.adjustedMainPValue = adjustedYearPs[i]!;
  }

  // 可信区段：目录里标了 trustedHistoryFrom 的彩种才需要。
  let trusted: RandomnessSegment | null = null;
  if (trustedFrom) {
    const bucket = draws.filter((d) => d.draw_date >= trustedFrom);
    if (bucket.length >= MIN_DRAWS_PER_SEGMENT) {
      const seg = testSegment(
        bucket, mainMin, mainMax, mainPick, specialMin, specialMax, specialPick,
      );
      trusted = {
        label: `${trustedFrom} 起`,
        from: trustedFrom,
        to: null,
        draws: bucket.length,
        main: seg.main,
        special: seg.special,
      };
    }
  }

  const overallDeviates = main.verdict === 'deviates' || (special?.verdict === 'deviates');
  const trustedClean =
    trusted !== null &&
    trusted.main.verdict === 'consistent' &&
    (trusted.special === null || trusted.special.verdict === 'consistent');

  const cpDraws = (trustedFrom ? draws.filter((d) => d.draw_date >= trustedFrom) : draws)
    .map((d) => ({ draw_date: d.draw_date, numbers: d.main }));
  const changePoint = detectRandomnessChangePoint(cpDraws, mainMin, mainMax, mainPick);

  const expectedSumMid = mainPick * ((mainMin + mainMax) / 2);
  const sumBits = cpDraws.map((d) => d.numbers.reduce((a, b) => a + b, 0) >= expectedSumMid);
  const serialAudit: SerialAudit = {
    sumRuns: runsTest(sumBits),
    sumMean: sumDistributionTest(
      cpDraws.map((d) => d.numbers),
      mainMin,
      mainMax,
      mainPick,
      Boolean(def.positional),
    ),
  };

  return {
    gameCode,
    cells: mainMax - mainMin + 1,
    pickPerDraw: mainPick,
    totalDraws: draws.length,
    main,
    special,
    mainMin,
    mainMax,
    specialMin,
    specialMax,
    years,
    trustedFrom,
    trusted,
    legacyOnly: overallDeviates && trustedClean,
    changePoint,
    serialAudit,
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
