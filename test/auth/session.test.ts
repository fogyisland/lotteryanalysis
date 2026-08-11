import { describe, it, expect } from 'vitest';
import { sessionOptions, SESSION_COOKIE_NAME, SESSION_MAX_AGE_SECONDS } from '../../src/lib/auth/session';

// 测试用 64 字节 secret（满足 ≥32 字节）
process.env.SESSION_SECRET = 'a'.repeat(64);

describe('sessionOptions', () => {
  it('uses cookie name "lottery_session" with 7-day maxAge', () => {
    const opts = sessionOptions();
    expect(opts.cookieName).toBe(SESSION_COOKIE_NAME);
    expect(opts.cookieOptions?.maxAge).toBe(SESSION_MAX_AGE_SECONDS);
  });

  it('enables httpOnly and sameSite=lax always', () => {
    const opts = sessionOptions();
    expect(opts.cookieOptions?.httpOnly).toBe(true);
    expect(opts.cookieOptions?.sameSite).toBe('lax');
  });

  it('enables secure only in production', () => {
    const orig = process.env.NODE_ENV;
    (process.env as Record<string, string>).NODE_ENV = 'production';
    expect(sessionOptions().cookieOptions?.secure).toBe(true);
    (process.env as Record<string, string>).NODE_ENV = 'development';
    expect(sessionOptions().cookieOptions?.secure).toBe(false);
    (process.env as Record<string, string>).NODE_ENV = orig;
  });
});