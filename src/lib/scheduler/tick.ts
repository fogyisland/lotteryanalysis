import { pool } from '../db/client';
import { toMySQLDatetime } from '../db/util';
import { runScheduledCollect } from './run-scheduled';
import { isPlanDue, listCollectPlans, markPlanRan, runCollectPlan, ymd } from './plans';
import { dueTrainPlans, markTrainPlanRan, runTrainPlan } from '../train/plans';
import { writeAudit } from '../audit';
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
  /** 本次触发了几个采集计划。 */
  plansTriggered: number;
  /** 本次触发了几个训练计划。 */
  trainPlansTriggered: number;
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

export async function tick(now: Date): Promise<TickResult> {
  const result: TickResult = {
    scheduleTriggered: false,
    plansTriggered: 0,
    trainPlansTriggered: 0,
    watchdogRecovered: 0,
    backupTriggered: false,
  };

  // 调度分支（计划优先）：有启用中的采集计划时，按各自的时间表触发；
  // 一个计划都没有启用时，才回退到 settings.schedule.fireAt 这个老开关。
  const plans = await listCollectPlans(pool);
  const enabledPlans = plans.filter((p) => p.enabled);
  const due = enabledPlans.filter((p) => isPlanDue(p, now));

  for (const plan of due) {
    try {
      await runCollectPlan(pool, plan, { triggerUserId: null });
      await markPlanRan(pool, plan.code, ymd(now));
      result.plansTriggered++;
    } catch (e) {
      await fireWebhook(pool, {
        source: 'lottery',
        event: 'schedule_failed',
        ts: now.toISOString(),
        data: { error: String(e), planCode: plan.code },
      });
    }
  }

  // 旧开关：只在没有任何启用的计划时生效（避免与计划重复触发）。
  let fireAt: Date | null = null;
  if (enabledPlans.length === 0) {
    // 不走 getScheduleTime()，因为它会在解析失败时回退到默认值，会让 watchdog
    // 测试（不写 schedule）也误触发 dispatch 并真实 spawn 8 个 job。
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

  // 训练计划：按周排（fire_days + fire_at）。训练是重活，不适合按天跑。
  try {
    for (const plan of await dueTrainPlans(pool, now)) {
      try {
        const outcome = await runTrainPlan(pool, plan, { triggerUserId: null });
        await markTrainPlanRan(pool, plan.code, ymd(now));
        result.trainPlansTriggered++;
        await writeAudit(pool, {
          actorId: null,
          actorEmail: 'scheduler',
          action: 'train_plan_run',
          targetType: 'train_plan',
          targetId: plan.code,
          detail: JSON.stringify({
            planCode: plan.code,
            at: now.toISOString(),
            epochs: plan.epochs,
            batchSize: plan.batchSize,
            scope: plan.scope,
            jobUuids: outcome.jobUuids,
            skippedGames: outcome.skippedGames,
          }),
        });
      } catch (e) {
        console.error(`[scheduler] 训练计划 ${plan.code} 执行失败：`, e);
        await fireWebhook(pool, {
          source: 'lottery',
          event: 'schedule_failed',
          ts: now.toISOString(),
          data: { error: String(e), planCode: plan.code },
        });
      }
    }
  } catch (e) {
    console.error('[scheduler] 训练计划分支失败：', e);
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