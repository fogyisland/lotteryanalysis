const WINDOW_MS = 5 * 60 * 1000;   // 5 分钟
const MAX_FAILS = 5;

interface Bucket { fails: number; resetAt: number; }
const buckets = new Map<string, Bucket>();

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
  const b = buckets.get(ip);
  if (!b || Date.now() > b.resetAt) {
    buckets.set(ip, { fails: 1, resetAt: Date.now() + WINDOW_MS });
  } else {
    b.fails++;
  }
}

export function resetRate(ip: string): void {
  buckets.delete(ip);
}