// test/auth/client-ip.test.ts
//
// 客户端 IP 取值：登录限流与审计日志都靠它，取错了等于把限流白送。
import { describe, expect, it } from 'vitest';
import { pickClientIp } from '../../src/lib/auth/client-ip';

function fromHeaders(map: Record<string, string>): string {
  return pickClientIp((name) => map[name.toLowerCase()] ?? null);
}

describe('客户端 IP', () => {
  it('优先 X-Real-IP（nginx 用 $remote_addr 覆盖写入，客户端改不了）', () => {
    expect(fromHeaders({
      'x-real-ip': '203.0.113.7',
      // 攻击者自带的假地址会被 nginx 追加到 XFF 前面；不能信它。
      'x-forwarded-for': '1.2.3.4, 203.0.113.7',
    })).toBe('203.0.113.7');
  });

  it('没有 X-Real-IP 时取 XFF 的最后一跳（可信代理追加的那个）', () => {
    expect(fromHeaders({ 'x-forwarded-for': '1.2.3.4, 10.0.0.1, 203.0.113.7' }))
      .toBe('203.0.113.7');
  });

  it('两个头都没有 → unknown', () => {
    expect(fromHeaders({})).toBe('unknown');
  });

  it('空串当作没有（继续回落，不要返回空 IP）', () => {
    expect(fromHeaders({ 'x-real-ip': '   ', 'x-forwarded-for': ' , 203.0.113.7 ' }))
      .toBe('203.0.113.7');
    expect(fromHeaders({ 'x-real-ip': '', 'x-forwarded-for': '' })).toBe('unknown');
  });

  it('超长值截断到 64 字符（写库列限长）', () => {
    const long = '9'.repeat(200);
    expect(fromHeaders({ 'x-real-ip': long })).toHaveLength(64);
  });
});
