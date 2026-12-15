// src/lib/predict/shape.ts
//
// 分数向量的「形状」工具。
//
// 预测引擎有两种号码区：
//   · 袋模型（positions = 1）：一期固定取 k 个无序号码（双色球红球、大乐透前区、后区）。
//     分数向量长度 = 号码池大小，索引 i 对应号码池第 i 个。
//   · 按位模型（positions > 1）：每期有固定位数的有序数字（3D / 排列3 / 排列5 /
//     七星彩主号）。分数向量是扁平的分位分布，长度 = 位数 × 号码池大小，
//     索引 = 位置序号 × 号码池大小 + 号码索引。
//
// 为什么用扁平数组而不是二维数组：三路 provider 的接口都返回 number[]，
// 融合、平滑、Brier 全是对同一个向量做逐元素运算；把「位置」编码进索引，
// 这些既有算子不用改，也不会多一层对象分配。

export interface ScoreShape {
  /** 按位位数；1 = 袋模型。 */
  positions: number;
  /** 号码池大小（上界 - 下界 + 1）。 */
  poolSize: number;
  /** 扁平向量长度 = positions × poolSize。 */
  flatSize: number;
}

export function scoreShape(poolSize: number, positions?: number): ScoreShape {
  const safePositions = Number.isInteger(positions) && positions && positions > 1 ? positions : 1;
  return {
    positions: safePositions,
    poolSize,
    flatSize: safePositions * poolSize,
  };
}

export function isPositional(shape: ScoreShape): boolean {
  return shape.positions > 1;
}

/** 扁平索引 → 该位置上的号码索引（1..poolSize）。 */
export function numberIndexAt(flatIndex: number, shape: ScoreShape): number {
  return (flatIndex % shape.poolSize) + 1;
}

/** 号码索引（1..poolSize）→ 某位置上的扁平索引。 */
export function flatIndexOf(position: number, numberIndex: number, shape: ScoreShape): number {
  return (position - 1) * shape.poolSize + (numberIndex - 1);
}

/** 取某个位置的切片（返回副本，避免调用方改到原数组）。 */
export function slicePosition(values: number[], position: number, shape: ScoreShape): number[] {
  const start = (position - 1) * shape.poolSize;
  return values.slice(start, start + shape.poolSize);
}

/**
 * 按位归一化：每个位置单独 softmax。
 *
 * DL 分支输出的是原始 logits（长度 = positions × poolSize）。袋模型下整段做一个
 * softmax；按位模型下必须**逐位**做 —— 对 3 位 × 10 个数字的扁平向量整体
 * softmax，会把「三位之和为 1」当成约束，每位只分到约 1/3 的概率质量。
 */
export function normalizeLogits(logits: number[], shape: ScoreShape, temperature: number): number[] {
  const temp = Math.max(temperature, 1e-5);
  if (!isPositional(shape)) {
    const maxLogit = Math.max(...logits);
    const scaled = logits.map((value) => value / temp);
    const expVals = scaled.map((value) => Math.exp(value - maxLogit));
    const sumExp = expVals.reduce((a, b) => a + b, 0);
    return expVals.map((value) => value / sumExp);
  }

  const out = new Array(shape.flatSize).fill(0);
  for (let position = 1; position <= shape.positions; position++) {
    const start = (position - 1) * shape.poolSize;
    const slice = logits.slice(start, start + shape.poolSize);
    const maxLogit = Math.max(...slice);
    const scaled = slice.map((value) => value / temp);
    const expVals = scaled.map((value) => Math.exp(value - maxLogit));
    const sumExp = expVals.reduce((a, b) => a + b, 0);
    for (let i = 0; i < shape.poolSize; i++) {
      out[start + i] = expVals[i]! / sumExp;
    }
  }
  return out;
}

/**
 * 按位归一化「概率」切片：每个位置各自 L1 归一。
 *
 * 与 normalizeLogits 的区别：这里是输入已是概率（融合后的分数），不是 logits。
 * 为什么必须逐位归一：融合算子是全局 L1（见 fuse.ts），对 3 位 × 10 个数字的
 * 扁平向量整体归一后，每位只分到 1/3 的概率质量；直接展示会让「每位之和」
 * 不是 1，Brier 也只按整体尺度判定。逐位归一把每份切片还原成分布。
 */
export function normalizeSlices(values: number[], shape: ScoreShape): number[] {
  if (!isPositional(shape)) return values;
  const out = new Array(shape.flatSize).fill(0);
  for (let position = 1; position <= shape.positions; position++) {
    const start = (position - 1) * shape.poolSize;
    const slice = values.slice(start, start + shape.poolSize);
    const sum = slice.reduce((a, b) => a + b, 0);
    const divisor = sum > 0 ? sum : 1;
    for (let i = 0; i < shape.poolSize; i++) {
      out[start + i] = slice[i]! / divisor;
    }
  }
  return out;
}

/**
 * 把分位分布折叠成一份「整体号码热度」。
 *
 * 组选玩法（3D / 排列3 不分位）需要袋模型的输入。折叠用「求和」而不是平均：
 * 组选命中的是「这些数字有没有出现」，任一位置的高分都应当计入。
 */
export function collapseToBag(values: number[], shape: ScoreShape): number[] {
  if (!isPositional(shape)) return values;
  const out = new Array(shape.poolSize).fill(0);
  for (let index = 0; index < shape.flatSize; index++) {
    out[index % shape.poolSize]! += values[index]!;
  }
  return out;
}

/**
 * Brier 分数（与 weight.ts 的袋模型口径一致，但按位判定）。
 *
 * @param probabilities 扁平概率向量
 * @param actualDraw    索引空间的实际号码（旧 → 新里的一期），长度 = positions
 */
export function brierScoreShaped(
  probabilities: number[],
  actualDraw: number[],
  shape: ScoreShape,
): number {
  if (probabilities.length === 0) return 0;

  if (!isPositional(shape)) {
    const actualSet = new Set(actualDraw);
    let sum = 0;
    for (let index = 0; index < probabilities.length; index++) {
      const y = actualSet.has(index + 1) ? 1 : 0;
      const diff = probabilities[index]! - y;
      sum += diff * diff;
    }
    return sum / probabilities.length;
  }

  let sum = 0;
  for (let position = 1; position <= shape.positions; position++) {
    const actual = actualDraw[position - 1];
    for (let number = 1; number <= shape.poolSize; number++) {
      const y = actual === number ? 1 : 0;
      const index = flatIndexOf(position, number, shape);
      // ⚠ 概率可能缺失/非有限：老模型留下的预测记录里，概率数组的长度与
      // 现在的分位形状对不上（老袋模型 10 个 vs 现在按位 3 位 × 10），
      // 索引会越界 → diff 变 NaN → 写库报「Unknown column 'NaN'」，
      // 一条坏记录还会中断整批评测。缺失的概率按 0 算（等于「这个号没被看好」）。
      const raw = probabilities[index];
      const p = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
      const diff = p - y;
      sum += diff * diff;
    }
  }
  return sum / shape.flatSize;
}

/** 按位直选命中数：位置与数字同时相同才算一个。 */
export function straightHitCount(predicted: readonly number[], actual: readonly number[]): number {
  const length = Math.min(predicted.length, actual.length);
  let hits = 0;
  for (let index = 0; index < length; index++) {
    if (predicted[index] === actual[index]) hits += 1;
  }
  return hits;
}
