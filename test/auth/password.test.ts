import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword } from '../../src/lib/auth/password';

describe('hashPassword + verifyPassword', () => {
  it('hashes then verifies the same password', async () => {
    const hash = await hashPassword('hunter2-correct');
    expect(hash).toMatch(/^\$2[aby]\$/);  // bcrypt 2a/2b/2y prefix
    expect(await verifyPassword('hunter2-correct', hash)).toBe(true);
  });

  it('rejects wrong password', async () => {
    const hash = await hashPassword('hunter2-correct');
    expect(await verifyPassword('hunter2-WRONG', hash)).toBe(false);
  });
});
