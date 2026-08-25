'use server';

import { pool } from '../../../../src/lib/db/client';
import { GAME_META } from '../../../../src/lib/predict/game-meta';
import { BayesProvider } from '../../../../src/lib/predict/providers/BayesProvider';
import { MarkovProvider } from '../../../../src/lib/predict/providers/MarkovProvider';
import { DlProvider } from '../../../../src/lib/predict/providers/DlProvider';
import { softmaxWithTemperature } from '../../../../src/lib/predict/normalize';
import { fuse } from '../../../../src/lib/predict/fuse';
import { generateTopCombinations } from '../../../../src/lib/predict/combinator';
import { manualWeights, adaptiveWeights } from '../../../../src/lib/predict/weight';
import type {
  GameCode,
} from '../../../lib/games';
import type {
  PredictResponse,
  WeightConfig,
  PerNumberScore,
} from '../../../../src/lib/predict/types';
import * as path from 'node:path';

const MODEL_DIR = path.join(process.cwd(), 'data', 'models');

function getProviders(gameCode: string) {
  const modelPath = path.join(MODEL_DIR, `${gameCode}-model.json`);
  return {
    bayes: new BayesProvider(),
    markov: new MarkovProvider(),
    dl: new DlProvider(gameCode, { modelPath }),
  };
}

export async function predictAction(
  gameCode: GameCode,
  config: WeightConfig
): Promise<PredictResponse> {
  try {
    // 1. Validate
    if (config.mode === 'manual') {
      if (!config.manual) return { ok: false, error: 'invalid_params' };
      try {
        manualWeights(config.manual);
      } catch {
        return { ok: false, error: 'invalid_weights' };
      }
    } else {
      if (!config.adaptive || config.adaptive.gamma <= 0 || config.adaptive.K < 50) {
        return { ok: false, error: 'invalid_params' };
      }
    }

    const meta = GAME_META[gameCode];
    if (!meta) return { ok: false, error: 'invalid_params' };
    const maxNum = meta.mainMax;

    // 2. Load draws
    const [rows] = await pool.query(
      `SELECT numbers_main FROM draws WHERE game_code = ? ORDER BY draw_date DESC LIMIT 1000`,
      [gameCode]
    );
    const draws = (rows as Array<{ numbers_main: string }>).map((r) =>
      JSON.parse(r.numbers_main).map(Number)
    );
    if (draws.length < 10) return { ok: false, error: 'db_error' };

    // 3. Provider predictions (full history)
    const providers = getProviders(gameCode);
    const [bayesProbs, markovProbs, dlLogits] = await Promise.all([
      providers.bayes.score({ gameCode, draws, maxNum }),
      providers.markov.score({ gameCode, draws, maxNum }),
      providers.dl.score({ gameCode, draws, maxNum }),
    ]);

    // 4. Compute weights
    let weights;
    if (config.mode === 'manual') {
      weights = manualWeights(config.manual!);
    } else {
      weights = await adaptiveWeights(
        providers,
        gameCode,
        draws,
        maxNum,
        config.adaptive!.gamma,
        config.adaptive!.K
      );
    }

    // 5. Normalize DL logits
    const dlProbs = softmaxWithTemperature(dlLogits, config.temperature);

    // 6. Fuse
    const finalScores = fuse(
      { bayes: bayesProbs, markov: markovProbs, dl: dlProbs },
      weights,
      config.lambdaSmooth
    );

    // 7. Generate top combinations
    const topCombos = generateTopCombinations(
      finalScores,
      meta.mainPick,
      meta.ruleRanges,
      config.ruleWeights,
      config.topN,
      draws,
      100
    );

    // 8. Format result
    const perNumberScores: PerNumberScore[] = finalScores.map((s, i) => ({ num: i + 1, score: s }));
    return {
      ok: true,
      perNumberScores,
      topCombinations: topCombos,
      weightsUsed: weights,
      weightMode: config.mode,
      providerVersions: {
        bayes: 'v1',
        markov: 'v1',
        dl: providers.dl.version(),
      },
      computedAt: new Date().toISOString(),
    };
  } catch (e) {
    console.error('predictAction error:', e);
    return { ok: false, error: 'db_error' };
  }
}
