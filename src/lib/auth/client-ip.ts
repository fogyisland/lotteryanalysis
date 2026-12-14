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
 * 前提：应用前面有反向代理（见 deploy/nginx.conf，这是本项目唯一的生产形态）。
 * 如果哪天把 6660 直接暴露到公网，这两个头都变成客户端可控，需要另加信任源判断。
 */
export function pickClientIp(getHeader: (name: string) => string | null): string {
  const realIp = getHeader('x-real-ip')?.split(',')[0]?.trim();
  if (realIp) return realIp.slice(0, 64);

  const forwarded = getHeader('x-forwarded-for');
  if (forwarded) {
    const hops = forwarded.split(',');
    const last = hops[hops.length - 1]?.trim();
    if (last) return last.slice(0, 64);
  }
  return 'unknown';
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
