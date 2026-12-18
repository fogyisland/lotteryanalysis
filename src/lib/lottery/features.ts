// src/lib/lottery/features.ts
//
// 组合形态特征 + 反大众「热选度」。
//
// 为什么要有这层：预测引擎给的是**逐号概率**，而实际选号关心的是
// **整注的形态**（和值、跨度、AC 值、奇偶比、区间比…）——
// 这些指标刻画的是「这注号码在组合空间里的位置」，而不是中奖概率。
//
// 两个用途：
//   1. 过滤：形态落在高密度区间（和值中段、AC 值够高、奇偶不极端）的组合，
//      其余组合在组合空间里占比极低（虽然单注概率相同）。
//   2. 反大众：同样是「看起来随机」的两注号码，一注是 01-02-03-04-05-06
//      （人人会买），另一注是 08-15-22-27-31-33（少人选）。
//      中奖概率完全相同，但前者中奖时**更可能与人分奖** ——
//      这才是 EV 层面唯一能动的地方（不改变中奖率，只改变分到的钱）。
//
// 约定与 app/lib/analysis.ts 保持一致：
//   · 大小分界 = 区间正中向上取整（双色球 1–33 → 17；3D 0–9 → 4）
//   · 质数表 ≤100；1 既非质数也非合数，统计时算作合数
//   · 区间三等分，末尾不足时归入第三区

/** 质数表（≤100，覆盖当前所有彩种的号码上界）。 */
const PRIMES = new Set([
  2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47,
  53, 59, 61, 67, 71, 73, 79, 83, 89, 97,
]);

/** 组合的形态特征。 */
export interface ComboFeatures {
  /** 排序后的号码。 */
  numbers: number[];
  /** 和值。 */
  sum: number;
  /** 跨度 = 最大号 - 最小号。 */
  span: number;
  /**
   * AC 值（号码复杂度）：两两差值的不同个数 - (号码个数 - 1)。
   *
   * 越接近号码个数 - 1，说明号码离散度越高（连号/等差会拉低它）。
   */
  acValue: number;
  oddCount: number;
  evenCount: number;
  bigCount: number;
  smallCount: number;
  primeCount: number;
  compositeCount: number;
  /** 三区分布（各区号码个数）。 */
  zoneCounts: [number, number, number];
  /** 连号组数（相邻号码连成一段算一组）。 */
  consecutiveGroups: number;
  /** 最长连号长度。 */
  longestConsecutive: number;
  /** 同尾号组数（末位相同的算一组）。 */
  tailGroups: number;
  /** 是否等差数列。 */
  isArithmetic: boolean;
  /** 是否对称图形（首尾之和 = 中间两数之和）。 */
  isSymmetric: boolean;
  /** 反大众热选度 0–100：越高越「大众」（容易撞号分奖）。 */
  popularity: number;
  /** 触发热度的具体原因（给用户看，避免黑箱）。 */
  popularityReasons: string[];
}

export interface FeatureOptions {
  /** 主号下界（3D 等数字型彩种是 0）。 */
  mainMin: number;
  /** 主号上界。 */
  mainMax: number;
}

/** 大小分界：区间正中向上取整。 */
export function midpointOf(mainMin: number, mainMax: number): number {
  return mainMin + Math.ceil((mainMax - mainMin + 1) / 2) - 1;
}

/** 三区分界（与 app/lib/analysis.ts 一致）。 */
export function zoneBounds(
  mainMin: number,
  mainMax: number,
): [number, number, number, number, number, number] {
  const size = mainMax - mainMin + 1;
  const step = Math.ceil(size / 3);
  return [
    mainMin, mainMin + step - 1,
    mainMin + step, mainMin + 2 * step - 1,
    mainMin + 2 * step, mainMax,
  ];
}

/**
 * 计算一注号码的形态特征。
 *
 * 纯函数：同样的号码永远得到同样的结果（可复现，不引入随机）。
 */
