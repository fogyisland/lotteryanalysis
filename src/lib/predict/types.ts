// All public types for the prediction engine. Single source of truth.

import type { GameCode } from '../../../app/lib/games';

export type ProviderName = 'bayes' | 'markov' | 'dl' | 'bagua';

/**
 * 预测引擎的输入。约定：
 *   - `draws` 按时间从旧到新排列（index 0 最早，末尾最新）；
 *   - 号码已经归一化到 `1..maxNum` 的索引空间，调用方负责把彩种的真实
 *     号码范围（例如 3D 的 0–9）映射进来，输出时再映射回去。
 *   - `pickCount` 仅在特别号/自定义分区需要覆盖默认位置数时传入。
 */
export interface ScoringInput {
  gameCode: GameCode;
  draws: number[][];
  maxNum: number;
  /** 特别号 / 自定义分区覆盖默认取号个数（马尔可夫用它决定状态转移的阶数）。 */
  pickCount?: number;
  /**
   * 按位建模的位数。缺省 / 1 = 无序号码袋（红球区、后区）。
   *
   * 大于 1 时 provider 返回的分数数组是**扁平的分位分布**，
   * 长度 = positions × maxNum，索引 = 位置序号 × maxNum + (号码索引 - 1)。
   * 组合、命中、复式与评测都按位处理。
   */
  positions?: number;
}

export interface ScoringProvider {
  readonly name: ProviderName;
  score(input: ScoringInput): Promise<number[]>;
  /**
   * 模型自带的训练元数据（写在 model.json 里）。
   *
   * 只有模型型 provider（深度学习）有；没有模型文件或不是模型型 provider
   * 时返回 null。前端用它说明「这次预测用的是哪个模型、那模型训得怎么样」。
   */
  trainingMeta?(): ModelTrainingMeta | null;
}

/**
 * 模型自带的训练元数据。
 *
 * 它写在 model.json 里、跟着模型文件走 —— 这样「当前生效的模型是哪次训练
 * 出来的、收敛到什么程度、用的数据到哪一期」永远跟着模型本身，不会因为
 * 训练任务记录被清理而丢失；模型迁移（导入 ZIP）也会把它一起带走。
 */
export interface ModelTrainingMeta {
  /** 彩种 code。 */
  gameCode: string;
  /** 版本号（与 data/models/history/<彩种>/<版本>-* 的文件名一致）。 */
  version: string;
  /** 训练完成时间（ISO 字符串）。 */
  trainedAt: string;
  /** 训练轮数。 */
  epochs: number;
  /** 批大小。 */
  batchSize: number;
  /** 训练结束时的损失（二元交叉熵）；没记到时为 null。 */
  finalLoss: number | null;
  /** 训练用到的数据快照（最后一期期号@日期）；用来判断模型是否过时。 */
  dataSnapshot: string | null;
  /**
   * 载入训练的期数（用了多少期数据）；没记到时为 null。
   *
   * 与数据快照配套：快照说「用到哪一期为止」，期数说「一共用了多少期」。
   * 大乐透剔掉旧历史分片后是 1945 期而不是全量 2959 期 —— 不写下来，
   * 看到模型的人无法判断它见过多少数据。
   */
  trainDraws: number | null;
  /**
   * 模型的编码方式。
   *
   *   · 'bag'（缺省）—— 一期一行 multi-hot，输出一个「每个号码出现概率」的袋模型。
   *     适用于红球区这类「无序、每期固定 k 个」的玩法。
   *   · 'positional' —— 每位一个 one-hot，输出「位数 × 10」的按位分布。
   *     数字型彩种（3D / 排列3 / 排列5 / 七星彩）必须用这个：直选比的是位数。
   *
   * 老模型没有这个字段，按 'bag' 处理。
   */
  arch?: 'bag' | 'positional';
  /** arch='positional' 时的位数（3D/排列3=3、排列5=5、七星彩=6）。 */
  positions?: number;
  /**
   * 验证集损失（训练时留出的最后一段数据）；没记到时为 null。
   *
   * 只有训练集损失无法判断过拟合 —— 这个值明显高于 finalLoss 就说明模型在背数据。
   */
  valLoss?: number | null;
  /** 模型覆盖的分区：主号区（缺省）还是特别号区（蓝球 / 后区 / 特别号）。 */
  zone?: 'main' | 'special';
}

