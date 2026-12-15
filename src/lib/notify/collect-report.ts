// 采集结果通知：把一次采集运行的产出推送到企业微信 / webhook。
//
// 由 src/scripts/collect.ts 在收尾时调用。事件：
// - new_draw       每个新增了期号的彩种推送最新开奖
// - zero_new_draws 定时任务中没有任何新增的彩种（数据源异常预警）
// - job_failed     存在抓取失败的彩种
// - collect_done   运行汇总（有新增 或 定时触发时发送）
// - predict        有新增时，自动跑预测（记录用于模型版本评测）并推送推荐号码
//                  （推送只发给订阅 predict 事件的通道）
//
// 所有通知 best-effort：任何失败只 console.error，不影响采集任务本身。

import type { Db } from '../db/client';
import { fireWebhook } from '../scheduler/alerts';

/**
 * 单个彩种的采集结果。
 *
 * outcome 三态，区分「源返回空」的两种原因：
 *   - 'fetched' 抓到了数据（newCount 可能为 0，表示都是已入库的重复期号）
 *   - 'no_data' 源返回空，但**这是正常的**：今天不是该彩种开奖日，或还没到开奖
 *               时间，或刚过开奖时间数据源还没更新完
 *   - 'failed'  异常：抓取报错，或已过开奖时间（含宽限）仍然拿不到数据
 */
export type CollectOutcome = 'fetched' | 'no_data' | 'failed';

export interface GameCollectResult {
  gameCode: string;
  gameName: string;
  /** 本次新入库的期数（已扣除幂等重放）。 */
  newCount: number;
  /** 源返回的期数（抓到的原始条数）。 */
  fetched: number;
  outcome: CollectOutcome;
  /** 判定依据（写进日志与通知，便于区分「没抓到」和「没有数据」）。 */
  reason: string;
  /** 今天这一期的开奖时刻（ISO）；今天不开奖为 null。 */
  drawAt: string | null;
  /** 库内最新开奖（仅 newCount > 0 时需要）。 */
  latest: {
    issue: string;
    drawDate: string;
    numbersMain: number[];
    numbersSpecial: number[];
  } | null;
}

export interface ReportCollectOptions {
  results: GameCollectResult[];
  /** 抓取失败的彩种 code 列表。 */
  failures: string[];
  /** 是否为定时任务触发（决定 zero_new_draws 是否外发）。 */
  scheduled: boolean;
}

/**
 * 判断一个 job 是否由每日调度触发。
 * 调度触发的特征：trigger_user_id 为 NULL 且没有手动来源标记。
 * （MCP/手动触发也会以 trigger_user_id=NULL 建任务，但带 options.trigger='manual' 标记。）
 */
export function isScheduledTrigger(
  job: { triggerUserId: number | null; options: { replay?: boolean; trigger?: string } } | null,
): boolean {
  return job !== null && job.triggerUserId === null && job.options.trigger !== 'manual';
}

export async function reportCollectResults(
  db: Db,
  opts: ReportCollectOptions,
): Promise<void> {
  const ts = new Date().toISOString();

  // 1. 最新开奖推送
  for (const r of opts.results) {
    if (r.newCount <= 0 || !r.latest) continue;
    await fireWebhook(db, {
      source: 'lottery',
      event: 'new_draw',
      ts,
      data: {
        gameCode: r.gameCode,
        gameName: r.gameName,
        issue: r.latest.issue,
        drawDate: r.latest.drawDate,
        numbersMain: r.latest.numbersMain,
        numbersSpecial: r.latest.numbersSpecial,
        newCount: r.newCount,
      },
    });
  }

  // 2. 定时任务无新增告警（手动重跑没新数据是正常的，不外发）
  //    no_data（今天没开奖 / 还没到开奖时间）与 fetched 但无新增要分开标，
  //    否则运维分不清「源挂了」和「今天本来就没有这一期」。
  if (opts.scheduled) {
    for (const r of opts.results) {
      if (r.newCount > 0) continue;
      await fireWebhook(db, {
        source: 'lottery',
        event: 'zero_new_draws',
        ts,
        data: {
          gameCode: r.gameCode,
          gameName: r.gameName,
          outcome: r.outcome,
          reason: r.reason,
        },
      });
    }
  }

  // 3. 失败告警
  if (opts.failures.length > 0) {
    await fireWebhook(db, {
      source: 'lottery',
      event: 'job_failed',
      ts,
      data: { games: opts.failures, error: `彩种抓取失败：${opts.failures.join(', ')}` },
    });
  }

  // 4. 运行汇总
  const totalNew = opts.results.reduce((s, r) => s + r.newCount, 0);
  if (totalNew > 0 || opts.scheduled) {
    await fireWebhook(db, {
      source: 'lottery',
      event: 'collect_done',
      ts,
      data: {
        totalNew,
        games: opts.results.map((r) => ({
          gameCode: r.gameCode,
          gameName: r.gameName,
          newCount: r.newCount,
          fetched: r.fetched,
          outcome: r.outcome,
          reason: r.reason,
        })),
        failures: opts.failures,
      },
    });
  }

  // 5. 自动预测（**每次采集到新数据就跑一次**）
  //
  // 为什么不再要求「有人订阅 predict 事件」：
  //   预测**记录**（model_predictions）是「模型版本评测」的唯一数据来源 ——
  //   没有每天的预测记录，开奖后就没有命中/Brier 可回填，「哪个模型更准」
  //   永远比不出来（现场：侧栏的「最近一期各版本预测」一直停在旧记录）。
  //   推理成本很低（原生后端几毫秒、纯 JS 几十毫秒），而且**推送**仍然只发给
  //   订阅者 —— fireWebhook 内部按通道的 events 过滤，没有订阅者就是空操作。
  if (totalNew > 0) {
    for (const r of opts.results) {
      if (r.newCount <= 0) continue;
      try {
        // 动态 import：没有订阅者时不加载 tfjs 依赖链
        const { runPredict, DEFAULT_WEIGHT_CONFIG } = await import('../predict/run-predict');
        const resp = await runPredict(
          db,
          r.gameCode as Parameters<typeof runPredict>[1],
          DEFAULT_WEIGHT_CONFIG,
        );
        if (!resp.ok) continue;
        await fireWebhook(db, {
          source: 'lottery',
          event: 'predict',
          ts: resp.computedAt,
          data: {
            gameCode: r.gameCode,
            gameName: r.gameName,
            combos: resp.topCombinations.slice(0, 3).map((c) => ({
              combo: c.combo,
              special: c.special ?? [],
              finalScore: c.finalScore,
            })),
            special: resp.special
              ? { label: resp.special.label, topPicks: resp.special.topPicks }
              : null,
          },
        });
      } catch (e) {
        console.error('[notify] predict push failed:', r.gameCode, e);
      }
    }
  }
}
