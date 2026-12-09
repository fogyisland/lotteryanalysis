// 预测引擎统一入口：从 server action（app/game/[code]/predict/actions.ts）
// 中抽出的纯计算逻辑，供 Web action、采集后自动推送、MCP 工具三方复用。

import * as path from 'node:path';
import type { Db } from '../db/client';
import { GAME_META } from './game-meta';
import { BayesProvider } from './providers/BayesProvider';
import { MarkovProvider } from './providers/MarkovProvider';
import { DlProvider } from './providers/DlProvider';
import { softmaxWithTemperature } from './normalize';
import { fuse } from './fuse';
import { generateTopCombinations } from './combinator';
import { manualWeights, adaptiveWeights } from './weight';
import type { GameCode } from '../../../app/lib/games';
import type {
  PredictResponse,
  WeightConfig,
  PerNumberScore,
} from './types';

const MODEL_DIR = path.join(process.cwd(), 'data', 'models');

function getProviders(gameCode: string) {
  const modelPath = path.join(MODEL_DIR, `${gameCode}-model.json`);
  return {
    bayes: new BayesProvider(),
    markov: new MarkovProvider(),
    dl: new DlProvider(gameCode, { modelPath }),
  };
}

/** 采集完成 / MCP / 定时推送使用的默认权重配置（与 PredictForm 默认值一致）。 */
export const DEFAULT_WEIGHT_CONFIG: WeightConfig = {
  mode: 'adaptive',
  adaptive: { gamma: 2.0, K: 200 },
  temperature: 1.0,
  lambdaSmooth: 0.05,
  ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
  topN: 10,
};

/**
 * 校验权重配置。返回 null 表示合法；否则返回错误码。
 * （与 predictAction 原校验逻辑一致。）
 */
export function validateWeightConfig(config: WeightConfig): 'invalid_params' | 'invalid_weights' | null {
  if (config.mode === 'manual') {
    if (!config.manual) return 'invalid_params';
    try {
      manualWeights(config.manual);
    } catch {
      return 'invalid_weights';
    }
  } else {
    if (!config.adaptive || config.adaptive.gamma <= 0 || config.adaptive.K < 50) {
      return 'invalid_params';
    }
  }
  return null;
}

export async function runPredict(
  db: Db,
  gameCode: GameCode,
  config: WeightConfig,
): Promise<PredictResponse> {
  try {
    const invalid = validateWeightConfig(config);
    if (invalid) return { ok: false, error: invalid };

    const meta = GAME_META[gameCode];
    if (!meta) return { ok: false, error: 'invalid_params' };
    const maxNum = meta.mainMax;

    // 1. Load draws
    const [rows] = await db.query(
      `SELECT numbers_main FROM draws WHERE game_code = ? ORDER BY draw_date DESC LIMIT 1000`,
      [gameCode]
    );
    const draws = (rows as Array<{ numbers_main: string }>).map((r) =>
      JSON.parse(r.numbers_main).map(Number)
    );
    if (draws.length < 10) return { ok: false, error: 'db_error' };

    // 2. Provider predictions (full history)
    const providers = getProviders(gameCode);
    const [bayesProbs, markovProbs, dlLogits] = await Promise.all([
      providers.bayes.score({ gameCode, draws, maxNum }),
      providers.markov.score({ gameCode, draws, maxNum }),
      providers.dl.score({ gameCode, draws, maxNum }),
    ]);

    // 3. Compute weights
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

    // 4. Normalize DL logits
    const dlProbs = softmaxWithTemperature(dlLogits, config.temperature);

    // 5. Fuse
    const finalScores = fuse(
      { bayes: bayesProbs, markov: markovProbs, dl: dlProbs },
      weights,
      config.lambdaSmooth
    );

    // 6. Generate top combinations
    const topCombos = generateTopCombinations(
      finalScores,
      meta.mainPick,
      meta.ruleRanges,
      config.ruleWeights,
      config.topN,
      draws,
      100
    );

    // 7. Format result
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
    console.error('runPredict error:', e);
    return { ok: false, error: 'db_error' };
  }
}
