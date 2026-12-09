import { pool } from '../db/client';
import { toMySQLDatetime } from '../db/util';
import { runScheduledCollect } from './run-scheduled';
import { pidAlive } from './pid-alive';
import { fireWebhook } from './alerts';
import { runScheduledBackup } from '../backup/scheduled';
import {
  getLastTriggeredDate, markTriggeredToday,
} from '../settings';
import {
  listRunningJobs, updateJobStatus,
} from '../jobs/db';

export interface TickResult {
  scheduleTriggered: boolean;
  watchdogRecovered: number;
  backupTriggered: boolean;
}

function parseHHmm(s: string, now: Date): Date | null {
  const m = s.match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return null;
  const d = new Date(now);
  d.setHours(hh, mm, 0, 0);
  return d;
}

function ymd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function tick(now: Date): Promise<TickResult> {
  const result: TickResult = { scheduleTriggered: false, watchdogRecovered: 0, backupTriggered: false };

  // 调度分支：只在 settings 表里实际存在 schedule 行且 fireAt 合法时才触发。
  // 不走 getScheduleTime()，因为它会在解析失败时回退到默认值，会让 watchdog
  // 测试（不写 schedule）也误触发 dispatch 并真实 spawn 8 个 job。
  let fireAt: Date | null = null;
  const [schedRows] = await pool.query(
    `SELECT value FROM settings WHERE \`key\` = 'schedule'`,
    [],
  );
  const schedRow = (schedRows as Array<{ value: string }>)[0];
  if (schedRow) {
    try {
      const cfg = JSON.parse(schedRow.value) as { fireAt: string };
      fireAt = parseHHmm(cfg.fireAt, now);
    } catch {
      fireAt = null;
    }
  }
  if (fireAt && now >= fireAt) {
    const todayKey = ymd(now);
    const last = await getLastTriggeredDate(pool);
    if (last !== todayKey) {
      try {
        await runScheduledCollect(pool, { triggerUserId: null });
        await markTriggeredToday(pool);
        result.scheduleTriggered = true;
      } catch (e) {
        await fireWebhook(pool, {
          source: 'lottery',
          event: 'schedule_failed',
          ts: now.toISOString(),
          data: { error: String(e) },
        });
      }
    }
  }

  // 定时备份：与采集调度互不影响，未启用时直接跳过（不写任何设置）。
  try {
    result.backupTriggered = await runScheduledBackup(pool, now);
  } catch (e) {
    console.error('[scheduler] 定时备份分支失败：', e);
  }

  // watchdog
  for (const job of await listRunningJobs()) {
    // pid=null 直接视为死（fail-fast），不依赖 pidAlive 的实现细节
    if (job.pid === null || !pidAlive(job.pid)) {
      await updateJobStatus(job.jobUuid, {
        status: 'failed',
        error: 'watchdog: pid dead',
        finishedAt: toMySQLDatetime(now.toISOString()),
      });
      await fireWebhook(pool, {
        source: 'lottery',
        event: 'watchdog',
        ts: now.toISOString(),
        data: { jobUuid: job.jobUuid, gameCode: job.gameCode, lastPid: job.pid },
      });
      result.watchdogRecovered++;
    }
  }

  return result;
}

export async function runTickSafely(): Promise<TickResult | undefined> {
  try {
    return await tick(new Date());
  } catch (e) {
    console.error('[scheduler] tick failed:', e);
    return undefined;
  }
}