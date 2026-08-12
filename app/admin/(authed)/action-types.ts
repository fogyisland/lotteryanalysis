export type CollectError =
  | 'no_session'
  | 'unknown_game'
  | 'job_running'
  | 'spawn_failed'
  | 'not_found'
  | 'not_running'
  | 'unknown_job'
  | 'no_batch';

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