export function extractFeatures(
  numbers: readonly number[],
  options: FeatureOptions,
): ComboFeatures {
  const nums = [...numbers].sort((a, b) => a - b);
  const { mainMin, mainMax } = options;
  const midpoint = midpointOf(mainMin, mainMax);
  const [z1Lo, z1Hi, z2Lo, z2Hi] = zoneBounds(mainMin, mainMax);

  let oddCount = 0, evenCount = 0, bigCount = 0, smallCount = 0;
  let primeCount = 0, compositeCount = 0;
  const zoneCounts: [number, number, number] = [0, 0, 0];

  for (const n of nums) {
    if (n % 2 === 0) evenCount++; else oddCount++;
    if (n > midpoint) bigCount++; else smallCount++;
    if (n >= 2 && PRIMES.has(n)) primeCount++; else compositeCount++;
    if (n >= z1Lo && n <= z1Hi) zoneCounts[0]++;
    else if (n >= z2Lo && n <= z2Hi) zoneCounts[1]++;
    else zoneCounts[2]++;
  }

  // AC 值：两两差值的不同个数 - (个数 - 1)
  const diffs = new Set<number>();
  for (let i = 0; i < nums.length; i++) {
    for (let j = i + 1; j < nums.length; j++) {
      diffs.add(Math.abs(nums[i]! - nums[j]!));
    }
  }
  const acValue = diffs.size - Math.max(0, nums.length - 1);

  // 连号组数与最长连号（只算长度 ≥2 的连续段 —— 孤立的号不算「连号」）
  let consecutiveGroups = 0;
  let longestConsecutive = 0;
  let runLength = 0;
  for (let i = 0; i < nums.length; i++) {
    if (i > 0 && nums[i]! === nums[i - 1]! + 1) {
      runLength++;
    } else {
      if (runLength >= 2) consecutiveGroups++;
      runLength = 1;
    }
    if (runLength >= 2 && runLength > longestConsecutive) longestConsecutive = runLength;
  }
  if (runLength >= 2) consecutiveGroups++;

  // 同尾号组数
  const tails = new Map<number, number>();
  for (const n of nums) {
    const t = n % 10;
    tails.set(t, (tails.get(t) ?? 0) + 1);
  }
  const tailGroups = [...tails.values()].filter((c) => c >= 2).length;

  // 等差
  const step = nums.length > 1 ? nums[1]! - nums[0]! : 0;
  const isArithmetic = nums.length > 2 && step > 0
    && nums.every((n, i) => i === 0 || n - nums[i - 1]! === step);

  // 对称图形：首尾之和 = 中间两数之和（4 个及以上才有意义）
  const isSymmetric = nums.length >= 4
    && nums[0]! + nums[nums.length - 1]! === nums[1]! + nums[nums.length - 2]!;

  const sum = nums.reduce((acc, n) => acc + n, 0);
  const { popularity, popularityReasons } = popularityOf(nums, {
    sum,
    isArithmetic,
    isSymmetric,
    consecutiveGroups,
    tailGroups,
  });

  return {
    numbers: nums,
    sum,
    span: nums.length > 0 ? nums[nums.length - 1]! - nums[0]! : 0,
    acValue,
    oddCount,
    evenCount,
    bigCount,
    smallCount,
    primeCount,
    compositeCount,
    zoneCounts,
    consecutiveGroups,
    longestConsecutive,
    tailGroups,
    isArithmetic,
    isSymmetric,
    popularity,
    popularityReasons,
  };
}

/**
 * 各类「大众特征」的加分权重（依据 Ziemba & MacLean 1992 / Simon 1999 选号偏好实证）。
 *
 * 日历偏好多集中在 1–12（既能当月份又能当日期，选号密度最高）和 13–31（仅日期），
 * ≥32 号码则几乎不受日历偏好影响；再叠加形态特征（连号、等差、对称、同尾）。
 */
const POPULARITY_WEIGHTS = {
  /** 每个 1–12 的号：同时落入月份与日期区间，大众重叠度最高 */
  monthDay: 5,
  /** 每个 13–31 的号：落入日期区间（≥32 记 0） */
  dayOnly: 2,
  /** 每组连号：连号是最容易被手工选出来的形态之一 */
  consecutive: 14,
  /** 整个组合是等差数列 */
  arithmetic: 16,
  /** 对称图形（彩票图案） */
  symmetric: 12,
  /** 和值是圆整数（末位 0 或 5） */
  roundSum: 8,
  /** 全奇或全偶 */
  sameParity: 6,
  /** 每组同尾号 */
  sameTail: 8,
};

/** 热选度超过这个分就算「偏大众」。 */
export const POPULAR_THRESHOLD = 50;

