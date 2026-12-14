// 进程内限速桶。
//
// 两个独立的配额，互不干扰：
//   · 登录失败：5 次 / 5 分钟 / IP（沿用原有行为）。
//   · 注册：5 个 / 1 小时 / IP —— **成功的注册也计数**。
//
// 为什么注册要单独一个桶还要把成功也算上：注册是「凭空造出可用账号」，
// 成功的次数就是攻击面本身（每个账号都带个人空间、查询型 MCP token，
// 也都能直接调用推理接口）。早先成功之后还会 resetRate(ip)，等于
// 「每注册一个就把计数清零」，配额形同虚设。
//
// ⚠ 局限（与审计结论一致）：这是**单进程内存**的实现 —— 重启即清零，
// 多 worker 各算各的，IPv6 轮换 / 代理池也绕得过去。它挡的是脚本化的
// 低水平爆破，不是分布式攻击；真要扛住那类攻击，得把计数落库
// （login_attempts 表已经存在）并由代理层限速。

const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_FAILS = 5;
const REGISTER_WINDOW_MS = 60 * 60 * 1000;
const REGISTER_MAX = 5;
const MAX_BUCKETS = 2000;

interface Bucket {
  hits: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

function key(kind: 'login' | 'register', ip: string): string {
  return `${kind}:${ip}`;
}

function pruneExpired(now: number): void {
  for (const [k, bucket] of buckets) {
    if (now > bucket.resetAt) buckets.delete(k);
  }
  // 极端情况下（伪造海量 IP 洪水）淘汰最早写入的桶，防止内存无限增长
  while (buckets.size >= MAX_BUCKETS) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined) break;
    buckets.delete(oldest);
  }
}

function allowed(kind: 'login' | 'register', ip: string, max: number): boolean {
  const b = buckets.get(key(kind, ip));
  if (!b) return true;
  if (Date.now() > b.resetAt) {
    buckets.delete(key(kind, ip));
    return true;
  }
  return b.hits < max;
}

function hit(kind: 'login' | 'register', ip: string, windowMs: number): void {
  const now = Date.now();
  const k = key(kind, ip);
  const b = buckets.get(k);
  if (!b || now > b.resetAt) {
    if (buckets.size >= MAX_BUCKETS) pruneExpired(now);
    buckets.set(k, { hits: 1, resetAt: now + windowMs });
  } else {
    b.hits += 1;
  }
}

/** 这个 IP 还能不能再试登录。 */
export function checkRate(ip: string): boolean {
  return allowed('login', ip, LOGIN_MAX_FAILS);
}

/** 记一次登录失败。 */
export function recordFailure(ip: string): void {
  hit('login', ip, LOGIN_WINDOW_MS);
}

/** 登录成功后清掉失败计数（注册不调用它，见文件头的说明）。 */
export function resetRate(ip: string): void {
  buckets.delete(key('login', ip));
}

/** 这个 IP 还能不能再注册账号。 */
export function checkRegisterRate(ip: string): boolean {
  return allowed('register', ip, REGISTER_MAX);
}

/** 记一次注册尝试（成功也算）。 */
export function recordRegister(ip: string): void {
  hit('register', ip, REGISTER_WINDOW_MS);
}
