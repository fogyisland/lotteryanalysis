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
  pickCount?: number;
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
}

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
  partialScore: number;
  penalties: RulePenalty[];
  finalScore: number;
  /** 与主号组合搭配的特别号（双色球蓝球 / 大乐透后区）。无特别号彩种缺省。 */
  special?: number[];
}

export interface PerNumberScore {
  num: number;
  score: number;
}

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
  weightsUsed: { bayes: number; markov: number };
  providerVersions: { bayes: 'v1'; markov: 'v1' };
  correlation: SpecialCorrelation;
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
  topCombinations: TopCombination[];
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
