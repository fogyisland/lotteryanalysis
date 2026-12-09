'use server';

import { pool } from '../../../../src/lib/db/client';
import { runPredict, validateWeightConfig } from '../../../../src/lib/predict/run-predict';
import type { GameCode } from '../../../lib/games';
import type {
  PredictResponse,
  WeightConfig,
} from '../../../../src/lib/predict/types';

export async function predictAction(
  gameCode: GameCode,
  config: WeightConfig
): Promise<PredictResponse> {
  const invalid = validateWeightConfig(config);
  if (invalid) return { ok: false, error: invalid };
  return runPredict(pool, gameCode, config);
}
