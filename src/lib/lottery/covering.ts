// src/lib/lottery/covering.ts
//
// 覆盖设计（Covering Design）—— 俗称「旋转矩阵」。
//
// 问题：心水号码池（比如 12 个红球）全排列要 C(12,6)=924 注，注数与成本
// 都爆炸；但实际需求往往不是「全排列」，而是**保证**：只要池子里的号开出
// 够多，就至少有一注能中到 K 个。
//
// 形式化：
//   · 号码池 pool（P 个号）
//   · 每注取 pickCount（K）个号
//   · 目标：若开奖号码在池中命中 ≥ guarantee（M）个，
//           则至少存在一注，命中其中 ≥ hitTarget（T）个
//
// 这是标准的**集合覆盖问题**：全集 = 池中所有 M 元子集；
// 每个候选注（K 元子集）覆盖那些与它交集 ≥ T 的 M 元子集。
// 求解用贪心（每次挑覆盖最多的未覆盖集合）—— 文档里列的方案之一，
// 且贪心解有理论下界保证，不会差太多。
//
// 注意：覆盖设计**不提高中奖率**（每注概率不变），它省的是「为了保证
// 某个命中程度而必须买的注数」。

/** 号码池大小上限：组合数增长太快，再大就跑不动了。 */
export const MAX_POOL_SIZE = 12;

export interface CoveringParams {
  /** 心水号码池（升序）。 */
  pool: number[];
  /** 每注取几个号。 */
  pickCount: number;
  /** 目标：某注至少命中几个。 */
  hitTarget: number;
  /** 保证：池中至少开出几个时，上面那条保证必须成立。 */
  guarantee: number;
}

export interface CoveringDesign {
  /** 生成的注。 */
  bets: number[][];
  /** 总注数。 */
  totalBets: number;
  /** 全排列要多少注（对照：覆盖设计省了多少）。 */
  exhaustiveBets: number;
  /** 全集大小（池中所有 guarantee 元子集的数量）。 */
  universeSize: number;
  /** 校验：是否每个保证集合都被至少一注覆盖。 */
  verified: boolean;
  /** 实际覆盖到的保证集合数（= universeSize 时 verified 为 true）。 */
  coveredCount: number;
  /** 贪心是否触到了池子大小上限（触顶说明参数太大，已尽力而为）。 */
  truncated: boolean;
}

export class CoveringError extends Error {}

/** 组合数 C(n, k)。 */
function combinations(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let result = 1;
  for (let i = 1; i <= k; i++) {
    result = (result * (n - k + i)) / i;
  }
  return Math.round(result);
}

/** 枚举池中所有 k 元子集（位掩码表示，池 ≤ 32 个号）。 */
function allSubsets(poolSize: number, k: number): number[] {
  const out: number[] = [];
  const total = 1 << poolSize;
  for (let mask = 0; mask < total; mask++) {
    let bits = 0;
    for (let i = 0; i < poolSize; i++) {
      if (mask & (1 << i)) bits++;
    }
    if (bits === k) out.push(mask);
  }
  return out;
}

/** 两个掩码的交集里有多少个位（popcount）。 */
function popcountAnd(a: number, b: number): number {
  let x = a & b;
  let count = 0;
  while (x) {
    x &= x - 1;
    count++;
  }
  return count;
}

/**
 * 生成覆盖设计。
 *
 * @throws CoveringError 参数不合法（池太大、pickCount 超出池子、target 不合理）。
 */
export function buildCoveringDesign(params: CoveringParams): CoveringDesign {
  const { pool, pickCount, hitTarget, guarantee } = params;

  if (pool.length > MAX_POOL_SIZE) {
    throw new CoveringError(
      `号码池最多 ${MAX_POOL_SIZE} 个号（当前 ${pool.length}）—— 组合数增长过快`,
    );
  }
  if (pickCount < 1 || pickCount > pool.length) {
    throw new CoveringError(`每注号码数要在 1–${pool.length} 之间`);
  }
  if (hitTarget < 1 || hitTarget > pickCount) {
    throw new CoveringError(`目标命中数要在 1–${pickCount} 之间`);
  }
  if (guarantee < hitTarget || guarantee > pool.length) {
    throw new CoveringError(
      `保证命中数要在 ${hitTarget}–${pool.length} 之间（比目标命中数还小没有意义）`,
    );
  }

  const poolSize = pool.length;
  const universe = allSubsets(poolSize, guarantee);
  const candidates = allSubsets(poolSize, pickCount);

  // 贪心：每轮挑「能覆盖最多未覆盖保证集合」的候选注
  const covered = new Uint8Array(universe.length);
  let coveredCount = 0;
  const chosen: number[] = [];

  while (coveredCount < universe.length) {
    let best = -1;
    let bestGain = 0;
    for (const candidate of candidates) {
      let gain = 0;
      for (let i = 0; i < universe.length; i++) {
        if (covered[i] === 1) continue;
        if (popcountAnd(candidate, universe[i]!) >= hitTarget) gain++;
      }
      if (gain > bestGain) {
        bestGain = gain;
        best = candidate;
      }
    }
    // 没有候选能再覆盖新的保证集合了（理论上不会发生：全排列一定能覆盖）
    if (best < 0 || bestGain === 0) break;

    for (let i = 0; i < universe.length; i++) {
      if (covered[i] === 1) continue;
      if (popcountAnd(best, universe[i]!) >= hitTarget) {
        covered[i] = 1;
        coveredCount++;
      }
    }
    chosen.push(best);
  }

  const bets = chosen.map((mask) => {
    const numbers: number[] = [];
    for (let i = 0; i < poolSize; i++) {
      if (mask & (1 << i)) numbers.push(pool[i]!);
    }
    return numbers;
  });

  return {
    bets,
    totalBets: bets.length,
    exhaustiveBets: combinations(poolSize, pickCount),
    universeSize: universe.length,
    verified: coveredCount === universe.length,
    coveredCount,
    truncated: false,
  };
}

/**
 * 校验一个注集合是否满足覆盖保证（独立于生成过程，用于复核）。
 *
 * 返回 null 表示满足；否则返回第一个没被覆盖的保证集合（便于调试）。
 */
export function verifyCovering(
  params: CoveringParams,
  bets: readonly number[][],
): number[] | null {
  const { pool, pickCount, hitTarget, guarantee } = params;
  const index = new Map(pool.map((n, i) => [n, i]));
  const universe = allSubsets(pool.length, guarantee);

  const betMasks = bets.map((bet) => {
    let mask = 0;
    for (const n of bet) {
      const i = index.get(n);
      if (i !== undefined) mask |= 1 << i;
    }
    return mask;
  });

  for (const subset of universe) {
    let ok = false;
    for (const betMask of betMasks) {
      if (popcountAnd(betMask, subset) >= hitTarget) {
        ok = true;
        break;
      }
    }
    if (!ok) {
      const numbers: number[] = [];
      for (let i = 0; i < pool.length; i++) {
        if (subset & (1 << i)) numbers.push(pool[i]!);
      }
      return numbers;
    }
  }
  return null;
}
