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

import { extractFeatures } from './features';

/** 号码池大小上限：用 Gosper's hack 枚举 k-子集，15 个号（C(15,6)=5005）可秒级完成。 */
export const MAX_POOL_SIZE = 15;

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
  /** 理论最少注数下界（Schönheim / 体积下界），供评估矩阵压缩率。 */
  lowerBound: number;
  /** 贪心后经冗余消除裁掉的注数。 */
  prunedCount: number;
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

/** 预计算 0..(2^poolSize - 1) 的置位数表（poolSize ≤ 12 → ≤ 4096 字节）。 */
function buildPopcountTable(poolSize: number): Uint8Array {
  const size = 1 << poolSize;
  const table = new Uint8Array(size);
  for (let mask = 1; mask < size; mask++) {
    table[mask] = table[mask >> 1]! + (mask & 1);
  }
  return table;
}

/**
 * 枚举池中所有 k 元子集（Gosper's hack，直接按字典序跳到下一个置位数为 k 的掩码）。
 */
function allSubsets(poolSize: number, k: number): number[] {
  const out: number[] = [];
  if (k === 0) {
    out.push(0);
    return out;
  }
  if (k > poolSize) return out;
  const limit = 1 << poolSize;
  let mask = (1 << k) - 1;
  while (mask < limit) {
    out.push(mask);
    const c = mask & -mask;
    const r = mask + c;
    mask = (((r ^ mask) >>> 2) / c) | r;
  }
  return out;
}

/**
 * 覆盖设计的理论最少注数下界。
 *
 * · 体积下界：一注（k 个号）最多覆盖 Σ_{j=t}^{min(k,g)} C(k,j)·C(v-k, g-j) 个 g-子集；
 * · 当 g = t 时，叠加经典 Schönheim 递推下界 L(v, k, t)。
 */
export function coveringLowerBound(
  poolSize: number,
  pickCount: number,
  hitTarget: number,
  guarantee: number,
): number {
  const totalUniverse = combinations(poolSize, guarantee);
  let maxCoverPerBet = 0;
  const upperJ = Math.min(pickCount, guarantee);
  for (let j = hitTarget; j <= upperJ; j++) {
    maxCoverPerBet += combinations(pickCount, j) * combinations(poolSize - pickCount, guarantee - j);
  }
  const volumeBound = maxCoverPerBet > 0 ? Math.ceil(totalUniverse / maxCoverPerBet) : 1;
  if (guarantee !== hitTarget) return Math.max(1, volumeBound);

  // Schönheim 下界：L(v, k, t) = ceil(v/k * ceil((v-1)/(k-1) * ... ))
  let sb = 1;
  for (let i = hitTarget - 1; i >= 0; i--) {
    sb = Math.ceil(((poolSize - i) * sb) / (pickCount - i));
  }
  return Math.max(1, volumeBound, sb);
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
  const popcount = buildPopcountTable(poolSize);
  const universe = allSubsets(poolSize, guarantee);
  const candidates = allSubsets(poolSize, pickCount);
  const minNum = Math.min(...pool);
  const maxNum = Math.max(...pool);
  const popCache = new Map<number, number>();
  const popularityOfMask = (mask: number): number => {
    const cached = popCache.get(mask);
    if (cached !== undefined) return cached;
    const nums: number[] = [];
    for (let i = 0; i < poolSize; i++) {
      if (mask & (1 << i)) nums.push(pool[i]!);
    }
    const pop = nums.length >= 2 ? extractFeatures(nums, { mainMin: minNum, mainMax: maxNum }).popularity : 0;
    popCache.set(mask, pop);
    return pop;
  };

  // 贪心：每轮挑「能覆盖最多未覆盖保证集合」的候选注；
  // 覆盖数相同时，优先挑「反大众热选度」最低的注（Ziemba/MacLean 减少分奖）。
  let uncovered = universe.slice();
  const chosen: number[] = [];

  while (uncovered.length > 0) {
    let best = -1;
    let bestGain = 0;
    let bestPop = Number.POSITIVE_INFINITY;
    for (const candidate of candidates) {
      let gain = 0;
      for (let i = 0; i < uncovered.length; i++) {
        if (popcount[candidate & uncovered[i]!]! >= hitTarget) gain++;
      }
      if (gain > bestGain) {
        bestGain = gain;
        best = candidate;
        bestPop = Number.POSITIVE_INFINITY;
      } else if (gain === bestGain && gain > 0 && best >= 0) {
        if (bestPop === Number.POSITIVE_INFINITY) bestPop = popularityOfMask(best);
        const candPop = popularityOfMask(candidate);
        if (candPop < bestPop) {
          best = candidate;
          bestPop = candPop;
        }
      }
    }
    // 没有候选能再覆盖新的保证集合了（理论上不会发生：全排列一定能覆盖）
    if (best < 0 || bestGain === 0) break;

    const remaining: number[] = [];
    for (let i = 0; i < uncovered.length; i++) {
      const subset = uncovered[i]!;
      if (popcount[best & subset]! < hitTarget) {
        remaining.push(subset);
      }
    }
    uncovered = remaining;
    chosen.push(best);
  }
  const coveredCount = universe.length - uncovered.length;

  // 冗余消除（Redundancy Pruning）：贪心前几注有时会被后续注完全覆盖，
  // 逐注检查能否在不破坏覆盖的前提下剔除（先检查热选度高的注）。
  let prunedCount = 0;
  if (coveredCount === universe.length && chosen.length > 1) {
    const coverTimes = new Uint16Array(universe.length);
    for (const mask of chosen) {
      for (let u = 0; u < universe.length; u++) {
        if (popcount[mask & universe[u]!]! >= hitTarget) coverTimes[u]! += 1;
      }
    }
    for (let idx = chosen.length - 1; idx >= 0; idx--) {
      const mask = chosen[idx]!;
      let redundant = true;
      for (let u = 0; u < universe.length; u++) {
        if (popcount[mask & universe[u]!]! >= hitTarget && coverTimes[u]! <= 1) {
          redundant = false;
          break;
        }
      }
      if (redundant) {
        for (let u = 0; u < universe.length; u++) {
          if (popcount[mask & universe[u]!]! >= hitTarget) coverTimes[u]! -= 1;
        }
        chosen.splice(idx, 1);
        prunedCount += 1;
      }
    }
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
    lowerBound: coveringLowerBound(poolSize, pickCount, hitTarget, guarantee),
    prunedCount,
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
  const popcount = buildPopcountTable(pool.length);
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
      if (popcount[betMask & subset]! >= hitTarget) {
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
