import { l1Normalize } from './normalize';

export function fuse(
  probs: { bayes: number[]; markov: number[]; dl: number[] },
  weights: { bayes: number; markov: number; dl: number },
  lambdaSmooth: number
): number[] {
  const N = probs.bayes.length;
  if (N === 0) throw new Error('fuse: empty probability vectors');
  if (probs.bayes.length !== probs.markov.length || probs.markov.length !== probs.dl.length) {
    throw new Error('fuse: probability vectors must have same length');
  }

  // S_ensemble(i) = Σ_m w_m · P_m(i)
  const ensemble = new Array(N).fill(0);
  for (let i = 0; i < N; i++) {
    ensemble[i] = weights.bayes * probs.bayes[i]! + weights.markov * probs.markov[i]! + weights.dl * probs.dl[i]!;
  }

  // S_final(i) = (1-λ) · S_ensemble(i) + λ · (1/N)
  const uniform = 1 / N;
  const lambda = Math.max(0, Math.min(1, lambdaSmooth));
  const final = ensemble.map((s) => (1 - lambda) * s + lambda * uniform);

  return l1Normalize(final);
}