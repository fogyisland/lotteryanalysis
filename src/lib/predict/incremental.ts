// 增量式贝叶斯与马尔可夫状态机：用于滚动回测（adaptiveWeights / rewardPenalty / rollingBacktest）。
//
// 原实现在回测循环中每期都对前缀 draws[0..j-1] 从头扫描，复杂度 O(K · T · work)；
// 实际频次与一步转移计数都是严格可加的，单次前向扫描即可完成全部 K 期评估（O(T · work)），
// 数值结果与逐期调用 BayesProvider / MarkovProvider 完全一致。

import type { GameCode } from '../../../app/lib/games';
import { GAME_META } from './game-meta';
import { jamesSteinProbabilities } from './james-stein';
import { BAG_PRIOR_STRENGTH } from './providers/MarkovProvider';

const MARKOV_ALPHA = 0.01;

/** 增量式贝叶斯计数（支持滑动窗口淘汰，用于 historyLimit）。 */
export class IncrementalBayes {
  readonly counts: Float64Array;
  readonly totals: Float64Array;
  readonly positions: number;
  readonly poolSize: number;
  readonly pick: number;

  constructor(maxNum: number, positions: number = 1, pickCount: number = 1) {
    this.poolSize = maxNum;
    this.positions = positions > 1 ? positions : 1;
    this.pick = Math.max(1, pickCount);
    this.counts = new Float64Array(this.positions * this.poolSize);
    this.totals = new Float64Array(this.positions);
  }

  /** 将一期开奖（1..N 索引空间）计入（delta = +1）或移出（delta = -1）。 */
  update(draw: readonly number[], delta: 1 | -1 = 1): void {
    const N = this.poolSize;
    if (this.positions > 1) {
      for (let pos = 0; pos < this.positions; pos++) {
        const value = draw[pos];
        if (value === undefined || value < 1 || value > N) continue;
        const idx = pos * N + (value - 1);
        this.counts[idx] = Math.max(0, this.counts[idx]! + delta);
        this.totals[pos] = Math.max(0, this.totals[pos]! + delta);
      }
      return;
    }

    for (const num of draw) {
      if (num >= 1 && num <= N) {
        this.counts[num - 1] = Math.max(0, this.counts[num - 1]! + delta);
        this.totals[0] = Math.max(0, this.totals[0]! + delta);
      }
    }
  }

  /** 按当前累计频次输出 James-Stein 收缩概率向量（与 BayesProvider.score 口径一致）。 */
  score(out?: number[]): number[] {
    const N = this.poolSize;
    const flatSize = this.positions * N;
    const result = out ?? new Array<number>(flatSize);
    if (this.positions > 1) {
      for (let pos = 0; pos < this.positions; pos++) {
        const base = pos * N;
        jamesSteinProbabilities(this.counts, this.totals[pos]!, N, 1, result, base, base);
      }
      return result;
    }

    return jamesSteinProbabilities(this.counts, this.totals[0]!, N, this.pick, result);
  }
}

/** 增量式马尔可夫转移计数（与 MarkovProvider.score 口径一致）。 */
export class IncrementalMarkov {
  readonly gameCode: GameCode;
  readonly poolSize: number;
  readonly positions: number;
  readonly pickCount: number;
  readonly isKl8: boolean;

  private readonly trans: Float64Array;
  private readonly rowCounts: Float64Array;
  private readonly condCounts: Float64Array;
  private readonly condDenom: Float64Array;
  private readonly prevStamp: Int32Array;
  private readonly currStamp: Int32Array;
  private stepId = 0;
  private lastDraw: readonly number[] | null = null;
  private readonly scratchA: number[] = [];
  private readonly scratchB: number[] = [];

  constructor(
    gameCode: GameCode,
    maxNum: number,
    positions: number = 1,
    pickCount?: number,
  ) {
    this.gameCode = gameCode;
    this.poolSize = maxNum;
    this.positions = positions > 1 ? positions : 1;
    const meta = GAME_META[gameCode];
    this.pickCount = this.positions > 1 ? this.positions : (pickCount ?? meta.mainPick);
    // 袋模型（positions = 1）统一用号码级条件共现，与 MarkovProvider 保持一致。
    this.isKl8 = this.positions === 1;

    if (this.isKl8) {
      this.condCounts = new Float64Array(maxNum * maxNum);
      this.condDenom = new Float64Array(maxNum);
      this.trans = new Float64Array(0);
      this.rowCounts = new Float64Array(0);
    } else {
      this.trans = new Float64Array(this.pickCount * maxNum * maxNum);
      this.rowCounts = new Float64Array(this.pickCount * maxNum);
      this.condCounts = new Float64Array(0);
      this.condDenom = new Float64Array(0);
    }
    this.prevStamp = new Int32Array(maxNum);
    this.currStamp = new Int32Array(maxNum);
  }

