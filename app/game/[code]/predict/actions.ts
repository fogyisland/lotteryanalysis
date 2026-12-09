'use server';

import { pool } from '../../../../src/lib/db/client';
import { getSession } from '../../../../src/lib/auth/session';
import { savePredictRun } from '../../../../src/lib/predict/history';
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