/**
 * 数字型彩种的玩法口径。
 *
 *   · 'straight'（直选）—— 按位，排列一致才算中。3D / 排列3 / 排列5 / 七星彩
 *     的一等奖都是这个口径，也是本平台的默认值。
 *   · 'group'（组选）—— 不分位，按多重集命中（3D、排列3 有组选玩法）。
 *     排列5 与七星彩没有组选玩法，这两种彩种会退回直选。
 */
export type PlayMode = 'straight' | 'group';

export type WeightMode = 'manual' | 'adaptive';

export interface ManualWeights {
  bayes: number;
  markov: number;
  dl: number;
}

export interface AdaptiveWeights {
  gamma: number;
  K: number;
}

export interface RuleWeights {
  hotColdRatio: number;
  oddEven: number;
  sumRange: number;
  span: number;
}

/**
 * 回测奖惩配置。
 *
 * 预测前对最近 `lookback` 期做一次「只用历史」的回测，按号码累积
 * 校正残差（实际开出 − 模型预测，指数衰减加权）：
 *   · 残差 > 0（模型历史上低估/漏报）→ 按 `reward` 给该号加分（奖励）；
 *   · 残差 < 0（模型历史上高估/错报）→ 按 `penalty` 扣分（惩罚）。
 * 整套调整只用历史数据，可在 `scripts/backtest-predict.ts` 里滚动回测验证。
 */
export interface RewardPenaltyConfig {
  enabled: boolean;
  /** 回看多少期统计残差（2..1000）。 */
  lookback: number;
  /** 指数衰减时间常数（期）：最近一期权重 1，往前 e^(-age/decay)。 */
  decay: number;
  /** 奖励强度（0..1）：残差 > 0 时的加分系数。 */
  reward: number;
  /** 惩罚强度（0..1）：残差 < 0 时的扣分系数。 */
  penalty: number;
}

/** 本次预测实际使用的奖惩配置与是否生效。 */
export interface RewardPenaltyUsage extends RewardPenaltyConfig {
  applied: boolean;
}

/**
 * 复式加号：在基准注数之外多选几个号。
 *   - ssq 基准 6+1，`{ mainExtra: 1, specialExtra: 1 }` → 7+2（14 注）
 *   - dlt 基准 5+2，`{ mainExtra: 1, specialExtra: 1 }` → 6+3（18 注）
 */
export interface CompoundConfig {
  mainExtra: number;
  specialExtra: number;
}

export interface WeightConfig {
  mode: WeightMode;
  manual?: ManualWeights;
  adaptive?: AdaptiveWeights;
  temperature: number;
  lambdaSmooth: number;
  /** 是否按回测证据自动加大向均匀基准的收缩（默认 true；false = 只用 lambdaSmooth）。 */
  autoShrink?: boolean;
  ruleWeights: RuleWeights;
  topN: number;
  /** 可选的复式加号配置；缺省或全 0 时不生成复式票。 */
  compound?: CompoundConfig;
  /**
   * 深度学习通道用哪个模型版本：
   *   · 缺省 / 'current' —— 当前生效的模型；
   *   · 历史版本标识（trainingMeta.version）—— 用那一份历史权重。
   *
   * 只影响 DL 分支；贝叶斯与马尔可夫分支不变。
   */
  modelVersion?: string;
  /**
   * 数字型彩种的玩法口径：
   *   · 'straight'（缺省）—— 按位直选；
   *   · 'group' —— 组选（不分位）。只有 3D / 排列3 支持，其它彩种会被忽略。
   */
  playMode?: PlayMode;
  /**
   * 一注几个号（快乐8 的玩法：选一…选十）。
   *
   * 只有目录里给了 `pickOptions` 的彩种会用它（现在是快乐8）。
   * 缺省 = 该彩种的默认玩法（快乐8 默认「选十」—— 对应 500 万那一档）。
   *
   * 为什么需要：快乐8 每期开 20 个号，但**一注**只能选 1–10 个；
   * 不区分「开奖个数」和「一注个数」就会给出「选 20 个号」这种买不到的票。
   */
  pickCount?: number;
  /** 回测奖惩参数；缺省使用 DEFAULT_REWARD_PENALTY。 */
  rewardPenalty?: RewardPenaltyConfig;
}

// 组合规则区间的定义归彩票目录所有（src/lib/lottery/catalog.ts），
// 预测层从这里转出，避免同一个类型存在两份定义。
export type { RuleRanges } from '../lottery/catalog';

export interface RulePenalty {
  rule: 'hotColdRatio' | 'oddEven' | 'sumRange' | 'span';
  violation: number;
  weighted: number;
}

