import type { JobStatus } from './db';

export interface StatusBadge {
  className: string;
  label: string;
}

export function jobStatusBadge(status: JobStatus): StatusBadge {
  switch (status) {
    case 'pending':     return { className: 'job-status pending',     label: '⋯ pending' };
    case 'running':     return { className: 'job-status running',     label: '⋯ running' };
    case 'done':        return { className: 'job-status done',        label: '✓ done' };
    case 'failed':      return { className: 'job-status failed',      label: '✗ failed' };
    case 'cancelled':   return { className: 'job-status cancelled',   label: '⊘ cancelled' };
    case 'rolled_back': return { className: 'job-status rolled-back', label: '↶ rolled back' };
  }
}

/** started_at + finished_at → "12.3s"；未结束 → "..." */
export function jobDuration(startedAt: string, finishedAt: string | null): string {
  const start = new Date(startedAt).getTime();
  if (Number.isNaN(start)) return '—';
  const end = finishedAt ? new Date(finishedAt).getTime() : Date.now();
  if (Number.isNaN(end)) return '—';
  const secs = (end - start) / 1000;
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}m${s}s`;
}