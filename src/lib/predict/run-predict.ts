// 预测引擎统一入口：从 server action（app/game/[code]/predict/actions.ts）
// 中抽出的纯计算逻辑，供 Web action、采集后自动推送、MCP 工具三方复用。
//
// 数据方向约定：所有 provider 的 `draws` 都是「旧 → 新」，最近一期在数组末尾。
// SQL 先取最近 N 期（倒序 + LIMIT），再在外层按 draw_date 正序返回，避免
// 把最老一期当成当前状态（旧实现的马尔可夫/DL 分支就踩过这个坑）。

import type { Db } from '../db/client';
import { GAME_META } from './game-meta';
import { getTrustedHistoryFrom } from '../lottery/catalog';
import { modelPath } from './model-paths';
import { listUsableModels, modelFilesPresent } from './model-versions';
import { BayesProvider } from './providers/BayesProvider';
import { MarkovProvider } from './providers/MarkovProvider';
import { DlProvider } from './providers/DlProvider';
import { softmaxWithTemperature } from './normalize';
import { fuse } from './fuse';
import { generateTopCombinations } from './combinator';
import { buildCompoundTickets } from './compound';
import { predictSpecial } from './special';
import { manualWeights, adaptiveWeights } from './weight';
import type { GameCode } from '../../../app/lib/games';
import type {
  PredictResponse,
  PredictTarget,
  WeightConfig,
  PerNumberScore,
  SpecialResult,
} from './types';

const MAX_HISTORY_DRAWS = 1000;

/** 采集完成 / MCP / 定时推送使用的默认权重配置（与 PredictForm 默认值一致）。 */
export const DEFAULT_WEIGHT_CONFIG: WeightConfig = {
  mode: 'adaptive',
  adaptive: { gamma: 2.0, K: 200 },
  temperature: 1.0,
  lambdaSmooth: 0.05,
  ruleWeights: { hotColdRatio: 1, oddEven: 1, sumRange: 1, span: 1 },
  topN: 10,
};

function getProviders(gameCode: string, dlModelPath: string = modelPath(gameCode)) {
  return {
    bayes: new BayesProvider(),
    markov: new MarkovProvider(),
    dl: new DlProvider(gameCode, { modelPath: dlModelPath }),
  };
}

/**
 * 校验权重配置。返回 null 表示合法；否则返回错误码。
 * （与 predictAction 原校验逻辑一致，额外校验可选的复式加号。）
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

  if (config.compound) {
    const { mainExtra, specialExtra } = config.compound;
    if (!Number.isInteger(mainExtra) || mainExtra < 0 || mainExtra > 5) {
      return 'invalid_params';
    }
    if (!Number.isInteger(specialExtra) || specialExtra < 0 || specialExtra > 3) {
      return 'invalid_params';
    }
  }

  if (
    config.modelVersion !== undefined
    && (typeof config.modelVersion !== 'string'
      || config.modelVersion.length === 0
      || config.modelVersion.length > 64)
  ) {
    return 'invalid_params';
  }

  return null;
}

/** 解析 MySQL TEXT 列里的号码数组；脏数据跳过并记一条警告。 */
function parseNumbers(value: unknown, gameCode: string): number[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => Number(item))
      .filter((item) => Number.isFinite(item));
  } catch {
    console.warn(`[predict] ${gameCode} 号码列 JSON 解析失败，按空数组处理`);
    return [];
  }
}