export interface TopCombination {
  combo: number[];
  /** 按位直选时 combo 是有序的（位置即位数）；组选/袋模型时按号码升序。 */
  ordered?: boolean;
  partialScore: number;
  penalties: RulePenalty[];
  finalScore: number;
  /** 反大众热选度 0–100（越低越不易与他人撞号分奖）。 */
  popularity?: number;
  /** 与主号组合搭配的特别号（双色球蓝球 / 大乐透后区）。无特别号彩种缺省。 */
  special?: number[];
  /**
   * 这一注的**期望命中个数**（按模型给的每号概率算）。
   *
   * 袋模型：Σ 该注号码的开出概率（快乐8 选十 → 期望命中几个 20 个号里的号）。
   * 按位模型：Σ 各位该位数字的概率。
   *
   * 这是「选 k 个号能中几个」这个口径的量化答案 —— 随机选的基准是
   * k × (一期号码个数 / 号码池大小)（快乐8 选十 = 2.5）。
   */
  expectedHits?: number;
}

export interface PerNumberScore {
  num: number;
  score: number;
}

/**
 * 单路预测方向（贝叶斯 / 马尔可夫 / 深度学习）各自独立推荐的号码。
 *
 * 与融合后的 topCombinations 并存：前端可展开查看每一路自己的推荐与命中，
 * 历史记录里三路也分别入库（model_predictions 的 bayes / markov / 各 LSTM 版本）。
 */
export interface BranchPrediction {
  provider: 'bayes' | 'markov' | 'dl';
  label: string;
  /** 该方向自己推荐的号码（真实号码；按位直选时有序）。 */
  numbers: number[];
  /** 该方向 Top1 的期望命中（按该路每号概率算）。 */
  expectedHits?: number;
  /** 实际命中个数；目标期未开奖为 null。 */
  hits?: number | null;
}

/** 按位模型的分位评分（数字型彩种）。 */
export interface PerPositionScore {
  /** 位置序号（1 起）。 */
  position: number;
  /** 号码下界（3D 为 0）。 */
  min: number;
  /** 号码上界（3D 为 9）。 */
  max: number;
  perNumberScores: PerNumberScore[];
}

// 分区：主号区 / 特别号区（蓝球、后区、特别号、七星彩末位）。
export type ZoneName = 'main' | 'special';

export interface SpecialTransition {
  from: number;
  to: number;
  count: number;
}

export interface SpecialValueStat {
  num: number;
  count: number;
  /** 该特别号出现当期，主号号码之和的均值。 */
  avgMainSum: number;
  /** 距离最近一次出现已隔了多少期；从未出现为 null。 */
  lastSeenDrawsAgo: number | null;
}

/** 特别号关联性分析：独立于主号的分布与跨期关联。 */
export interface SpecialCorrelation {
  totalDraws: number;
  odd: number;
  even: number;
  small: number;
  large: number;
  /** 大小分界值：<= center 记小，> center 记大。 */
  center: number;
  /** 连续两期特别号存在重叠的期数（双色球通常 0 或 1）。 */
  repeatDraws: number;
  /** 特别号奇偶与该期主号奇数个数奇偶一致的次数。 */
  paritySync: number;
  parityTotal: number;
  /** 相邻两期转移次数最高的若干组。 */
  transitions: SpecialTransition[];
  values: SpecialValueStat[];
}

export interface SpecialResult {
  label: string;
  min: number;
  max: number;
  pickCount: number;
  perNumberScores: PerNumberScore[];
  topPicks: number[];
  weightsUsed: { bayes: number; markov: number; dl?: number };
  providerVersions: { bayes: 'v1'; markov: 'v1'; dl?: string };
  correlation: SpecialCorrelation;
  /** 特别号区独立训练出来的深度学习模型元数据；没有独立模型时为 null。 */
  dlModel?: ModelTrainingMeta | null;
  /**
   * 推荐的这注特别号的**期望命中个数**（按该区每号概率算）。
   * 蓝球是 1 个号 → 就是「这个号开出来的概率」；大乐透后区是 2 个号 → 两个概率之和。
   */
  expectedHits?: number;
  /** 特别号区回测奖惩是否生效。 */
  rewardPenaltyApplied?: boolean;
}

export interface CompoundBet {
  main: number[];
  special: number[];
}

