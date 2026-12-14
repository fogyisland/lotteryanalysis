// test/jobs/status.test.ts
//
// 后台「运行时长」：started_at 与 finished_at 都是应用写的**本地墙上时间**。
// 早期版本有一处把 finished_at 写成了 UTC（东八区下每条记录都「早 8 小时」），
// 那时 jobDuration 只能返回「—」，后台任务表整列没有时长。
import { describe, expect, it } from 'vitest';
import { jobDuration, jobStatusBadge } from '../../src/lib/jobs/status';

/** Date → 本地墙上时间 `YYYY-MM-DD HH:MM:SS`（与 toMySQLDatetime 一致）。 */
function localWall(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

describe('jobDuration', () => {
  it('秒级 / 分钟级格式', () => {
    expect(jobDuration('2026-12-10 15:42:54', '2026-12-10 15:43:00')).toBe('6.0s');
    expect(jobDuration('2026-12-10 15:42:54', '2026-12-10 15:45:54')).toBe('3m0s');
  });

  it('未结束按当前时间计时', () => {
    expect(jobDuration(new Date(Date.now() - 5_000).toISOString(), null)).not.toBe('—');
  });

  it('非法时间返回占位符', () => {
    expect(jobDuration('not-a-date', null)).toBe('—');
    expect(jobDuration('2026-12-10 15:42:54', 'not-a-date')).toBe('—');
  });

  it('遗留的 UTC finished_at 按 UTC 重新解释（不再显示「—」）', () => {
    // 同一个时刻：started_at 用**本地**墙上时间，finished_at 用旧的 **UTC** 写法。
    // 用例按运行时区动态构造，所以 UTC / 东八区 / 西半球都一样成立。
    const startInstant = new Date('2026-12-10T07:42:54Z');
    const endInstant = new Date(startInstant.getTime() + 6_000);
    const startedAt = localWall(startInstant);
    const finishedAt = endInstant.toISOString().slice(0, 19).replace('T', ' ');
    expect(jobDuration(startedAt, finishedAt)).toBe('6.0s');
  });

  it('遗留记录被 mysql2 解析成 Date 时同样能修（生产实际形态）', () => {
    // mysql2 默认把 DATETIME 解析成「按本地时区解读」的 Date —— 读回来的
    // getHours() 就是库里那串数字。构造一个「墙上时钟 = UTC 分量」的 Date 来模拟它。
    const startInstant = new Date('2026-12-10T07:42:54Z');
    const endInstant = new Date(startInstant.getTime() + 6_000);
    const finishedDate = new Date(
      endInstant.getUTCFullYear(),
      endInstant.getUTCMonth(),
      endInstant.getUTCDate(),
      endInstant.getUTCHours(),
      endInstant.getUTCMinutes(),
      endInstant.getUTCSeconds(),
    );
    const startedDate = new Date(startInstant.getTime());
    expect(jobDuration(startedDate, finishedDate)).toBe('6.0s');
  });

  it('秒级的真实负偏差不会被当成时区错误', () => {
    // 仅差 1 秒的时钟回拨：偏差不足一个整分钟，保持「—」，不能算出十几小时。
    const finished = new Date('2026-12-10T07:42:53Z');
    const started = new Date('2026-12-10T07:42:54Z');
    expect(jobDuration(started, finished)).toBe('—');
  });

  it('结束早于开始且无法解释时仍是占位符', () => {
    // 带 T/Z 的 ISO 串不参与遗留修复：负数直接显示「—」。
    const endInstant = new Date('2026-12-10T07:40:54Z');
    expect(jobDuration(localWall(new Date('2026-12-10T07:42:54Z')), endInstant.toISOString())).toBe('—');
  });
});

describe('jobStatusBadge', () => {
  it('每种状态都有中文标签', () => {
    for (const status of ['pending', 'running', 'done', 'failed', 'cancelled', 'rolled_back'] as const) {
      const badge = jobStatusBadge(status);
      expect(badge.label.length).toBeGreaterThan(0);
      // 类名是 CSS 约定（rolled_back → rolled-back），不要求与枚举逐字一致
      expect(badge.className).toContain(status.replace('_', '-'));
    }
  });
});
