// All public types for the prediction engine. Single source of truth.

import type { GameCode } from '../../../app/lib/games';

export type ProviderName = 'bayes' | 'markov' | 'dl' | 'bagua';

export interface ScoringInput {
  gameCode: GameCode;
  draws: number[][];
  maxNum: number;
}

export interface ScoringProvider {
  readonly name: ProviderName;
  score(input: ScoringInput): Promise<number[]>;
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

export interface WeightConfig {
  mode: WeightMode;
  manual?: ManualWeights;
  adaptive?: AdaptiveWeights;
  temperature: number;
  lambdaSmooth: number;
  ruleWeights: RuleWeights;
  topN: number;
}

export interface RuleRanges {
  hotColdRatio?: [number, number];
  oddEven?: [number, number];
  sumRange?: [number, number];
  span?: [number, number];
}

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
}

export interface PerNumberScore {
  num: number;
  score: number;
}

export interface PredictResult {
  ok: true;
  perNumberScores: PerNumberScore[];
  topCombinations: TopCombination[];
  weightsUsed: { bayes: number; markov: number; dl: number };
  weightMode: WeightMode;
  providerVersions: { bayes: 'v1'; markov: 'v1'; dl: string };
  computedAt: string;
}

export type PredictError =
  | { ok: false; error: 'db_error' }
  | { ok: false; error: 'invalid_weights' }
  | { ok: false; error: 'invalid_params' }
  | { ok: false; error: 'compute_timeout' }
  | { ok: false; error: 'all_providers_failed' };

export type PredictResponse = PredictResult | PredictError;