  /** 推进一期开奖：内部维护 prevDraw -> currDraw 一步转移。 */
  pushDraw(draw: readonly number[]): void {
    const N = this.poolSize;
    if (this.lastDraw !== null) {
      const prev = this.lastDraw;
      if (this.isKl8) {
        this.stepId += 1;
        const sid = this.stepId;
        const prevNums = this.scratchA;
        const currNums = this.scratchB;
        prevNums.length = 0;
        currNums.length = 0;
        for (const s of prev) {
          if (s >= 1 && s <= N && this.prevStamp[s - 1] !== sid) {
            this.prevStamp[s - 1] = sid;
            prevNums.push(s - 1);
          }
        }
        for (const t of draw) {
          if (t >= 1 && t <= N && this.currStamp[t - 1] !== sid) {
            this.currStamp[t - 1] = sid;
            currNums.push(t - 1);
          }
        }
        for (const sIdx of prevNums) {
          this.condDenom[sIdx]! += 1;
          const rowOffset = sIdx * N;
          for (const tIdx of currNums) {
            this.condCounts[rowOffset + tIdx]! += 1;
          }
        }
      } else {
        for (let k = 0; k < this.pickCount; k++) {
          const p = prev[k];
          const c = draw[k];
          if (p !== undefined && c !== undefined && p >= 1 && p <= N && c >= 1 && c <= N) {
            this.trans[(k * N + (p - 1)) * N + (c - 1)]! += 1;
            this.rowCounts[k * N + (p - 1)]! += 1;
          }
        }
      }
    }
    this.lastDraw = draw;
  }

  /** 基于当前最新一期状态输出概率向量。 */
  score(out?: number[]): number[] {
    const N = this.poolSize;
    const flatSize = this.positions > 1 ? this.positions * N : N;
    const result = out ?? new Array<number>(flatSize);

    if (this.lastDraw === null) {
      result.fill(this.isKl8 ? Math.max(1, this.pickCount) / N : 1 / N, 0, flatSize);
      return result;
    }

    if (this.isKl8) {
      const pick = Math.max(1, this.pickCount);
      this.stepId += 1;
      const sid = this.stepId;
      const latestNums = this.scratchA;
      latestNums.length = 0;
      for (const num of this.lastDraw) {
        if (num >= 1 && num <= N && this.currStamp[num - 1] !== sid) {
          this.currStamp[num - 1] = sid;
          latestNums.push(num - 1);
        }
      }
      result.fill(0, 0, N);
      const smoothingTotal = BAG_PRIOR_STRENGTH;
      const smoothingPrior = (BAG_PRIOR_STRENGTH * pick) / N;
      for (const sIdx of latestNums) {
        const denom = this.condDenom[sIdx]! + smoothingTotal;
        const rowOffset = sIdx * N;
        for (let target = 0; target < N; target++) {
          result[target]! += (this.condCounts[rowOffset + target]! + smoothingPrior) / denom;
        }
      }
      const divisor = latestNums.length || 1;
      let total = 0;
      for (let target = 0; target < N; target++) {
        const val = result[target]! / divisor;
        result[target] = val;
        total += val;
      }
      if (total === 0) {
        result.fill(pick / N, 0, N);
      } else {
        const scale = pick / total;
        for (let target = 0; target < N; target++) result[target]! *= scale;
      }
      return result;
    }

    if (this.positions > 1) {
      for (let k = 0; k < this.positions; k++) {
        const last = this.lastDraw[k];
        const outBase = k * N;
        if (last === undefined || last < 1 || last > N) {
          for (let j = 0; j < N; j++) result[outBase + j] = 1 / N;
          continue;
        }
        const rowOffset = (k * N + (last - 1)) * N;
        const denom = this.rowCounts[k * N + (last - 1)]! + MARKOV_ALPHA * N;
        for (let j = 0; j < N; j++) {
          result[outBase + j] = (this.trans[rowOffset + j]! + MARKOV_ALPHA) / denom;
        }
      }
      return result;
    }

    result.fill(0, 0, N);
    for (let k = 0; k < this.pickCount; k++) {
      const last = this.lastDraw[k];
      if (last === undefined || last < 1 || last > N) {
        const u = 1 / N;
        for (let j = 0; j < N; j++) result[j]! += u;
        continue;
      }
      const rowOffset = (k * N + (last - 1)) * N;
      const denom = this.rowCounts[k * N + (last - 1)]! + MARKOV_ALPHA * N;
      for (let j = 0; j < N; j++) {
        result[j]! += (this.trans[rowOffset + j]! + MARKOV_ALPHA) / denom;
      }
    }
    let total = 0;
    for (let j = 0; j < N; j++) {
      const val = result[j]! / this.pickCount;
      result[j] = val;
      total += val;
    }
    if (total === 0) {
      result.fill(1 / N, 0, N);
      return result;
    }
    const scale = Math.max(1, this.pickCount) / total;
    for (let j = 0; j < N; j++) result[j]! *= scale;
    return result;
  }
}
