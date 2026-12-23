export type SaveError = 'no_session' | 'forbidden' | 'invalid_fire_at' | 'invalid_webhook_url'
                      | 'invalid_interval' | 'unknown';
export type SaveResult = { ok: true } | { ok: false; error: SaveError };

export type RunNowError = 'no_session' | 'forbidden' | 'job_running' | 'unknown';
export type RunNowResult =
  | { ok: true; jobUuids: string[] }
  | { ok: false; error: RunNowError; existingJobUuid?: string };

export type TestAlertResult =
  | { ok: true }
  | { ok: false; error: 'no_session' | 'forbidden' | 'no_webhook_url' | 'unknown' };

export type WecomSaveError = 'no_session' | 'forbidden' | 'invalid_payload' | 'invalid_channel'
                          | 'too_many_channels' | 'unknown';
export type WecomSaveResult = { ok: true } | { ok: false; error: WecomSaveError };

export type WecomTestResult =
  | { ok: true }
  | { ok: false; error: 'no_session' | 'forbidden' | 'no_channel' | 'send_failed' | 'unknown' };

export type SmtpSaveError = 'no_session' | 'forbidden' | 'invalid_payload' | 'invalid_channel' | 'unknown';
export type SmtpSaveResult = { ok: true } | { ok: false; error: SmtpSaveError };

export type SmtpTestResult =
  | { ok: true }
  | { ok: false; error: 'no_session' | 'forbidden' | 'not_configured' | 'send_failed' | 'unknown' };

export type SettingsGuardError = 'no_session' | 'forbidden';

export type RangeSaveResult =
  | { ok: true }
  | { ok: false; error: SettingsGuardError | 'invalid_range' | 'unknown' };

/** 抓取代理：保存 / 测试的结果。 */
export type ProxySaveError = SettingsGuardError | 'invalid_proxy' | 'unknown';
export type ProxySaveResult =
  | { ok: true; proxy: string | null }
  | { ok: false; error: ProxySaveError };
export type ProxyTestResult =
  | { ok: true; ms: number; proxy: string | null; sample: string }
  | { ok: false; error: SettingsGuardError | 'invalid_proxy' | 'proxy_auth' | 'unreachable' | 'unknown'; detail?: string };

export type RetentionSaveResult =
  | { ok: true }
  | { ok: false; error: SettingsGuardError | 'invalid_retention' | 'unknown' };

export type BackupSaveResult =
  | { ok: true }
  | { ok: false; error: SettingsGuardError | 'invalid_schedule' | 'invalid_cpu_ratio' | 'unknown' };

export type CleanupResult =
  | { ok: true; loginAttempts: number; logFiles: number; jobs: number; freedBytes: number }
  | { ok: false; error: SettingsGuardError | 'unknown' };

export type BackupNowResult =
  | { ok: true; name: string; bytes: number }
  | { ok: false; error: SettingsGuardError | 'backup_failed' };