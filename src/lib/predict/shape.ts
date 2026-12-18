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
 * 把模型的原始输出归一化成「每个号码开出来的概率」。
 *
 * 两种形状，两种口径：
 *
 * · **袋模型**（双色球 6/33、大乐透 5/35、七乐彩 7/30、快乐8 20/80）：
 *   模型最后一层是 `Dense(n, 'sigmoid')` + BCE —— 每个号码**独立**的
 *   「这个号会不会开出来」的概率，全部加起来 ≈ 一期的号码个数（快乐8 ≈ 20）。
 *   所以这里**保留概率口径**（只按温度做一次 logit 标定）。
 *
 *   ⚠ 早先这里做的是 softmax：把 80 个概率压成一个「和为 1 的份额分布」，
 *   后果是三个：
 *     · 「选 10 个号的期望命中」= Σp 算出来只有 0.14（真实期望 2.5）；
 *     · Brier 比的是「和为 1 的分布」与「20 个 1 的 multi-hot」，完全失真 ——
 *       留出集晋升门禁与自适应回测权重都在比无意义的数；
 *     · 深度学习分支的量级被压到 1/20，融合时它的有效权重被严重低估。
 *
 * · **按位模型**（3D / 排列3 / 排列5 / 七星彩）：每一位是一个**类别分布**
 *   （该位开出哪个数字），所以逐位 softmax；再由 `normalizeSlices` 逐位 L1。
 */
export function normalizeLogits(logits: number[], shape: ScoreShape, temperature: number): number[] {
  const temp = Math.max(temperature, 1e-5);
  if (!isPositional(shape)) {
    // 袋模型：模型输出已经是概率；温度作用在 logit 上再压回 sigmoid，
    // 口径与按位路径「logits → softmax」一致（T=1 时恒等）。
    const eps = 1e-6;
    return logits.map((p) => {
      const clamped = Math.min(1 - eps, Math.max(eps, p));
      const logit = Math.log(clamped / (1 - clamped));
      return 1 / (1 + Math.exp(-logit / temp));
    });
  }

  const out = new Array(shape.flatSize).fill(0);
  const eps = 1e-12;
  for (let position = 1; position <= shape.positions; position++) {
    const start = (position - 1) * shape.poolSize;
    const slice = logits.slice(start, start + shape.poolSize);
    // 训练端按位模型最后一层也是 sigmoid（输出在 [0, 1] 概率空间）；
    // 直接对概率做 softmax 会把 10:1 的置信度压缩成 ~1.5:1。
    // 若切片全部落在 [0, 1]，先取 ln(p) 做幂次温度标定 p^(1/T) 再逐位归一；
    // 若传入的是无界原始 logits（存在 <0 或 >1），走标准温度 softmax。
    const isProbSlice = slice.every((v) => Number.isFinite(v) && v >= 0 && v <= 1);
    const effective = isProbSlice
      ? slice.map((p) => Math.log(Math.max(eps, p)))
      : slice;
    const maxLogit = Math.max(...effective);
    const expVals = effective.map((value) => Math.exp((value - maxLogit) / temp));
    const sumExp = expVals.reduce((a, b) => a + b, 0);
    const divisor = sumExp > 0 && Number.isFinite(sumExp) ? sumExp : shape.poolSize;
    for (let i = 0; i < shape.poolSize; i++) {
      out[start + i] = sumExp > 0 && Number.isFinite(sumExp)
        ? expVals[i]! / divisor
        : 1 / shape.poolSize;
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

/**
 * 一注的**期望命中个数**（按模型给的每号概率算）。
 *
 * 这就是「80 选 10，命中 20 个号里的几个」的量化答案：
 *   · 袋模型（快乐8 / 双色球 / 大乐透 / 七乐彩）：
 *     Σ 这一注号码各自的开出概率 —— 概率之和 ≈ 一期号码个数，
 *     所以选 10 个号的期望命中大约在 2.5 上下（随机基准）。
 *   · 按位模型（3D / 排列3 / 排列5 / 七星彩）：
 *     Σ 每一位该位数字的概率（各位是类别分布，和为 1）。
 *
 * @param combo      这一注的号码（按位时有序）
 * @param scores     分数向量（袋模型：长度 = 号码池；按位：positions × 号码池）
 * @param shape      分数向量的形状
 * @param mainMin    号码下界（数字型彩种为 0）
 */
/**
 * 随机选一注的**期望命中**基准（与 expectedHitsForCombo 同口径）。
 *
 *   · 袋模型：一注号数 × 每期开号数 / 号码池大小
 *     （快乐8 选十 = 10 × 20/80 = 2.50，双色球 = 6 × 6/33 ≈ 1.09）；
 *   · 按位模型：位数 / 号码池大小 —— expectedHitsForCombo 对按位形状算的是
 *     「各位命中概率之和」，均匀模型下每一位命中概率都是 1/N，所以基准是
 *     positions/N（3D = 3/10 = 0.30；直选全中概率 (1/N)^positions 是另一回事）。
 */
export function randomExpectedHitsBaseline(
  shape: ScoreShape,
  betPick: number,
  drawPickCount: number,
): number {
  if (isPositional(shape)) return shape.positions / shape.poolSize;
  return betPick * (drawPickCount / shape.poolSize);
}

export function expectedHitsForCombo(
  combo: readonly number[],
  scores: readonly number[],
  shape: ScoreShape,
  mainMin: number,
): number {
  if (combo.length === 0 || scores.length === 0) return 0;
  let total = 0;
  if (isPositional(shape)) {
    for (let position = 0; position < combo.length; position++) {
      const number = combo[position]!;
      const index = flatIndexOf(position + 1, number - mainMin + 1, shape);
      const value = scores[index];
      total += typeof value === 'number' && Number.isFinite(value) ? value : 0;
    }
    return total;
  }
  for (const number of combo) {
    const value = scores[number - mainMin];
    total += typeof value === 'number' && Number.isFinite(value) ? value : 0;
  }
  return total;
}
