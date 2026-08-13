import type { Db } from '../db/client';
import { tx } from '../db/client';
import { hashPassword, verifyPassword } from './password';
import {
  BadCredentialsError, RegistrationClosedError, PasswordTooShortError, InvalidEmailError,
} from './errors';

export interface UserRow {
  id: number;
  email: string;
  password_hash: string;
  created_at: string;
  last_login_at: string | null;
}

export const MIN_PASSWORD_LENGTH = 8;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function countUsers(db: Db): Promise<number> {
  const [rows] = await db.query('SELECT count(*) AS n FROM users', []);
  const row = (rows as Array<{ n: number }>)[0];
  return row?.n ?? 0;
}

export async function registerUser(db: Db, email: string, password: string): Promise<UserRow> {
  if (await countUsers(db) > 0) throw new RegistrationClosedError();
  if (password.length < MIN_PASSWORD_LENGTH) throw new PasswordTooShortError(MIN_PASSWORD_LENGTH);
  if (!EMAIL_RE.test(email)) throw new InvalidEmailError();

  const hash = await hashPassword(password);
  try {
    const [info] = await db.query(
      'INSERT INTO users (email, password_hash) VALUES (?, ?)',
      [email, hash],
    );
    const insertId = (info as { insertId: number }).insertId;
    const [rows] = await db.query('SELECT * FROM users WHERE id = ?', [insertId]);
    return (rows as UserRow[])[0] as UserRow;
  } catch (e) {
    if ((e as { code?: string }).code === 'ER_DUP_ENTRY') {
      throw new Error('email_taken');
    }
    throw e;
  }
}

export async function signInUser(db: Db, email: string, password: string): Promise<UserRow> {
  const [rows] = await db.query('SELECT * FROM users WHERE email = ?', [email]);
  const row = (rows as UserRow[])[0];
  if (!row) throw new BadCredentialsError();
  const ok = await verifyPassword(password, row.password_hash);
  if (!ok) throw new BadCredentialsError();
  // Pin UPDATE + SELECT on one connection: pool round-robin + REPEATABLE-READ
  // can otherwise let the SELECT miss the just-written last_login_at.
  const lastLoginAt = await tx<string | null>(async (conn) => {
    await conn.query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [row.id]);
    const [lastRows] = await conn.query('SELECT last_login_at FROM users WHERE id = ?', [row.id]);
    const updated = (lastRows as Array<{ last_login_at: string }>)[0];
    return updated?.last_login_at ?? row.last_login_at;
  });
  return { ...row, last_login_at: lastLoginAt };
}
