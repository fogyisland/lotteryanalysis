import type { JobStatus } from './db';

export interface StatusBadge {
  className: string;
  label: string;
}

export function jobStatusBadge(status: JobStatus): StatusBadge {
  switch (status) {
    case 'pending':     return { className: 'job-status pending',     label: '待运行' };
    case 'running':     return { className: 'job-status running',     label: '运行中' };
    case 'done':        return { className: 'job-status done',        label: '已完成' };
    case 'failed':      return { className: 'job-status failed',      label: '失败' };
    case 'cancelled':   return { className: 'job-status cancelled',   label: '已取消' };
    case 'rolled_back': return { className: 'job-status rolled-back', label: '已回滚' };
  }
}

/** started_at + finished_at → "12.3s"；未结束 → "..." */
export function jobDuration(startedAt: string, finishedAt: string | null): string {
  const start = new Date(startedAt).getTime();
  if (Number.isNaN(start)) return '—';
  const end = finishedAt ? new Date(finishedAt).getTime() : Date.now();
  if (Number.isNaN(end)) return '—';
  const secs = (end - start) / 1000;
  // 时钟偏差或异常记录会出现结束早于开始的情况，避免显示负值。
  if (secs < 0) return '—';
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}m${s}s`;
}