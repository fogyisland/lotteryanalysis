import { pool } from '../db/client';
import { toMySQLDatetime } from '../db/util';
import { runScheduledCollect } from './run-scheduled';
import { isPlanDue, listCollectPlans, markPlanRan, runCollectPlan, ymd } from './plans';
import { dueTrainPlans, markTrainPlanRan, runTrainPlan } from '../train/plans';
import { trainingAllowedHere } from '../train/backend';
import { cancelTrainByPid } from '../train/runner';
import { isTrainingProcess } from '../train/process-guard';
import { finishTrainJob, listRunningTrainJobs, isTrainJobAlive, summarizeTrainLog } from '../train/db';
import { pumpTrainQueue } from '../train/queue';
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

/**
 * 单飞锁：同一时刻只允许一轮 tick 在跑。
 *
 * 为什么挂在 globalThis：Next 16 有 nodejs / ssr 两套 Turbopack 运行时，
 * 模块级变量会各自实例化一份 —— 而 runTickSafely 只会从 instrumentation 的
 * 定时器里调用（nodejs 运行时），但 http.ts 已有先例，这里沿用同一约定，
 * 避免将来从 server action 里手动触发时出现两把互不可见的锁。
 *
 * 为什么不直接「排队」：tick 里会触发采集/备份/训练计划，排队等于在故障
 * 期间把同样的动作重复执行 N 次。跳过是更安全的选择（60 秒后自然重试）。
 */
interface TickLock {
  startedAt: number;
}

const TICK_LOCK_KEY = '__lotteryTickLock';
/** 超过这个时长还持有锁 = 上一轮已经卡死，强制开始新一轮（否则调度器永久停摆）。 */
export const TICK_LOCK_STALE_MS = 10 * 60 * 1000;

function tickLockHolder(): Record<string, TickLock | undefined> {
  return globalThis as unknown as Record<string, TickLock | undefined>;
}

/** 尝试拿锁；正在运行且未超时则返回 false。 */
export function tryAcquireTickLock(now: number = Date.now()): boolean {
  const holder = tickLockHolder();
  const current = holder[TICK_LOCK_KEY];
  if (current) {
    const runningMs = now - current.startedAt;
    if (runningMs < TICK_LOCK_STALE_MS) return false;
    console.warn(
      `[scheduler] 上一轮 tick 已运行 ${Math.round(runningMs / 60_000)} 分钟仍未结束，`
      + '判定为卡死，强制开始新一轮',
    );
  }
  holder[TICK_LOCK_KEY] = { startedAt: now };
  return true;
}

/** 释放锁（无论成功失败都要调用）。 */
export function releaseTickLock(): void {
  delete tickLockHolder()[TICK_LOCK_KEY];
}

/** 当前是否有一轮 tick 正在运行（测试与后台状态展示用）。 */
export function isTickRunning(): boolean {
  return tickLockHolder()[TICK_LOCK_KEY] !== undefined;
}

/**
 * 已经发过「训练计划启动失败」告警的键（`计划代码|日期`）。
 *
 * 为什么要有：runTrainPlan 遇到插行失败时**不抛异常**（抛出去会导致
 * 每个 tick（60 秒）重试一次 + 每次都告警一次 → 无限告警轰炸），
 * 而是把失败彩种通过 failedGames 带回给调用方。
 * 于是告警的责任落到这里 —— 但也不能每个 tick 都发一遍：
 * 每天每个计划**最多发一条**，避免轰炸又保证不会完全静默。
 */
