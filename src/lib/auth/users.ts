import type { Db } from '../db/client.js';
import { hashPassword, verifyPassword } from './password.js';
import {
  BadCredentialsError, RegistrationClosedError, PasswordTooShortError, InvalidEmailError,
} from './errors.js';

export interface UserRow {
  id: number;
  email: string;
  password_hash: string;
  created_at: string;
  last_login_at: string | null;
}

export const MIN_PASSWORD_LENGTH = 8;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function countUsers(db: Db): number {
  const row = db.prepare('SELECT count(*) AS n FROM users').get() as { n: number };
  return row.n;
}

export async function registerUser(db: Db, email: string, password: string): Promise<UserRow> {
  if (countUsers(db) > 0) throw new RegistrationClosedError();
  if (password.length < MIN_PASSWORD_LENGTH) throw new PasswordTooShortError(MIN_PASSWORD_LENGTH);
  if (!EMAIL_RE.test(email)) throw new InvalidEmailError();

  const hash = await hashPassword(password);
  try {
    const info = db.prepare(
      'INSERT INTO users (email, password_hash) VALUES (?, ?)'
    ).run(email, hash);
    return db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid) as UserRow;
  } catch (e) {
    if ((e as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') {
      throw new Error('email_taken');
    }
    throw e;
  }
}

export async function signInUser(db: Db, email: string, password: string): Promise<UserRow> {
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined;
  if (!row) throw new BadCredentialsError();
  const ok = await verifyPassword(password, row.password_hash);
  if (!ok) throw new BadCredentialsError();
  db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(row.id);
  const updated = db.prepare('SELECT last_login_at FROM users WHERE id = ?').get(row.id) as { last_login_at: string };
  return { ...row, last_login_at: updated.last_login_at };
}