function popularityOf(
  nums: number[],
  ctx: {
    sum: number;
    isArithmetic: boolean;
    isSymmetric: boolean;
    consecutiveGroups: number;
    tailGroups: number;
  },
): { popularity: number; popularityReasons: string[] } {
  const reasons: string[] = [];
  let points = 0;

  const monthDayCount = nums.filter((n) => n >= 1 && n <= 12).length;
  const dayOnlyCount = nums.filter((n) => n >= 13 && n <= 31).length;
  if (monthDayCount > 0) {
    points += POPULARITY_WEIGHTS.monthDay * monthDayCount;
    reasons.push(`${monthDayCount} 个号落在月/日高频生日号区间（1–12）`);
  }
  if (dayOnlyCount > 0) {
    points += POPULARITY_WEIGHTS.dayOnly * dayOnlyCount;
    reasons.push(`${dayOnlyCount} 个号落在日期生日号区间（13–31）`);
  }
  if (ctx.consecutiveGroups > 0) {
    points += POPULARITY_WEIGHTS.consecutive * ctx.consecutiveGroups;
    reasons.push(`含 ${ctx.consecutiveGroups} 组连号`);
  }
  if (ctx.isArithmetic) {
    points += POPULARITY_WEIGHTS.arithmetic;
    reasons.push('等差数列');
  }
  if (ctx.isSymmetric) {
    points += POPULARITY_WEIGHTS.symmetric;
    reasons.push('对称图形');
  }
  if (ctx.sum > 0 && ctx.sum % 5 === 0) {
    points += POPULARITY_WEIGHTS.roundSum;
    reasons.push(`和值 ${ctx.sum} 是圆整数`);
  }
  const allOdd = nums.length > 0 && nums.every((n) => n % 2 === 1);
  const allEven = nums.length > 0 && nums.every((n) => n % 2 === 0);
  if (allOdd || allEven) {
    points += POPULARITY_WEIGHTS.sameParity;
    reasons.push('全奇或全偶');
  }
  if (ctx.tailGroups > 0) {
    points += POPULARITY_WEIGHTS.sameTail * ctx.tailGroups;
    reasons.push(`含 ${ctx.tailGroups} 组同尾号`);
  }

  // 饱和映射：0 分 → 0，权重累加越多越接近 100
  const popularity = Math.round(100 * (1 - Math.exp(-points / 45)));
  return { popularity, popularityReasons: reasons };
}

/**
 * 形态过滤：判断一注号码是否落在「高密度形态区」。
 *
 * 规则来自彩票目录的 ruleRanges（和值区间、跨度、奇偶比、冷热比），
 * 这里额外支持 AC 值下界与「热选度上限」（反大众过滤）。
 */
export interface ShapeFilter {
  sumRange?: [number, number];
  spanRange?: [number, number];
  oddRatio?: [number, number];
  acMin?: number;
  /** 热选度上限（超过即视为「太大众」） */
  popularityMax?: number;
}

export interface ShapeVerdict {
  pass: boolean;
  /** 未通过的原因（中文，直接展示）。 */
  reasons: string[];
}

/** 按形态规则过滤一注号码。 */
export function checkShape(
  features: ComboFeatures,
  filter: ShapeFilter,
): ShapeVerdict {
  const reasons: string[] = [];

  if (filter.sumRange) {
    const [lo, hi] = filter.sumRange;
    if (features.sum < lo || features.sum > hi) {
      reasons.push(`和值 ${features.sum} 不在 [${lo}, ${hi}]`);
    }
  }
  if (filter.spanRange) {
    const [lo, hi] = filter.spanRange;
    if (features.span < lo || features.span > hi) {
      reasons.push(`跨度 ${features.span} 不在 [${lo}, ${hi}]`);
    }
  }
  if (filter.oddRatio) {
    const [lo, hi] = filter.oddRatio;
    if (features.oddCount < lo || features.oddCount > hi) {
      reasons.push(`奇数个数 ${features.oddCount} 不在 [${lo}, ${hi}]`);
    }
  }
  if (filter.acMin !== undefined && features.acValue < filter.acMin) {
    reasons.push(`AC 值 ${features.acValue} 低于下限 ${filter.acMin}`);
  }
  if (filter.popularityMax !== undefined && features.popularity > filter.popularityMax) {
    reasons.push(`热选度 ${features.popularity} 超过上限 ${filter.popularityMax}（太大众）`);
  }

  return { pass: reasons.length === 0, reasons };
}
