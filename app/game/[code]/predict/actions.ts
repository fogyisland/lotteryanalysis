'use server';

import { pool } from '../../../../src/lib/db/client';
import { getSession } from '../../../../src/lib/auth/session';
import { clientIp } from '../../../../src/lib/auth/client-ip';
import { savePredictRun } from '../../../../src/lib/predict/history';
import { consumePredictQuota } from '../../../../src/lib/predict/throttle';
import { runPredict, validateWeightConfig } from '../../../../src/lib/predict/run-predict';
import type { GameCode } from '../../../lib/games';
import type {
  PredictResponse,
  WeightConfig,
} from '../../../../src/lib/predict/types';

/**
 * 预测结果 + 历史记录 id。
 *
 * `historyId` 只在「已登录 + 写库成功」时出现：公开页面的匿名访问仍可预测，
 * 只是不进入个人历史。写历史失败也不能影响预测本身，因此整段包在 try 里。
 */
export type PredictActionResult = PredictResponse & { historyId?: number };

export async function predictAction(
  gameCode: GameCode,
  config: WeightConfig
): Promise<PredictActionResult> {
  const invalid = validateWeightConfig(config);
  if (invalid) return { ok: false, error: invalid };

  // 配额先于计算：参数校验很便宜，真正贵的是 runPredict（读数据 + 推理）。
  // 见 src/lib/predict/throttle.ts 的说明。
  const ip = await clientIp();
  if (!consumePredictQuota(`predict:${ip}`)) {
    return { ok: false, error: 'rate_limited' };
  }

  const response = await runPredict(pool, gameCode, config);
  if (!response.ok) return response;

  try {
    const session = await getSession();
    if (session) {
      const historyId = await savePredictRun(pool, {
        userId: session.userId,
        gameCode,
        config,
        result: response,
      });
      return { ...response, historyId };
    }
  } catch (e) {
    console.warn('[predict-history] 保存预测历史失败（不影响本次预测结果）：', e);
  }

  return response;
}
