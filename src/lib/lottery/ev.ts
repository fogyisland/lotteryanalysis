// 奖池滚存期望收益（EV）与分奖折扣模型（Rollover EV & Jackpot Sharing Model）。
//
// 文献依据：Ziemba & MacLean (1992, Management Science) / 泊松碰撞分奖模型：
//   · 独立随机开奖下，每一注的头奖中奖概率 p = 1 / N（N 为总组合数）恒定不变；
//   · 当全市场卖出 S 注、且该组合的「相对热度」为 k_pop（1 = 均匀，>1 = 热门，<1 = 冷门）时，
//     其他彩民命中同一注的期望注数为 λ = k_pop · (S / N)；
//   · 在泊松近似下，若自己中奖，能分得的头奖期望比例为：
//       ShareFactor(λ) = E[1 / (1 + K)] = (1 - exp(-λ)) / λ   （λ → 0 时趋近 1）；
//   · 税后单注总期望净收益：
//       EV = p · J_net · ShareFactor(λ) + lowerTierEv - ticketPrice。

export interface RolloverEvInput {
  /** 当期一等奖奖池/预期单注奖金上限（元）。 */
  jackpotPool: number;
  /** 头奖组合总空间大小 N（如双色球 = C(33,6)*16 = 17,721,088）。 */
  totalCombinations: number;
  /** 本期全市场总投注注数 S（= 当期销售额 / 单注价格）。 */
  ticketsSold: number;
  /** 单注成本（元），默认 2。 */
  ticketPrice?: number;
  /** 偶然所得税率，默认 0.2（中国福利/体育彩票单注超 1 万缴 20%）。 */
  taxRate?: number;
  /** 固定奖（低等奖级）单注期望返还（元），默认 0.35。 */
  lowerTierEv?: number;
  /** 组合相对大众热选倍数（1 = 平均，0.5 = 冷门抗分奖，3 = 热门易撞号），默认 1。 */
  popularityMultiplier?: number;
}

export interface RolloverEvResult {
  /** 税后净头奖基数（元）。 */
  netJackpot: number;
  /** 其他人命中同注的泊松强度 λ。 */
  collisionLambda: number;
  /** 泊松分奖折扣系数 ∈ (0, 1]：中奖后平均能独享的比例。 */
  shareFactor: number;
  /** 分奖折扣后的有效头奖期望（元）。 */
  effectiveJackpot: number;
  /** 头奖贡献期望（元）。 */
  jackpotEv: number;
  /** 扣除票价后的净期望收益（元）。 */
  netEv: number;
  /** 回报率 (netEv + ticketPrice) / ticketPrice。 */
  returnRate: number;
  /** 净期望是否为正（仅指数学期望，不代表低风险）。 */
  positiveEv: boolean;
}

/**
 * 泊松分奖折扣系数：E[1 / (1 + K)] = (1 - exp(-λ)) / λ，K ~ Poisson(λ)。
 */
export function poissonShareFactor(lambda: number): number {
  if (!(lambda > 0) || !Number.isFinite(lambda)) return 1;
  if (lambda < 1e-7) return 1 - 0.5 * lambda;
  return (1 - Math.exp(-lambda)) / lambda;
}

/**
 * 计算奖池滚存下单注彩票的期望收益与分奖折扣。
 */
export function computeRolloverEv(input: RolloverEvInput): RolloverEvResult {
  const N = Math.max(1, input.totalCombinations);
  const ticketPrice = Math.max(1e-6, input.ticketPrice ?? 2);
  const taxRate = Math.max(0, Math.min(1, input.taxRate ?? 0.2));
  const lowerTierEv = Math.max(0, input.lowerTierEv ?? 0.35);
  const popMult = Math.max(0, input.popularityMultiplier ?? 1);
  const ticketsSold = Math.max(0, input.ticketsSold);
  const jackpotPool = Math.max(0, input.jackpotPool);

  const netJackpot = jackpotPool * (1 - taxRate);
  const collisionLambda = popMult * (ticketsSold / N);
  const shareFactor = poissonShareFactor(collisionLambda);
  const effectiveJackpot = netJackpot * shareFactor;
  const jackpotEv = effectiveJackpot / N;
  const grossEv = jackpotEv + lowerTierEv;
  const netEv = grossEv - ticketPrice;

  return {
    netJackpot,
    collisionLambda,
    shareFactor,
    effectiveJackpot,
    jackpotEv,
    netEv,
    returnRate: grossEv / ticketPrice,
    positiveEv: netEv > 0,
  };
}

/**
 * 计算给定销量与热度下的「理论期望盈亏平衡」头奖金额（EV = 0 时的奖池）。
 * 若固定奖期望已经 ≥ 票价，返回 0。
 */
export function breakEvenJackpot(
  input: Omit<RolloverEvInput, 'jackpotPool'>,
): number {
  const N = Math.max(1, input.totalCombinations);
  const ticketPrice = Math.max(1e-6, input.ticketPrice ?? 2);
  const taxRate = Math.max(0, Math.min(1, input.taxRate ?? 0.2));
  const lowerTierEv = Math.max(0, input.lowerTierEv ?? 0.35);
  const popMult = Math.max(0, input.popularityMultiplier ?? 1);
  const ticketsSold = Math.max(0, input.ticketsSold);

  const remaining = ticketPrice - lowerTierEv;
  if (remaining <= 0) return 0;
  const shareFactor = poissonShareFactor(popMult * (ticketsSold / N));
  const denom = (1 - taxRate) * shareFactor;
  if (!(denom > 0)) return Number.POSITIVE_INFINITY;
  return (remaining * N) / denom;
}
