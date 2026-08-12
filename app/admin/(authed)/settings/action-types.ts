export type SaveError = 'no_session' | 'invalid_fire_at' | 'invalid_webhook_url'
                      | 'invalid_interval' | 'unknown';
export type SaveResult = { ok: true } | { ok: false; error: SaveError };

export type RunNowError = 'no_session' | 'job_running' | 'unknown';
export type RunNowResult =
  | { ok: true; jobUuids: string[] }
  | { ok: false; error: RunNowError; existingJobUuid?: string };

export type TestAlertResult =
  | { ok: true }
  | { ok: false; error: 'no_session' | 'no_webhook_url' | 'unknown' };