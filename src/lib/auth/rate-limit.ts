const WINDOW_MS = 5 * 60 * 1000;   // 5 分钟
const MAX_FAILS = 5;
const MAX_BUCKETS = 2000;

interface Bucket { fails: number; resetAt: number; }
const buckets = new Map<string, Bucket>();

function pruneExpired(now: number): void {
  for (const [key, bucket] of buckets) {
    if (now > bucket.resetAt) buckets.delete(key);
  }
  // 极端情况下（伪造海量 IP 洪水）淘汰最早写入的桶，防止内存无限增长
  while (buckets.size >= MAX_BUCKETS) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined) break;
    buckets.delete(oldest);
  }
}

export function checkRate(ip: string): boolean {
  const b = buckets.get(ip);
  if (!b) return true;
  if (Date.now() > b.resetAt) {
    buckets.delete(ip);
    return true;
  }
  return b.fails < MAX_FAILS;
}

export function recordFailure(ip: string): void {
  const now = Date.now();
  const b = buckets.get(ip);
  if (!b || now > b.resetAt) {
    if (buckets.size >= MAX_BUCKETS) pruneExpired(now);
    buckets.set(ip, { fails: 1, resetAt: now + WINDOW_MS });
  } else {
    b.fails++;
  }
}

export function resetRate(ip: string): void {
  buckets.delete(ip);
}