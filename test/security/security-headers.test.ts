// test/security/security-headers.test.ts
//
// 安全响应头回归测试。
//
// 为什么要有：这些头是「站点看起来能用、但其实被 iframe 嵌套 / MIME 嗅探 XSS」
// 的唯一防线，而且它们只写在 next.config.ts 里 —— 改配置时最容易顺手删掉，
// 本地又看不出任何异常（浏览器不会因为缺 nosniff 而报错）。
import { describe, expect, it } from 'vitest';
import nextConfig from '../../next.config';

interface HeaderRule {
  source: string;
  headers: Array<{ key: string; value: string }>;
}

async function allRules(): Promise<HeaderRule[]> {
  const rules = await nextConfig.headers?.();
  return (rules ?? []) as HeaderRule[];
}

/** 某条规则的头，键统一小写，方便断言。 */
function headerMap(rule: HeaderRule): Map<string, string> {
  return new Map(rule.headers.map((header) => [header.key.toLowerCase(), header.value]));
}

describe('安全响应头', () => {
  it('覆盖所有路径（含 /api 与静态资源）', async () => {
    const rules = await allRules();
    const catchAll = rules.find((rule) => rule.source === '/:path*');
    expect(catchAll, '必须有一条 /:path* 规则，否则很多路径拿不到这些头').toBeTruthy();
  });

  it('带 nosniff / 禁 iframe / 收紧 Referrer / 关掉浏览器能力', async () => {
    const map = headerMap((await allRules()).find((rule) => rule.source === '/:path*')!);
    expect(map.get('x-content-type-options')).toBe('nosniff');
    expect(map.get('x-frame-options')).toBe('DENY');
    expect(map.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(map.get('permissions-policy')).toContain('camera=()');
  });

  it('CSP 明确禁用 object/embed 与被嵌套，且默认只允许本站', async () => {
    const map = headerMap((await allRules()).find((rule) => rule.source === '/:path*')!);
    const csp = map.get('content-security-policy');
    expect(csp, '缺 CSP 等于放弃对注入脚本的第一道限制').toBeTruthy();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("connect-src 'self'");
  });

  it('不再暴露 X-Powered-By', () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
