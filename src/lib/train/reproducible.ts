// src/lib/train/reproducible.ts
//
// 可复现训练：固定随机源。
//
// 背景：tfjs 的权重初始化（glorotNormal 等）最终走 Math.random，fit 的数据
// 打散也用 Math.random。不固定的话，同一份数据、同样参数重训两次，权重不同、
// 预测自然不同——「历史模型的差异到底是数据变了还是随机性」就永远分不清。
//
// 做法：在建模与 fit 期间把 Math.random 换成确定性 PRNG（mulberry32），
// 结束后还原。种子由彩种 + 训练参数 + 数据快照派生：
// 数据或参数变了 → 种子变了 → 结果本来就该不同。

/** FNV-1a 32 位散列，把字符串种子折成整数。 */
export function deriveSeed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 在 fn 执行期间把 Math.random 换成确定性 PRNG。
 *
 * fn 返回 Promise 时同样有效：PRNG 会一直保持到 Promise settle 才还原
 * （fit 是异步的，提前还原就等于没固定）。
 */
export function withSeededRandom<T>(seed: number, fn: () => T): T {
  const original = Math.random;
  let state = seed >>> 0;
  Math.random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  let result: T;
  try {
    result = fn();
  } catch (error) {
    Math.random = original;
    throw error;
  }

  if (isPromiseLike(result)) {
    return result.then(
      (value) => {
        Math.random = original;
        return value;
      },
      (error: unknown) => {
        Math.random = original;
        throw error;
      },
    ) as T;
  }

  Math.random = original;
  return result;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}
