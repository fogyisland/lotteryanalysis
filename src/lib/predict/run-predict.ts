// 预测引擎统一入口：从 server action（app/game/[code]/predict/actions.ts）
// 中抽出的纯计算逻辑，供 Web action、采集后自动推送、MCP 工具三方复用。
//
// 数据方向约定：所有 provider 的 `draws` 都是「旧 → 新」，最近一期在数组末尾。
// SQL 先取最近 N 期（倒序 + LIMIT），再在外层按 draw_date 正序返回，避免
// 把最老一期当成当前状态（旧实现的马尔可夫/DL 分支就踩过这个坑）。

import type { Db } from '../db/client';
import { GAME_META, type GameMeta, resolveBetPickCount } from './game-meta';
import { getTrustedHistoryFrom } from '../lottery/catalog';
import { modelPath } from './model-paths';
import { listUsableModels, modelFilesPresent } from './model-versions';
import { BayesProvider } from './providers/BayesProvider';
import { MarkovProvider } from './providers/MarkovProvider';
import { DlProvider } from './providers/DlProvider';
import { fuse } from './fuse';
import {
  generateTopCombinations,
  generatePositionalCombinations,
} from './combinator';
import { buildCompoundTickets, buildPositionalCompoundTickets } from './compound';
import { predictSpecial, pickSpecialForMain, specialExpectedHits } from './special';
import { manualWeights, adaptiveWeights } from './weight';
import { calibrateShrinkage } from './shrinkage';
import { topCombosFromScores } from './version-eval';
import {
  applyRewardPenalty,
  computeRewardPenaltyResiduals,
  DEFAULT_REWARD_PENALTY,
  validateRewardPenalty,
} from './reward-penalty';
import {
  collapseToBag,
  expectedHitsForCombo,
  normalizeLogits,
  normalizeSlices,
  randomExpectedHitsBaseline,
  scoreShape,
} from './shape';
import type { GameCode } from '../../../app/lib/games';
import type {
  PredictResponse,
  PredictTarget,
  WeightConfig,
  PerNumberScore,
  PerPositionScore,
  PlayMode,
  SpecialResult,
  BranchPrediction,
} from './types';

const MAX_HISTORY_DRAWS = 5000;

/** 采集完成 / MCP / 定时推送使用的默认权重配置（与 PredictForm 默认值一致）。 */
export const DEFAULT_WEIGHT_CONFIG: WeightConfig = {
  mode: 'adaptive',
  adaptive: { gamma: 2.0, K: 200 },
  temperature: 1.0,
  lambdaSmooth: 0.05,
  ruleWeights: { hotColdRatio: 0, oddEven: 0, sumRange: 0, span: 0 },
  topN: 10,
  rewardPenalty: DEFAULT_REWARD_PENALTY,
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

  if (config.playMode !== undefined && config.playMode !== 'straight' && config.playMode !== 'group') {
    return 'invalid_params';
  }

  if (
    config.modelVersion !== undefined
    && (typeof config.modelVersion !== 'string'
      || config.modelVersion.length === 0
      || config.modelVersion.length > 64)
  ) {
    return 'invalid_params';
  }

  // 一注几个号（快乐8 的玩法）：必须是该彩种允许的注数。
  if (config.pickCount !== undefined) {
    if (!Number.isInteger(config.pickCount) || config.pickCount < 1 || config.pickCount > 80) {
      return 'invalid_params';
    }
  }

  const rewardPenaltyError = validateRewardPenalty(config.rewardPenalty);
  if (rewardPenaltyError) return rewardPenaltyError;

  return null;
}

/**
 * 一注几个号（投注口径）。
 *
 * 快乐8 每期开 20 个号，但**一注**只能选 1–10 个（选十中十 500 万）——
 * 目录里的 mainCount 是**开奖**个数，直接拿来出注会给出「选 20 个号」这种
 * 规则上买不到的票。所以这类彩种按玩法出注，其余彩种就是 mainPick。
 */
