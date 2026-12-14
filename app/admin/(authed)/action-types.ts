export type CollectError =
  | 'no_session'
  | 'forbidden'
  | 'unknown_game'
  | 'job_running'
  | 'spawn_failed'
  | 'not_found'
  | 'not_running'
  | 'unknown_job'
  | 'no_batch';

/** 采集范围：recent = 按后台设置抓最近 N 期；full = 全量历史（--full）。 */
export type CollectMode = 'recent' | 'full';

export type TriggerResult =
  | { ok: true; jobUuid: string }
  | { ok: false; error: CollectError; existingJobUuid?: string };

export type TriggerAllResult =
  | { ok: true; jobUuids: string[] }
  | { ok: false; error: CollectError };

export type CancelResult =
  | { ok: true }
  | { ok: false; error: CollectError };

export type RollbackResult =
  | { ok: true; deletedDraws: number }
  | { ok: false; error: CollectError };