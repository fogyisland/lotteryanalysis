import { headers } from 'next/headers';

/**
 * 取客户端 IP：优先 x-forwarded-for 的第一个地址，缺失时回落 'unknown'。
 *
 * 只用于审计与登录记录展示，不做安全判定（反向代理必须自己保证该头的可信度）。
 */
export async function clientIp(): Promise<string> {
  try {
    const h = await headers();
    const xff = h.get('x-forwarded-for');
    if (xff) {
      const first = xff.split(',')[0]?.trim();
      if (first) return first.slice(0, 64);
    }
    return h.get('x-real-ip')?.slice(0, 64) ?? 'unknown';
  } catch {
    // 非请求上下文（脚本、测试）时 headers() 会抛错
    return 'unknown';
  }
}