/** 由某一组排名组合扩展出的复式票。 */
export interface CompoundTicket {
  /** 来源组合在 topCombinations 中的名次（1 起）。 */
  rank: number;
  main: number[];
  /**
   * 按位直选时的每位候选集合（长度 = 位数）。
   * 例如 [[1,4],[2,5],[3,6]] 表示每位各选 2 个数字，展开 8 注。
   * 袋模型（双色球等）没有这个字段。
   */
  positionSets?: number[][];
  special: number[];
  mainPick: number;
  specialPick: number;
  /** 展开后的单式注数：C(主号数, 主选数) × C(特别号数, 特选数)。 */
  betCount: number;
  /** 展开明细，最多 MAX_EXPANDED_BETS 注。 */
  expanded: CompoundBet[];
  truncated: boolean;
  /** 来源组合的最终分数。 */
  finalScore: number;
}

/**
 * 预测目标期号：这次预测针对的是哪一期，开奖后拿哪一期的号码来对比。
 *
 * 期号构成与推算方式见 src/lib/predict/target.ts（年份前缀 + 当年序号，
 * 跨年重置为 001）。
 */
export interface PredictTarget {
  /** 目标期号，如 "2026143"。 */
  issue: string;
  /** 预计开奖日期 "YYYY-MM-DD"（本地时区）。 */
  drawDate: string;
  /** 推算基线：库内最新一期期号（拿不到时为 null）。 */
  latestIssue: string | null;
  /** 库内最新一期的开奖日期。 */
  latestDrawDate: string | null;
}

export interface PredictResult {
  ok: true;
  perNumberScores: PerNumberScore[];
  /**
   * 数字型彩种的分位评分；非按位彩种缺省。
   * 与 perNumberScores（折叠后的整体热度）并存：前端按位展示，旧页面仍可用整体分布。
   */
  perPositionScores?: PerPositionScore[];
  topCombinations: TopCombination[];
  /**
   * 三路预测方向（贝叶斯 / 马尔可夫 / 深度学习）各自独立推荐的号码。
   * 前端可展开查看每一路的号码与命中；缺省时前端不渲染该区块。
   */
  branchPredictions?: BranchPrediction[];
  /** 本彩种是否按位（直选）建模。 */
  positional?: boolean;
  /** 本次实际使用的玩法口径（数字型彩种）。 */
  playMode?: PlayMode;
  /** 特别号预测与关联分析；无特别号彩种或历史不足时为 null。 */
  special: SpecialResult | null;
  /** 复式推荐票；未配置加号时为空数组。 */
  compoundTickets: CompoundTicket[];
  weightsUsed: { bayes: number; markov: number; dl: number };
  weightMode: WeightMode;
  providerVersions: { bayes: 'v1'; markov: 'v1'; dl: string };
  computedAt: string;
  /** 本次预测针对的期号与预计开奖日；算不出时为 null（如该彩种还没采过数据）。 */
  target: PredictTarget | null;
  /**
   * 本次预测实际用到的深度学习模型及其训练出处。
   *
   * null = 模型没加载成功（深度学习分支按均匀分布参与融合）。
   * 前端据此说明「结果来自哪次训练、那模型收敛到什么程度、数据到哪一期」。
   */
  dlModel: ModelTrainingMeta | null;
  /**
   * Top1 这一注的**期望命中个数**（按模型给的每号概率算）。
   *
   * 「80 选 10，命中 20 个号里的几个」的量化答案：
   * 快乐8 选十随机选的基准是 2.5，模型给 2.8 就说明比随机好。
   */
  expectedHits?: number;
  /**
   * 随机选的期望命中基准（一注号数 × 每期开号数 / 号码池大小）。
   * 快乐8 选十 = 2.5；双色球 = 6 × 6/33 ≈ 1.09。
   * 按位彩种（3D / 排列3 / 排列5 / 七星彩）是 位数 / 号码池大小（各位命中概率之和）。
   */
  expectedHitsBaseline?: number;
  /** 回测奖惩是否生效（未传配置时默认开启）。 */
  rewardPenaltyUsed?: RewardPenaltyUsage;
  /** 实际使用的向均匀基准收缩系数 λ（0 = 不收缩，1 = 完全均匀）；见 shrinkage.ts。 */
  shrinkageUsed?: number;
}

export type PredictError =
  | { ok: false; error: 'db_error' }
  | { ok: false; error: 'invalid_weights' }
  | { ok: false; error: 'invalid_params' }
  | { ok: false; error: 'compute_timeout' }
  // 限速：预测是 CPU 密集型（tfjs 推理 + 上千期统计），匿名也能调用，
  // 不设配额等于给了一个免费的算力放大器。
  | { ok: false; error: 'rate_limited' }
  | { ok: false; error: 'all_providers_failed' };

export type PredictResponse = PredictResult | PredictError;
