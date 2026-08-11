import { describe, it, expect, beforeEach } from 'vitest';
import { checkRate, recordFailure, resetRate } from '../../src/lib/auth/rate-limit';

describe('rate limit', () => {
  beforeEach(() => resetRate('1.2.3.4'));

  it('allows up to 5 failures within window', () => {
    expect(checkRate('1.2.3.4')).toBe(true);
    recordFailure('1.2.3.4');
    recordFailure('1.2.3.4');
    recordFailure('1.2.3.4');
    recordFailure('1.2.3.4');
    expect(checkRate('1.2.3.4')).toBe(true);  // 4 次，仍允许
    recordFailure('1.2.3.4');                 // 第 5 次
    expect(checkRate('1.2.3.4')).toBe(false); // 5 次后限流
  });

  it('isolates per IP', () => {
    recordFailure('1.2.3.4');
    recordFailure('1.2.3.4');
    recordFailure('1.2.3.4');
    recordFailure('1.2.3.4');
    recordFailure('1.2.3.4');
    expect(checkRate('1.2.3.4')).toBe(false);
    expect(checkRate('5.6.7.8')).toBe(true);
  });
});