// src/lib/lottery/collect-outcome.ts
//
// 「源返回空」的判定：区分**没有数据**（正常）和**没有抓到数据**（异常）。
//
// 背景：早先的采集脚本把空响应一律记成失败，于是每天定时抓取时，
// 只要某个彩种今天还没开奖（或刚过开奖时间数据源还没更新完），
// 就会刷出「抓取失败」的告警，真正需要关注的源异常反而被淹没。
//
// 判定依据是彩种的开奖时间表（src/lib/lottery/catalog.ts 的 drawSchedule）：
//   · 今天不开奖                       → no_data
//   · 还没到今天的开奖时间             → no_data
//   · 刚过开奖时间（宽限期内）         → no_data（数据源通常几分钟内才更新完）
//   · 过了开奖时间 + 宽限期仍无数据   → failed（数据源真的出问题了）
//   · 抓取过程抛错                     → failed

import type { LotteryGameDefinition } from './catalog';

/** 开奖后的宽限时间（分钟）：数据源通常在这段时间内完成更新。 */
export const DRAW_GRACE_MINUTES = 30;

export type EmptyOutcome = 'no_data' | 'failed';

export interface EmptyJudgement {
  outcome: EmptyOutcome;
  /** 判定依据（中文，直接写进日志与审计）。 */
  reason: string;
}

/**
 * 判断一次「抓到 0 期」的结果属于哪一种。
 *
 * @param def      彩种定义；查不到时按最保守处理（视为失败）
 * @param now      判定时刻
 * @param drawAt   今天这一期的开奖时刻；null 表示今天不开奖
 */
export function judgeEmptyResponse(
  def: LotteryGameDefinition | undefined,
  now: Date,
  drawAt: Date | null,
): EmptyJudgement {
  if (!def) {
    return { outcome: 'failed', reason: '未知彩种，无法判断今天是否开奖' };
  }
  if (!drawAt) {
    return {
      outcome: 'no_data',
      reason: `今天不是${def.name}的开奖日（每周${formatDrawDays(def.drawSchedule.drawDays)}）`,
    };
  }

  const drawTime = def.drawSchedule.drawTime;
  if (now < drawAt) {
    return { outcome: 'no_data', reason: `尚未到开奖时间 ${drawTime}` };
  }

  const waitedMinutes = Math.floor((now.getTime() - drawAt.getTime()) / 60_000);
  // 边界取闭区间：正好开奖后 30 分钟仍算「等数据源入库」。
  //
  // 为什么不能是开区间：定时采集安排在开奖后 30 分钟（快乐8 21:30 开奖 → 22:00 采集），
  // 开区间会把「开奖那一刻数据源还没入库」判成失败，每天误报一次。
  if (waitedMinutes <= DRAW_GRACE_MINUTES) {
    return {
      outcome: 'no_data',
      reason: `刚过开奖时间 ${drawTime}（${waitedMinutes} 分钟），等待数据源入库`,
    };
  }

  return {
    outcome: 'failed',
    reason: `开奖后 ${waitedMinutes} 分钟仍无数据（开奖时间 ${drawTime}，宽限 ${DRAW_GRACE_MINUTES} 分钟）`,
  };
}

/** 把星期数组转成「周二四日」这样的中文。 */
export function formatDrawDays(days: number[] | null): string {
  if (days === null) return '每天开奖';
  const names = ['日', '一', '二', '三', '四', '五', '六'];
  return [...days]
    .sort((a, b) => a - b)
    .map((d) => `周${names[d] ?? '?'}`)
    .join('、');
}
