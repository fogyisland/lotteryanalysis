import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { sessionOptions, validateSessionSecret } from '../../src/lib/auth/session';

describe('SESSION_SECRET validation', () => {
  const origSecret = process.env.SESSION_SECRET;
  const origEnv = process.env.NODE_ENV;
  // NODE_ENV 是只读属性（@types/node 定义），用类型断言绕过
  const env = process.env as Record<string, string | undefined>;

  beforeEach(() => {
    process.env.SESSION_SECRET = origSecret;
  });
  afterEach(() => {
    process.env.SESSION_SECRET = origSecret;
    env.NODE_ENV = origEnv;
  });

  it('throws when SESSION_SECRET is missing', () => {
    delete process.env.SESSION_SECRET;
    expect(() => sessionOptions()).toThrow(/SESSION_SECRET/);
  });

  it('throws when SESSION_SECRET is shorter than 32 bytes', () => {
    process.env.SESSION_SECRET = 'short';
    expect(() => sessionOptions()).toThrow(/≥ 32 bytes/);
  });

  it('validateSessionSecret throws in production when secret missing', () => {
    env.NODE_ENV = 'production';
    delete process.env.SESSION_SECRET;
    expect(() => validateSessionSecret()).toThrow(/SESSION_SECRET/);
  });

  it('validateSessionSecret is a no-op in development', () => {
    env.NODE_ENV = 'development';
    delete process.env.SESSION_SECRET;
    expect(() => validateSessionSecret()).not.toThrow();
  });
});
