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

/** 只匹配 DATETIME 列取出来的 `YYYY-MM-DD HH:MM:SS`（不带时区）。 */
const LEGACY_WALL_CLOCK_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

/** 时区偏移的合理下限（分钟）：真实时钟偏差通常是秒级，不会差出一个时区。 */
const MIN_TIMEZONE_SKEW_SECS = 60;

/**
 * 把「数据库里的墙上时钟」当成 UTC 时刻重新解释，得到毫秒时间戳。
 *
 * 两种输入都要处理：
 *   · 字符串 `YYYY-MM-DD HH:MM:SS`（驱动开了 dateStrings 时）；
 *   · Date（mysql2 默认把 DATETIME 解析成「本地时间」的 Date，
 *     读回来的 getHours() 就是库里那一串数字）。
 * 两种都返回「库里那串数字 + Z」对应的时刻。
 */
function wallClockAsUtcMs(value: string | Date): number | null {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return Date.UTC(
      value.getFullYear(),
      value.getMonth(),
      value.getDate(),
      value.getHours(),
      value.getMinutes(),
      value.getSeconds(),
    );
  }
  if (LEGACY_WALL_CLOCK_RE.test(value)) {
    const parsed = Date.parse(`${value.replace(' ', 'T')}Z`);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/** started_at + finished_at → "12.3s"；未结束 → 计时至今；异常记录 → "—" */
export function jobDuration(
  startedAt: string | Date,
  finishedAt: string | Date | null,
): string {
  const start = new Date(startedAt).getTime();
  if (Number.isNaN(start)) return '—';
  const end = finishedAt ? new Date(finishedAt).getTime() : Date.now();
  if (Number.isNaN(end)) return '—';
  let secs = (end - start) / 1000;
  // 时钟偏差或异常记录会出现结束早于开始的情况。
  //
  // 历史遗留：早期版本把 finished_at 按 **UTC** 写进库（started_at 是本地墙上
  // 时间），东八区下每条记录都「早 8 小时」。这类行没法靠修改写入端补偿，
  // 所以在读侧按 UTC 重新解释一次再算（只动显示，不改数据库）。
  //
  // 只在偏差超过一个整分钟时才尝试：真实的时钟回拨/偏差是秒级的，
  // 差出几十分钟必然是时区问题 —— 否则一次罕见的负偏差会被算成十几个小时。
  if (finishedAt && secs <= -MIN_TIMEZONE_SKEW_SECS) {
    const utcEnd = wallClockAsUtcMs(finishedAt);
    if (utcEnd !== null) {
      const retried = (utcEnd - start) / 1000;
      if (retried >= 0) secs = retried;
    }
  }
  if (secs < 0) return '—';
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}m${s}s`;
}