export async function runPredict(
  db: Db,
  gameCode: GameCode,
  config: WeightConfig,
): Promise<PredictResponse> {
  let providers: ReturnType<typeof getProviders> | undefined;
  try {
    const invalid = validateWeightConfig(config);
    if (invalid) return { ok: false, error: invalid };

    const meta = GAME_META[gameCode];
    if (!meta) return { ok: false, error: 'invalid_params' };

    // 0. 选定深度学习模型版本：缺省用当前生效的模型；显式指定历史版本时
    //    必须能在列表里找到、且 model.json + weights.bin 成对存在 —— 否则
    //    会静默退回均匀分布，用户以为在对比历史模型，实际拿到的是噪声。
    const usableModels = listUsableModels(gameCode);
    const wantsSpecificModel = Boolean(config.modelVersion) && config.modelVersion !== 'current';
    const selectedModel = wantsSpecificModel
      ? usableModels.find((model) => model.version === config.modelVersion)
      : usableModels.find((model) => model.isCurrent);
    if (
      wantsSpecificModel
      && (!selectedModel || !modelFilesPresent(selectedModel.modelPath))
    ) {
      return { ok: false, error: 'invalid_params' };
    }

    // 1. Load draws：最近 1000 期，外层正序（旧 → 新）
    //
    // 目录里标了「可信历史起点」的彩种（大乐透 2014-01-01）要剔除更早的期次：
    // 那段上游历史数据已知有系统性号码偏差，不该进模型。
    const trustedFrom = getTrustedHistoryFrom(gameCode);
    const [rows] = await db.query(
      `SELECT numbers_main, numbers_special FROM (
         SELECT numbers_main, numbers_special, draw_date
         FROM draws
         WHERE game_code = ?${trustedFrom ? ' AND draw_date >= ?' : ''}
         ORDER BY draw_date DESC
         LIMIT ?
       ) recent
       ORDER BY draw_date ASC`,
      trustedFrom ? [gameCode, trustedFrom, MAX_HISTORY_DRAWS] : [gameCode, MAX_HISTORY_DRAWS],
    );

    const rowArr = rows as Array<{ numbers_main: string; numbers_special: string }>;
    if (rowArr.length < 10) return { ok: false, error: 'db_error' };

    const rawMain = rowArr.map((row) => parseNumbers(row.numbers_main, gameCode));
    const rawSpecial = rowArr.map((row) => parseNumbers(row.numbers_special, gameCode));

    // 2. 映射到 1..N 索引空间：数字型彩种的 0 也是合法号码
    const maxNum = meta.mainMax - meta.mainMin + 1;
    const mainDraws = rawMain.map((nums) =>
      nums
        .filter((n) => n >= meta.mainMin && n <= meta.mainMax)
        .map((n) => n - meta.mainMin + 1),
    );

    // 3. Provider predictions（全量历史，旧 → 新）
    providers = getProviders(gameCode, selectedModel?.modelPath);
    const [bayesProbs, markovProbs, dlLogits] = await Promise.all([
      providers.bayes.score({ gameCode, draws: mainDraws, maxNum, pickCount: meta.mainPick }),
      providers.markov.score({ gameCode, draws: mainDraws, maxNum, pickCount: meta.mainPick }),
      providers.dl.score({ gameCode, draws: mainDraws, maxNum }),
    ]);

    // 4. Compute weights
    let weights;
    if (config.mode === 'manual') {
      weights = manualWeights(config.manual!);
    } else {
      weights = await adaptiveWeights(
        providers,
        gameCode,
        mainDraws,
        maxNum,
        config.adaptive!.gamma,
        config.adaptive!.K,
      );
    }

    // 5. Normalize DL logits
    const dlProbs = softmaxWithTemperature(dlLogits, config.temperature);

    // 6. Fuse
    const finalScores = fuse(
      { bayes: bayesProbs, markov: markovProbs, dl: dlProbs },
      weights,
      config.lambdaSmooth,
    );

    // 7. Generate top combinations（scores 是索引空间，返回真实号码）
    // 数字型彩种（组选）允许同号，其余彩种一注内号码互异。
    const topCombos = generateTopCombinations(
      finalScores,
      meta.mainPick,
      meta.ruleRanges,
      config.ruleWeights,
      config.topN,
      rawMain,
      100,
      meta.mainMin,
      meta.allowRepeats,
    );

    // 8. 特别号：独立池的预测 + 关联分析。
    // 特别号是附加功能，数据异常或分区元数据缺失时不应拖垮主号预测，
    // 因此这里单独兜底并记录告警。
    let special: SpecialResult | null = null;
    try {
      special = await predictSpecial(gameCode, config, rawSpecial, rawMain);
    } catch (e) {
      console.warn('[predict] 特别号分支计算失败，已跳过：', e);
    }
    if (special) {
      for (const combo of topCombos) combo.special = special.topPicks;
    }

    // 9. 目标期号：这次预测针对的是哪一期（开奖后拿哪一期来对比）。
    //    算不出来（还没采过这个彩种）就留 null，不编。
    //    要在记录版本预测之前算好 —— 记录时把它写进 target_issue，
    //    这样「还没开奖」的预测也能在逐期对比表里按期归组。
    let target: PredictTarget | null = null;
    try {
      const { resolvePredictTarget } = await import('./target');
      target = await resolvePredictTarget(db, gameCode);
    } catch (e) {
      console.warn('[predict] 目标期号推算失败（不影响预测结果）：', e);
    }

    // 10. 历史模型一起跑一遍并记录（用于「哪个模型更准」的评测）。
    //    失败不影响主结果：预测已经算完了，这里只是附加信息。
    try {
      const { recordVersionPredictions, evaluatePendingPredictions, pruneOldPredictions } =
        await import('./version-eval');
      // 先给之前的预测补分（那期已经开奖了），再记录这次的。
      await evaluatePendingPredictions(db, gameCode);
      // 主流程只跑了一份模型（当前模型或用户选的历史版本）：
      //   · 选的是当前模型 → dlLogits 就是当前模型的，直接传；
      //   · 选的是历史版本 → 那份 logits 记到它自己名下；当前模型的 logits
      //     缺失，由记录逻辑自己补算（不能把历史版本的结果记成当前模型）。
      const precomputedLogits = selectedModel
        ? { [selectedModel.version]: dlLogits }
        : undefined;
      await recordVersionPredictions(db, {
        gameCode,
        draws: mainDraws,
        maxNum,
        pickCount: meta.mainPick,
        // 传原始 logits：评测侧统一按同一温度标定成概率分布，
        // 这样各版本（含当前模型）的概率与 Brier 分数才可比。
        dlLogits: selectedModel?.isCurrent ? dlLogits : undefined,
        precomputedLogits,
        mainMin: meta.mainMin,
        specialPicks: special?.topPicks ?? [],
        targetIssue: target?.issue ?? null,
      });
      // 只保留最近 PREDICTION_KEEP_ISSUES 期的记录（更早的对比用不到）
      await pruneOldPredictions(db, gameCode);
    } catch (e) {
      console.warn('[predict] 模型版本评测失败（不影响预测结果）：', e);
    }

    // 11. 复式展开（可选）
    const compoundTickets = buildCompoundTickets(
      topCombos,
      finalScores,
      { min: meta.mainMin, max: meta.mainMax, pickCount: meta.mainPick },
      special,
      config.compound,
    );

    // 12. Format result
    const perNumberScores: PerNumberScore[] = finalScores.map((score, index) => ({
      num: meta.mainMin + index,
      score,
    }));

    return {
      ok: true,
      perNumberScores,
      topCombinations: topCombos,
      special,
      compoundTickets,
      weightsUsed: weights,
      weightMode: config.mode,
      providerVersions: {
        bayes: 'v1',
        markov: 'v1',
        dl: providers.dl.version(),
      },
      computedAt: new Date().toISOString(),
      target,
      // 模型没加载成功时为 null —— 前端据此说明 DL 分支是均匀分布替补。
      dlModel: providers.dl.trainingMeta?.() ?? null,
    };
  } catch (e) {
    console.error('runPredict error:', e);
    return { ok: false, error: 'db_error' };
  } finally {
    providers?.dl.dispose();
  }
}
