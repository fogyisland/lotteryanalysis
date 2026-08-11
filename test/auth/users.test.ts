import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from '../../src/lib/db/client';
import {
  countUsers, registerUser, signInUser, MIN_PASSWORD_LENGTH,
} from '../../src/lib/auth/users';
import {
  BadCredentialsError, RegistrationClosedError, PasswordTooShortError, InvalidEmailError,
} from '../../src/lib/auth/errors';

describe('users (in-memory SQLite)', () => {
  let db: ReturnType<typeof openDb>;

  beforeEach(() => { db = openDb(':memory:'); });

  it('countUsers starts at 0 on fresh DB', () => {
    expect(countUsers(db)).toBe(0);
  });

  it('registerUser creates first user', async () => {
    const u = await registerUser(db, 'admin@example.com', 'hunter2-correct');
    expect(u.id).toBeGreaterThan(0);
    expect(u.email).toBe('admin@example.com');
    expect(countUsers(db)).toBe(1);
  });

  it('registerUser rejects second registration', async () => {
    await registerUser(db, 'admin@example.com', 'hunter2-correct');
    await expect(
      registerUser(db, 'other@example.com', 'another-pass')
    ).rejects.toThrow(RegistrationClosedError);
  });

  it('registerUser rejects password shorter than 8 chars', async () => {
    await expect(
      registerUser(db, 'admin@example.com', 'short')
    ).rejects.toThrow(PasswordTooShortError);
  });

  it('registerUser rejects invalid email', async () => {
    await expect(
      registerUser(db, 'not-an-email', 'hunter2-correct')
    ).rejects.toThrow(InvalidEmailError);
  });

  it('signInUser returns user on correct credentials and updates last_login_at', async () => {
    await registerUser(db, 'admin@example.com', 'hunter2-correct');
    const u = await signInUser(db, 'admin@example.com', 'hunter2-correct');
    expect(u.email).toBe('admin@example.com');
    expect(u.last_login_at).not.toBeNull();
  });

  it('signInUser throws BadCredentialsError on wrong password', async () => {
    await registerUser(db, 'admin@example.com', 'hunter2-correct');
    await expect(
      signInUser(db, 'admin@example.com', 'hunter2-WRONG')
    ).rejects.toThrow(BadCredentialsError);
  });

  it('signInUser throws BadCredentialsError on unknown email', async () => {
    await expect(
      signInUser(db, 'nobody@example.com', 'hunter2-correct')
    ).rejects.toThrow(BadCredentialsError);
  });
});
