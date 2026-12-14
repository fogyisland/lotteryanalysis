import { headers } from 'next/headers';

/**
 * 从请求头里取客户端 IP。
 *
 * 只用于审计与**登录限流**，不做其它安全判定。
 *
 * ⚠ 为什么不能直接取 `x-forwarded-for` 的**第一项**（早先的写法）：
 * nginx 的 `$proxy_add_x_forwarded_for` 会把客户端自带的值**追加**到 XFF，
 * 而不是替换。于是攻击者只要发 `X-Forwarded-For: 1.2.3.4`，应用读到的
 * 「第一个地址」就是他随便填的 —— 换个假 IP 就绕开了「同一 IP 5 次失败后
 * 限流 5 分钟」，登录爆破与审计日志（`login_attempts.ip`）同时被污染。
 *
 * 取值顺序：
 *   1. `X-Real-IP` —— nginx 用 `$remote_addr` 覆盖写入，客户端改不了；
 *   2. `X-Forwarded-For` 的**最后一跳** —— 由最近的可信代理追加，同样与客户端无关；
 *   3. 都没有（直连 / 非 HTTP 上下文）→ 'unknown'。
 *
 * 前提：应用前面有反向代理（见 docs/DEPLOY.md，这是本项目唯一的生产形态）。
 *
 * ⚠ 这条前提是**可关闭**的：`LOTTERY_TRUST_PROXY=0/off` 时不再读这两个头，
 * 一律返回 'unknown'。为什么默认信任：本项目的部署形态就是 nginx → 6660，
 * 不信任会让所有请求共用同一个限流桶（一个 IP 打爆 = 全站登录被锁 5 分钟），
 * 而且审计日志里的 IP 全是 'unknown'。但如果哪天把 6660 直接暴露到公网，
 * 必须立刻关掉 —— 那时这两个头谁都能填，限流与审计就都失去意义。
 */
export function pickClientIp(getHeader: (name: string) => string | null): string {
  if (!isProxyTrusted()) return 'unknown';

  const realIp = getHeader('x-real-ip')?.split(',')[0]?.trim();
  if (realIp) return sanitizeIp(realIp);

  const forwarded = getHeader('x-forwarded-for');
  if (forwarded) {
    const hops = forwarded.split(',');
    const last = hops[hops.length - 1]?.trim();
    if (last) return sanitizeIp(last);
  }
  return 'unknown';
}

/**
 * 是否信任代理写入的 IP 头。默认信任（部署形态所致，见上面的说明）。
 *
 * 只认「显式关闭」的写法：设成别的值（含拼错）一律按默认信任处理，
 * 避免因为一个笔误把 IP 全部变成 'unknown'。
 */
function isProxyTrusted(): boolean {
  const raw = (process.env.LOTTERY_TRUST_PROXY ?? '').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(raw);
}

/** 头里可能有任意字节：截断 + 去掉控制字符 / 引号，别让日志与 SQL 里出现脏东西。 */
function sanitizeIp(value: string): string {
  const cleaned = value.replace(/[^\x21-\x7e]/g, '').replace(/["'`\\]/g, '').slice(0, 64);
  return cleaned || 'unknown';
}

export async function clientIp(): Promise<string> {
  try {
    const h = await headers();
    return pickClientIp((name) => h.get(name));
  } catch {
    // 非请求上下文（脚本、测试）时 headers() 会抛错
    return 'unknown';
  }
}
