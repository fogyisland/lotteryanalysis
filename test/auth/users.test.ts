import '../_lib/mock-client.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTestPool } from '../setup.js';
import { truncateAllTables } from '../_lib/truncate.js';
import {
  countUsers, registerUser, signInUser, MIN_PASSWORD_LENGTH,
} from '../../src/lib/auth/users';
import {
  BadCredentialsError, PasswordTooShortError, InvalidEmailError, EmailTakenError,
} from '../../src/lib/auth/errors';

describe('users (in-memory MySQL)', () => {
  beforeEach(async () => {
    await truncateAllTables(getTestPool());
  });

  it('countUsers starts at 0 on fresh DB', async () => {
    const pool = getTestPool();
    expect(await countUsers(pool)).toBe(0);
  });

  it('registerUser creates first user as admin', async () => {
    const pool = getTestPool();
    const u = await registerUser(pool, 'admin@example.com', 'hunter2-correct');
    expect(u.id).toBeGreaterThan(0);
    expect(u.email).toBe('admin@example.com');
    expect(u.role).toBe('admin');
    expect(await countUsers(pool)).toBe(1);
  });

  it('registerUser allows second user as member', async () => {
    const pool = getTestPool();
    await registerUser(pool, 'admin@example.com', 'hunter2-correct');
    const member = await registerUser(pool, 'other@example.com', 'another-pass');
    expect(member.email).toBe('other@example.com');
    expect(member.role).toBe('member');
    expect(await countUsers(pool)).toBe(2);
  });

  it('registerUser rejects duplicate email', async () => {
    const pool = getTestPool();
    await registerUser(pool, 'admin@example.com', 'hunter2-correct');
    await expect(
      registerUser(pool, 'admin@example.com', 'another-pass'),
    ).rejects.toThrow(EmailTakenError);
  });

  it('registerUser rejects password shorter than 8 chars', async () => {
    const pool = getTestPool();
    await expect(
      registerUser(pool, 'admin@example.com', 'short'),
    ).rejects.toThrow(PasswordTooShortError);
  });

  it('registerUser rejects invalid email', async () => {
    const pool = getTestPool();
    await expect(
      registerUser(pool, 'not-an-email', 'hunter2-correct'),
    ).rejects.toThrow(InvalidEmailError);
  });

  it('signInUser returns user on correct credentials and updates last_login_at', async () => {
    const pool = getTestPool();
    await registerUser(pool, 'admin@example.com', 'hunter2-correct');
    const u = await signInUser(pool, 'admin@example.com', 'hunter2-correct');
    expect(u.email).toBe('admin@example.com');
    expect(u.last_login_at).not.toBeNull();
  });

  it('signInUser returns user with correct role', async () => {
    const pool = getTestPool();
    await registerUser(pool, 'admin@example.com', 'hunter2-correct');
    await registerUser(pool, 'member@example.com', 'hunter2-correct');
    expect((await signInUser(pool, 'admin@example.com', 'hunter2-correct')).role).toBe('admin');
    expect((await signInUser(pool, 'member@example.com', 'hunter2-correct')).role).toBe('member');
  });

  it('signInUser throws BadCredentialsError on wrong password', async () => {
    const pool = getTestPool();
    await registerUser(pool, 'admin@example.com', 'hunter2-correct');
    await expect(
      signInUser(pool, 'admin@example.com', 'hunter2-WRONG'),
    ).rejects.toThrow(BadCredentialsError);
  });

  it('signInUser throws BadCredentialsError on unknown email', async () => {
    const pool = getTestPool();
    await expect(
      signInUser(pool, 'nobody@example.com', 'hunter2-correct'),
    ).rejects.toThrow(BadCredentialsError);
  });
});