export type SetupResult =
  | { ok: true }
  | { ok: false; error: 'password_mismatch' | 'password_too_short' | 'invalid_email' | 'email_taken' | 'already_initialized' | 'too_many_attempts' | 'unknown' };

export type NotifySetupResult =
  | { ok: true }
  | { ok: false; error: 'invalid_wecom' | 'invalid_smtp' | 'unknown' };
