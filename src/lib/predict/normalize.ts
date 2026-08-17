// Phase 1: normalize raw provider outputs to a common probability space.
// Bayes/Markov arrive as counts or probs; DL arrives as unnormalized logits.

export function l1Normalize(scores: number[]): number[] {
  if (scores.length === 0) throw new Error('l1Normalize: empty input');
  const sum = scores.reduce((a, b) => a + b, 0);
  if (sum === 0) {
    return scores.map(() => 1 / scores.length);
  }
  return scores.map((s) => s / sum);
}

export function softmaxWithTemperature(logits: number[], T: number): number[] {
  // Numerical safety: max-subtract before exp to prevent overflow.
  const temp = Math.max(T, 1e-5);
  const maxLogit = Math.max(...logits);
  const scaled = logits.map((l) => l / temp);
  const expVals = scaled.map((s) => Math.exp(s - maxLogit));
  const sumExp = expVals.reduce((a, b) => a + b, 0);
  return expVals.map((e) => e / sumExp);
}