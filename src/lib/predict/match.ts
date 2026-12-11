// src/lib/predict/match.ts
//
// 预测与开奖的号码比对：按**多重集**算，而不是集合。
//
// 为什么：数字型彩种（3D / 排列3 / 排列5 / 七星彩）走组选玩法，
// 同一注里可以出现相同号码 —— 3D 的「1 1 2」是合法的组选3 型。
// 用集合比对会算错：
//   · 预测 [1,1,2]、实际 [1,2,3]：集合比对说「命中 2 个」，
//     但组选语义下这注根本不是组选3，差一个重复位；
//   · 预测 [1,2,3]、实际 [1,1,2]：集合比对同样说「命中 2 个」。
//
// 多重集比对下，命中数 = 两个多重集的交集大小：
//   · 3 位时「命中 3 个」⟺ 多重集完全相等 ⟺ 组选命中；
//   · 5 位 / 6 位同理。
// 非数字型彩种一注内号码互异，多重集与集合等价，结果不变。
//
// 组选只认「号码对不对」，不认位置 —— 实际 [2,1,1] 与预测 [1,1,2]
// 是同一注（组选），这是本平台对数字型彩种的既定口径。

/**
 * 多重集交集大小（命中几个号）。
 *
 * @param predicted 预测的号码（可含重复）
 * @param actual    实际开奖的号码（可含重复）
 */
export function multisetHitCount(predicted: readonly number[], actual: readonly number[]): number {
  if (predicted.length === 0 || actual.length === 0) return 0;
  const counter = new Map<number, number>();
  for (const num of actual) counter.set(num, (counter.get(num) ?? 0) + 1);

  let hits = 0;
  for (const num of predicted) {
    const left = counter.get(num) ?? 0;
    if (left > 0) {
      counter.set(num, left - 1);
      hits += 1;
    }
  }
  return hits;
}

/**
 * 实际开奖里「没被预测覆盖」的号码（按多重集差集）。
 *
 * 例：预测 [1,1,2]、实际 [1,2,2] → 漏掉一个 2。
 */
export function multisetMissed(
  predicted: readonly number[],
  actual: readonly number[],
): number[] {
  const counter = new Map<number, number>();
  for (const num of predicted) counter.set(num, (counter.get(num) ?? 0) + 1);

  const missed: number[] = [];
  for (const num of actual) {
    const left = counter.get(num) ?? 0;
    if (left > 0) counter.set(num, left - 1);
    else missed.push(num);
  }
  return missed;
}