const trainPlanFailureAlerted = new Set<string>();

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

  // 还没配置数据库连接时安静跳过。
  //
  // 为什么：/setup 第 ① 页填好连接之前，调度器每分钟都会去查库，
  // 每次都抛「Access denied for user ''@'localhost'」——
  // 一片噪音，看起来像服务坏了，其实只是还没配置。
  // 填好连接后的下一个 tick 就正常了（不需要重启服务）。
  const { describeDbConfig } = await import('../db/config');
  if (describeDbConfig().source === 'missing') {
    return result;
  }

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
  //
  // 先看这台机器能不能训练：Windows 上没有 tfjs-node 原生 binding，训练会退回
  // 纯 JS（慢一个数量级以上），而且每个彩种都会弹一个控制台窗口 ——
  // 那种环境里计划训练直接跳过（计划仍可在本机手动触发，脚本自己会拒绝）。
  const trainAllowed = trainingAllowedHere();
  if (!trainAllowed.allowed) {
    const due = await dueTrainPlans(pool, now);
    if (due.length > 0) {
      console.warn(`[scheduler] 跳过 ${due.length} 个训练计划：${trainAllowed.message}`);
    }
  } else {
    try {
      for (const plan of await dueTrainPlans(pool, now)) {
        try {
          // 串行：runTrainPlan 每次只启动**一个**彩种（服务器上不能并发训练）。
          // 所以「今天跑过」这个标记要等计划覆盖的彩种**全部**训完才写 ——
          // 早先是一触发就写，于是计划只跑一次、剩下的彩种永远轮不到。
          const outcome = await runTrainPlan(pool, plan, { triggerUserId: null, now });
          if (outcome.completed) {
            await markTrainPlanRan(pool, plan.code, ymd(now));
            console.log(`[scheduler] 训练计划 ${plan.code} 今日彩种已全部训完`);
          }
          // 启动失败的彩种 → 发一条告警（每天每计划最多一条）。
          //
          // ⚠ 不能完全静默：runTrainPlan 把插行失败**吞掉**（避免无限重试），
          // 异常只写进了服务端日志 —— 运维会完全不知情「计划起不来」。
          if (outcome.failedGames.length > 0) {
            const alertKey = `${plan.code}|${ymd(now)}`;
            if (!trainPlanFailureAlerted.has(alertKey)) {
              trainPlanFailureAlerted.add(alertKey);
              await fireWebhook(pool, {
                source: 'lottery',
                event: 'schedule_failed',
                ts: now.toISOString(),
                data: {
                  error: `训练计划 ${plan.code} 启动失败：${outcome.failedGames.join(', ')}`,
                  planCode: plan.code,
                  failedGames: outcome.failedGames,
                },
              });
            }
          }
          if (outcome.jobUuids.length === 0) {
            // busy（别的训练在跑）或本轮没到下一个彩种 —— 下一个 tick 再来。
            continue;
          }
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
  }

  // watchdog：训练任务也要回收。
  //
  // 之前只回收采集任务，于是训练进程被提前杀掉（脚本被守卫拒绝、收到信号等）
  // 时，那行会永远卡在 running —— 页面上显示「训练中」，实际早就没了。
  //
  // 存活判定复用 train/db.ts 的 isTrainJobAlive —— 与串行闸门同一个口径，
  // 否则会出现「看门狗认为它死了、闸门认为它还活着」的错位。
  for (const job of await listRunningTrainJobs()) {
    if (isTrainJobAlive(job)) continue; // 还活着
    // ⚠ 进程「活着但卡死」时（isTrainJobAlive 判为不活），必须**真的杀掉它** ——
    // 只改状态的话，卡死的进程继续吃 CPU，而串行闸门已经放行第二个训练 →
    // 两个 LSTM 抢 CPU/内存（正是闸门要防的事）。
    //
    // ⚠ 但要先确认这个 pid 确实是「我们那个」训练进程（pid 可能被系统回收复用，
    // 误杀无辜进程在生产上是不能接受的事）。
    if (job.pid !== null && isTrainingProcess(job.pid, job.jobUuid)) {
      cancelTrainByPid(job.pid);
    }
    // 带上日志里的真实原因（只有「pid dead」的话没人知道为什么失败）
    const reason = summarizeTrainLog(job.logPath);
    await finishTrainJob(
      job.jobUuid,
      'failed',
      `watchdog: 进程已退出${reason ? ` · ${reason}` : ''}`,
      1,
    );
    result.watchdogRecovered++;
  }

  // 顺序训练队列（后台「按顺序训练全部模型」按钮入队）：上一个训完 → 起下一个。
  //
  // 放在训练看门狗之后：僵尸任务已经被回收，结算与启动看到的都是真实状态。
  // 队列本身是幂等的（spawnTrain 的闸门保证同一时刻只起一个），这里只是每分钟
  // 推进一步 —— 管理员关掉页面、甚至服务重启后都会继续。
  try {
    const pump = await pumpTrainQueue();
    if (pump.started) {
      console.log(
        `[scheduler] 顺序训练队列：已启动 ${pump.started.gameCode}/${pump.started.zone}`
        + `（剩余 ${pump.remaining} 项）`,
      );
    }
    if (pump.startError) {
      console.error(`[scheduler] 顺序训练队列启动失败：${pump.startError}`);
    }
  } catch (e) {
    console.error('[scheduler] 顺序训练队列推进失败：', e);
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
  if (!tryAcquireTickLock()) {
    // 上一轮还在跑。**必须跳过**而不是排队：setInterval 每 60 秒触发一次，
    // 一次卡住的 tick（数据库慢查询、备份打包、MySQL 重启）会立刻叠出第二、
    // 第三个并发 tick —— 它们各自开事务、各自可能重复触发采集/备份，
    // 还能把连接池耗光（connectionLimit 只有 10），最终整站查询排队到超时。
    console.warn('[scheduler] 上一轮 tick 还没结束，跳过本次（60 秒后重试）');
    return undefined;
  }

  try {
    return await tick(new Date());
  } catch (e) {
    console.error('[scheduler] tick failed:', e);
    return undefined;
  } finally {
    releaseTickLock();
  }
}
