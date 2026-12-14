// src/lib/predict/throttle.ts
//
// 预测入口的**按 IP 配额**。
//
// 为什么需要：`predictAction` 是公开的（匿名用户也能点「生成号码分析」），
// 而一次预测要读上千期开奖、跑贝叶斯 / 马尔可夫 / tfjs 推理。也就是说，
// 任何人写个循环就能把服务器 CPU 打满，而且是「合法请求」，从代理层看不出来。
//
// 配额取值：60 秒内 30 次。真人不会一分钟点 30 次（每次几秒），但如果用户
// 连点 / 开了多个标签页，30 次仍然够用；脚本化调用会立刻撞上。
//
// ⚠ 与登录限速同样的局限：单进程内存计数 —— 重启清零、多 worker 各算各的。
// 它挡的是「一个脚本循环打满 CPU」，不是分布式压力。真要扛住后者，得在
// 反向代理层限速（nginx limit_req），或把计数落库。

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 30;
const MAX_BUCKETS = 5000;

interface Bucket {
  hits: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

/** 记一次调用；返回 false 表示超出配额（本次应当拒绝）。 */
export function consumePredictQuota(key: string): boolean {
  const now = Date.now();
  const existing = buckets.get(key);

  if (!existing || now > existing.resetAt) {
    if (buckets.size >= MAX_BUCKETS) prune(now);
    buckets.set(key, { hits: 1, resetAt: now + WINDOW_MS });
    return true;
  }

  if (existing.hits >= MAX_PER_WINDOW) return false;
  existing.hits += 1;
  return true;
}

/** 清空过期桶；仍超上限时淘汰最早写入的，防止内存无限增长。 */
function prune(now: number): void {
  for (const [key, bucket] of buckets) {
    if (now > bucket.resetAt) buckets.delete(key);
  }
  while (buckets.size >= MAX_BUCKETS) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined) break;
    buckets.delete(oldest);
  }
}

/** 测试用：清掉所有计数。 */
export function resetPredictQuota(): void {
  buckets.clear();
}