// 一注几个号（投注口径）由 game-meta 提供（训练脚本也要用，不该拖数据库依赖）。
export { resolveBetPickCount };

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

    // 数字型彩种按位建模：3D/排列3/排列5 的位数 = 主号个数，七星彩主号 6 位。
    // 组选是可选玩法（仅 3D / 排列3），模型仍按位训练，生成组合时折叠成袋。
    const positional = meta.positional;
    const playMode: PlayMode | undefined = positional
      ? (config.playMode === 'group' && meta.groupPlay ? 'group' : 'straight')
      : undefined;
    const positions = positional ? meta.mainPick : 1;
    const shape = scoreShape(maxNum, positions);
    // 一注几个号（投注口径）：快乐8 这类「玩法可选注数」的彩种按玩法出注
    // （默认选十），其余彩种就是目录里的注数。
    const betPick = resolveBetPickCount(meta, config.pickCount);

    // 快乐8 与其他彩种一致：当前 LSTM 模型加载成功即参与自适应融合（固定先验份额）。
    // 前瞻评估（forward-model-eval.ts / 后台验证页）只作参考展示，不拦截出号 ——
    // 是否信任模型由用户依据评估结果自行决定（表单可切手动权重）。

    // 3. Provider predictions（全量历史，旧 → 新）
    providers = getProviders(gameCode, selectedModel?.modelPath);
    const [bayesProbs, markovProbs, dlLogits] = await Promise.all([
      providers.bayes.score({ gameCode, draws: mainDraws, maxNum, pickCount: meta.mainPick, positions }),
      providers.markov.score({ gameCode, draws: mainDraws, maxNum, pickCount: meta.mainPick, positions }),
      // pickCount = 一期开几个号（袋模型的概率量级靠它换算）
      providers.dl.score({ gameCode, draws: mainDraws, maxNum, positions, pickCount: meta.mainPick }),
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
        positions,
        meta.mainPick,
      );
    }

    // 5. Normalize DL logits（按位时每位单独 softmax）
    const dlProbs = normalizeLogits(dlLogits, shape, config.temperature);

    // 5.5 三路各自独立推荐的号码（贝叶斯 / 马尔可夫 / 深度学习）。
    // 与融合推荐并存：前端可展开对比每一路自己的号码与命中。
    const branchPredictions: BranchPrediction[] = (
      [
        { provider: 'bayes', label: '贝叶斯', probs: bayesProbs },
        { provider: 'markov', label: '马尔可夫', probs: markovProbs },
        { provider: 'dl', label: '深度学习', probs: dlProbs },
      ] as const
    ).map(({ provider, label, probs }) => {
      const combo = topCombosFromScores(
        probs, meta.mainMin, betPick, positions, playMode ?? 'straight',
      )[0] ?? [];
      return {
        provider,
        label,
        numbers: combo,
        expectedHits: expectedHitsForCombo(combo, probs, shape, meta.mainMin),
        hits: null,
      };
    });

    // 5.8 收缩系数：按回测证据确定向均匀基准的收缩强度（见 shrinkage.ts）。
    // 公平开奖下频次/转移模型的校准比均匀分布更差，固定的 5% 平滑会让展示的概率
    // 与「期望命中」系统性偏高。排序不受 λ 影响，只修正概率量级。
    let lambdaEff = config.lambdaSmooth;
    if (config.autoShrink !== false) {
      try {
        const shrink = calibrateShrinkage(mainDraws, {
          gameCode,
          maxNum,
          positions,
          drawPickCount: meta.mainPick,
        });
        lambdaEff = Math.max(config.lambdaSmooth, shrink.lambda);
      } catch (e) {
        console.warn(`[predict] ${gameCode} 收缩系数计算失败，沿用 lambdaSmooth：`, e);
      }
    }

    // 6. Fuse
    //
    // 袋模型（双色球 / 大乐透 / 七乐彩 / 快乐8）**保留概率量级**：
    // 各路输出的是「这个号开出来的概率」（和 ≈ 一期号码个数），
    // 归一到 1 的话「选 k 个号的期望命中」会小 k 倍、Brier 也完全失真。
    // 按位模型维持原样（后面由 normalizeSlices 逐位归一）。
    const bagShape = !positional;
    const baseRate = bagShape ? meta.mainPick / maxNum : undefined;
    let fusedScores = fuse(
      { bayes: bayesProbs, markov: markovProbs, dl: dlProbs },
      weights,
      lambdaEff,
      { preserveScale: bagShape, baseRate },
    );

    // ⚠ **融合结果必须是有限数**。
    //
    // 任何一路出现 NaN（训练发散 / 权重损坏 / 模型形状不对），
    // 整个融合分数就会变成 NaN；而组合生成器是按分数排序的，
    // NaN 比较恒为 false → 排序保持原顺序 → 吐出「01 02 03 04 05」这种
    // **看起来像预测、其实是兜底**的结果（大乐透页现场就是这个现象）。
    //
    // 这里兜底：融合出现非有限值时，去掉深度学习那一路重融（权重按比例分给另两路）。
    if (!fusedScores.every((value) => Number.isFinite(value))) {
      console.warn(
        `[predict] ${gameCode} 融合分数出现 NaN/Inf —— 去掉深度学习分支后重算`
        + '（模型可能已损坏，请重新训练该彩种）',
      );
      const rest = weights.bayes + weights.markov;
      const fallbackWeights = rest > 0
        ? { bayes: weights.bayes / rest, markov: weights.markov / rest, dl: 0 }
        : { bayes: 1, markov: 0, dl: 0 };
      const uniformDl = new Array(bayesProbs.length).fill(
        baseRate ?? 1 / Math.max(bayesProbs.length, 1),
      );
      fusedScores = fuse(
        { bayes: bayesProbs, markov: markovProbs, dl: uniformDl },
        fallbackWeights,
        lambdaEff,
        { preserveScale: bagShape, baseRate },
      );
      weights = fallbackWeights;
    }

    // 融合是全局 L1：按位时每位只分到 1/positions 的质量，逐位再归一回分布。
    let finalScores = positional ? normalizeSlices(fusedScores, shape) : fusedScores;

    // 6.5 回测奖惩：只用历史数据滚动回测出的残差给号码加减分（不碰目标期）。
    // 残差 = 加权 (实际开出 − 贝叶斯基线预测)：历史低估的号奖励加分，
    // 历史高估的号惩罚扣分；调整后保持原概率量级（袋模型按原总和缩放）。
    const rewardPenaltyConfig = config.rewardPenalty ?? DEFAULT_REWARD_PENALTY;
    let rewardPenaltyApplied = false;
    if (rewardPenaltyConfig.enabled) {
      try {
        const residuals = await computeRewardPenaltyResiduals(mainDraws, {
          gameCode,
          maxNum,
          positions,
          drawPickCount: meta.mainPick,
          lookback: rewardPenaltyConfig.lookback,
          decay: rewardPenaltyConfig.decay,
        });
        finalScores = applyRewardPenalty(finalScores, residuals, rewardPenaltyConfig, shape);
        rewardPenaltyApplied = true;
      } catch (e) {
        console.warn(`[predict] ${gameCode} 回测奖惩计算失败，已跳过：`, e);
      }
    }

    // 组选（不分位）把分位分布折叠成整体号码热度；直选保留位置。
    const foldedScores = positional ? collapseToBag(finalScores, shape) : finalScores;
    const displayScores = positional
      ? foldedScores.map((value) => value / positions)
      : foldedScores;

    // 7. Generate top combinations（scores 是索引空间，返回真实号码）
    // 数字型彩种组选允许同号，其余彩种一注内号码互异。
    const topCombos = positional && playMode === 'straight'
      ? generatePositionalCombinations(
        finalScores,
        shape,
        1,
        meta.ruleRanges,
        config.ruleWeights,
        config.topN,
        rawMain,
        120,
        meta.mainMin,
      )
      : generateTopCombinations(
        foldedScores,
        betPick,
        meta.ruleRanges,
        config.ruleWeights,
        config.topN,
        rawMain,
        100,
        meta.mainMin,
        meta.allowRepeats,
      );

    // 7.5 每注的期望命中（按模型给的每号概率算）——
    //     这就是「选 k 个号能中几个」的量化答案。
    for (const combo of topCombos) {
      combo.expectedHits = expectedHitsForCombo(combo.combo, finalScores, shape, meta.mainMin);
    }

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
      for (const combo of topCombos) {
        combo.special = pickSpecialForMain(
          combo.combo,
          special,
          meta.specialExcludesMain,
        );
      }
      // 特别号区的期望命中：Σ 推荐号码在该区**每号开出的概率**。
      // special 的 scores 是「份额」（和为 1），换算成每号开出概率要乘
      // 该区每期开号数（蓝球 1 个 ×1、大乐透后区 2 个 ×2）。
      special.expectedHits = specialExpectedHits(special);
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
        // 一期开几个号（概率量级）；与「一注几个号」（pickCount）是两回事
        drawPickCount: meta.mainPick,
        // 记录用的组合要和**页面上给用户的组合**同一注数：
        // 快乐8 按玩法出注（选十 = 10 个号），若这里还按开奖个数（20）记，
        // 侧栏「各版本预测」就会显示 20 个号，和主结果对不上。
        pickCount: betPick,
        // 传原始 logits：评测侧统一按同一温度标定成概率分布，
        // 这样各版本（含当前模型）的概率与 Brier 分数才可比。
        dlLogits: selectedModel?.isCurrent ? dlLogits : undefined,
        precomputedLogits,
        bayesProbs,
        markovProbs,
        mainMin: meta.mainMin,
        positions,
        playMode,
        specialPicks: special?.topPicks ?? [],
        targetIssue: target?.issue ?? null,
      });
      // 只保留最近 PREDICTION_KEEP_ISSUES 期的记录（更早的对比用不到）
      await pruneOldPredictions(db, gameCode);
    } catch (e) {
      console.warn('[predict] 模型版本评测失败（不影响预测结果）：', e);
    }

    // 11. 复式展开（可选）
    // 直选复式是「每位多选」的笛卡尔积，与袋模型的 C(n,k) 口径不同。
    const compoundTickets = positional && playMode === 'straight'
      ? buildPositionalCompoundTickets(
        topCombos,
        finalScores,
        shape,
        meta.mainMin,
        config.compound?.mainExtra ?? 0,
        special,
        config.compound,
      )
      : buildCompoundTickets(
        topCombos,
        foldedScores,
        { min: meta.mainMin, max: meta.mainMax, pickCount: betPick },
        special,
        config.compound,
      );

    // 12. Format result
    const perNumberScores: PerNumberScore[] = displayScores.map((score, index) => ({
      num: meta.mainMin + index,
      score,
    }));

    // 分位评分：数字型彩种每个位置一份分布，前端按位展示。
    const perPositionScores: PerPositionScore[] | undefined = positional
      ? Array.from({ length: positions }, (_, index) => {
        const start = index * maxNum;
        return {
          position: index + 1,
          min: meta.mainMin,
          max: meta.mainMax,
          perNumberScores: finalScores
            .slice(start, start + maxNum)
            .map((score, offset) => ({ num: meta.mainMin + offset, score })),
        };
      })
      : undefined;

    return {
      ok: true,
      perNumberScores,
      ...(perPositionScores ? { perPositionScores } : {}),
      topCombinations: topCombos,
      branchPredictions,
      ...(positional ? { positional: true, playMode } : {}),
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
      // Top1 的期望命中 + 随机基准（见 types 里的说明）。
      ...(topCombos[0]?.expectedHits !== undefined
        ? { expectedHits: topCombos[0].expectedHits }
        : {}),
      expectedHitsBaseline: randomExpectedHitsBaseline(shape, betPick, meta.mainPick),
      rewardPenaltyUsed: { ...rewardPenaltyConfig, applied: rewardPenaltyApplied },
      shrinkageUsed: lambdaEff,
    };
  } catch (e) {
    console.error('runPredict error:', e);
    return { ok: false, error: 'db_error' };
  } finally {
    providers?.dl.dispose();
  }
}
